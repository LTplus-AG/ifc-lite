/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';
import type { IfcxFile, ParamDraftResult, ParamInputs, ParamWriterHost } from '@ifc-lite/ifcx';
import type { ViewerState } from '@/store';
import { entityForPath, pathForEntity } from './entity-paths.js';
import type { RoomEntityTarget } from './mutation-bridge.js';

type Api = Pick<typeof import('@ifc-lite/collab'),
  'getEntity' | 'getModelSlot' | 'prefixPathForSlot' | 'getAttribute' | 'setAttribute' | 'deleteAttribute'>;
type State = Pick<ViewerState, 'models' | 'mutationViews' | 'collabRoomModels' | 'collabRoomId' |
  'collabSession' | 'collabDraftBaseline' | 'canCollabEdit'>;
type Attributes = ReturnType<CollabSession['doc']['getMap']>;
type Write = Pick<ParamDraftResult, 'applied' | 'nodes'>;

interface Occurrence {
  modelId: string;
  expressId: number;
  /** File path before slot qualification. */
  path: string;
}

export interface RoomInputSnapshot extends Occurrence {
  /** All currently stated raw values for this binding. Replace the previous input overlay, including on reset. */
  opinions: Readonly<Record<string, unknown>>;
  /** Pass to the writer and recheck before replacing local geometry. */
  isCurrent(): boolean;
}

interface Binding {
  owns(hit: RoomEntityTarget, id: number, key: string): boolean;
  live(): boolean;
  dispose(): void;
}

// A slot, entity or document replacement gets a different attributes map.
const bindings = new WeakMap<object, Binding>();

/** Leave the ordinary remote handler in charge unless this exact map has a live consumer. */
export function handlesRoomInput(target: unknown, hit: RoomEntityTarget, id: number, key: string): boolean {
  return typeof target === 'object' && target !== null && bindings.get(target)?.owns(hit, id, key) === true;
}

/** A Yjs transaction cannot roll back. Validate and detach the whole batch before its first write. */
function changes(result: Write, path: string, edited: Set<string>, attributes: Attributes,
  hasMaterial: (ref: string) => boolean) {
  const [op] = result.applied;
  if (result.applied.length !== 1 || op.op !== 'set_inputs' || op.path !== path) {
    throw new Error('Expected one set_inputs for the bound occurrence');
  }
  const node = result.nodes.find(n => n.path === path);
  // Only raw inputs travel to peers. A new material node in the writer's
  // delta would stay local, leaving its reference dangling in the room.
  const staged = new Set(result.nodes.map(n => n.path));
  const edits = new Map<string, unknown>();
  for (const [key, value] of Object.entries(node?.attributes ?? {})) {
    if (!edited.has(key)) continue;
    if (value === null) {
      if (attributes.has(key)) edits.set(key, null);
      continue;
    }
    if (typeof value === 'object' && 'ref' in value && typeof value.ref === 'string' &&
        (staged.has(value.ref) || !hasMaterial(value.ref))) {
      throw new Error('A shared input must reference an existing material');
    }
    // Y.Map uses the object's constructor to determine whether it can be stored.
    const json = JSON.stringify(value, (field, v: unknown) => {
      if (field === 'constructor' || v === undefined || typeof v === 'function' || typeof v === 'symbol' ||
          (typeof v === 'number' && !Number.isFinite(v))) throw new Error('Invalid input opinion');
      return v;
    });
    if (json !== JSON.stringify(attributes.get(key))) edits.set(key, JSON.parse(json));
  }
  return edits;
}

/**
 * Opt in one occurrence with the raw value keys of its pinned definition.
 * Call dispose on owner change. The consumer schedules local evaluation only,
 * including for remote deletes and local history. Never mirror the bake into the room.
 */
export function attachRoomInputs(
  api: Api, getState: () => State, target: Occurrence, inputKeys: readonly string[],
  onRebake: (snapshot: RoomInputSnapshot) => void, isOwnerCurrent: () => boolean = () => true,
) {
  const { modelId, expressId, path } = target;
  const state = getState();
  const session = state.collabSession;
  const owner = state.models.get(modelId)?.ifcDataStore;
  const slot = state.collabRoomModels.get(modelId);
  if (!session || !owner || !slot || !inputKeys.length || typeof onRebake !== 'function') return null;
  const keys = new Set(inputKeys);
  if (inputKeys.some(key => !/^ifcxparam::value::[^:]+::[^:]+::[^:]+$/.test(key))) return null;
  const { doc, roomId, undoController } = session;
  const roomSlot = api.getModelSlot(doc, slot.slotId) ?? slot;
  const address = api.prefixPathForSlot(roomSlot, path);
  // The immutable writer stack can still contain a material a peer has deleted.
  const hasMaterial = (ref: string) => {
    const material = api.getAttribute(doc, api.prefixPathForSlot(roomSlot, ref), 'bsi::ifc::material');
    return material !== null && typeof material === 'object' && !Array.isArray(material);
  };
  const attributes = api.getEntity(doc, address)?.get('attributes') as Attributes | undefined;
  if (!attributes?.observe) return null;
  let closed = false, revision = 0, documentRevision = 0;

  const live = () => {
    const now = getState();
    return !closed && isOwnerCurrent() && !session.disposed && !doc.isDestroyed && now.collabSession === session &&
      now.collabRoomId === roomId && now.collabRoomModels.get(modelId) === slot &&
      now.models.get(modelId)?.ifcDataStore === owner && !now.mutationViews.get(modelId)?.isDeleted(expressId) &&
      pathForEntity(owner, expressId) === address && entityForPath(owner, address) === expressId &&
      api.getEntity(doc, address)?.get('attributes') === attributes;
  };
  if (!live()) return null;
  const previous = bindings.get(attributes);
  if (previous?.live()) return null;
  previous?.dispose();

  // A failed reload can restore the publication baseline without changing any
  // room inputs. Only writes depend on that baseline, not local rebakes.
  const snapshot = (purpose: 'edit' | 'refresh' = 'edit'): RoomInputSnapshot => {
    const at = revision;
    const baseline = getState().collabDraftBaseline;
    const opinions = Object.fromEntries([...keys].filter(key => attributes.has(key)).map(key => [key, attributes.get(key)]));
    return {
      modelId, expressId, path, opinions: structuredClone(opinions),
      isCurrent: () => at === revision && live() &&
        (purpose === 'refresh' || getState().collabDraftBaseline === baseline),
    };
  };
  const observe = ({ keysChanged }: { keysChanged: Set<string> }) => {
    if (![...keysChanged].some(key => keys.has(key))) return;
    const at = ++revision;
    // Let Yjs finish the transaction, then coalesce synchronous edits to their final values.
    queueMicrotask(() => {
      if (at === revision && live()) onRebake(snapshot('refresh'));
    });
  };
  // Even a delete-only update can invalidate the writer's captured document.
  const updated = () => { documentRevision++; };
  const dispose = () => {
    if (closed) return;
    closed = true;
    attributes.unobserve(observe);
    doc.off('update', updated);
    bindings.delete(attributes);
    offDispose();
  };
  const offDispose = session.onDispose(dispose);
  bindings.set(attributes, {
    live, dispose,
    owns: (hit, id, key) => keys.has(key) && hit.modelId === modelId && hit.store === owner && id === expressId && live(),
  });
  attributes.observe(observe);
  doc.on('update', updated);

  /** Capture before evaluating. The host rechecks selection, mutation permission and its own draft revision. */
  const capture = (editedKeys: readonly string[], isDraftCurrent: () => boolean) => {
    const edited = new Set(editedKeys);
    if (!getState().collabDraftBaseline || !edited.size || editedKeys.some(key => !keys.has(key)) || !live()) return null;
    const before = snapshot();
    const at = documentRevision;
    let consumed = false;
    const isCurrent = () => !consumed && at === documentRevision && before.isCurrent() &&
      getState().canCollabEdit() && isDraftCurrent();
    if (!isCurrent()) return null;

    const install = (result: Write): boolean => {
      if (!isCurrent()) return false;
      const edits = changes(result, path, edited, attributes, hasMaterial);
      if (!isCurrent()) return false;
      consumed = true;
      if (!edits.size) return true;
      undoController.manager.stopCapturing();
      try {
        session.transact(() => {
          for (const [key, value] of edits) {
            if (value === null) api.deleteAttribute(doc, address, key);
            else api.setAttribute(doc, address, key, value);
          }
        });
      } finally {
        undoController.manager.stopCapturing();
      }
      return true;
    };
    return { ...before, isCurrent, install };
  };
  return { capture, snapshot, dispose };
}

export interface RoomDraftOptions {
  /** Immutable layers underneath the room. Rebind when this stack changes. */
  stack: readonly IfcxFile[];
  isStackCurrent(): boolean;
  createHost(): ParamWriterHost & { dispose(): void };
  /** Replace this occurrence's previous local bake, even for an empty layer. */
  onBake(snapshot: RoomInputSnapshot, bake: Pick<ParamDraftResult, 'layer' | 'schemas'>): void;
  onError(error: unknown): void;
}

/**
 * Opt-in, one already loaded occurrence. The live room owns history. The local
 * layer is rebuilt from the current opinions, never merged into the next edit.
 */
export function createRoomInputDraft(
  api: Api, getState: () => State, target: Occurrence, inputKeys: readonly string[], options: RoomDraftOptions,
) {
  const keyById = new Map(inputKeys.map(key => [key.slice(key.lastIndexOf(':') + 1), key] as const));
  if (keyById.size !== inputKeys.length || !options.stack.length) return null;
  const { path } = target;
  let active: ReturnType<RoomDraftOptions['createHost']> | undefined;
  let queue = Promise.resolve();
  const stop = () => {
    const held = active;
    active = undefined;
    held?.dispose();
  };

  // Serialize the host calls, skipping superseded snapshots before creating a worker.
  function evaluate(snapshot: RoomInputSnapshot, inputs: ParamInputs) {
    const task = queue.then(async () => {
      const { applyParamDraftOps, ParamDraftError } = await import('@ifc-lite/ifcx');
      if (!snapshot.isCurrent()) throw new ParamDraftError(0, 'The room inputs changed', 'stale');
      active = options.createHost();
      try {
        return await applyParamDraftOps({
          stack: options.stack, draft: [{ path, attributes: snapshot.opinions }], isCurrent: snapshot.isCurrent,
        }, [{ op: 'set_inputs', path, inputs }], active);
      } finally {
        stop();
      }
    });
    // The caller receives failures. Later room changes must still run.
    queue = task.then(() => undefined, () => undefined);
    return task;
  }

  function refresh(snapshot: RoomInputSnapshot) {
    void evaluate(snapshot, {}).then(({ layer, schemas }) => {
      if (snapshot.isCurrent()) options.onBake(snapshot, { layer, schemas });
    }).catch((error: unknown) => {
      if (snapshot.isCurrent()) options.onError(error);
    });
  }

  const session = getState().collabSession;
  if (!session || typeof options.onBake !== 'function' || typeof options.onError !== 'function') return null;
  const binding = attachRoomInputs(api, getState, target, inputKeys, refresh, () => options.isStackCurrent());
  if (!binding) return null;
  const off = session.onDispose(stop);
  refresh(binding.snapshot('refresh'));

  /** Capture when editing starts, before a peer can change the value displayed by the editor. */
  const beginEdit = (isDraftCurrent: () => boolean) => {
    const before = binding.snapshot();
    const current = () => before.isCurrent() && isDraftCurrent();
    return {
      ...before, isCurrent: current,
      async apply(inputs: ParamInputs) {
        const keys = Object.keys(inputs).map(id => {
          const key = keyById.get(id);
          if (!key) throw new Error('The input does not belong to this occurrence');
          return key;
        });
        const captured = binding.capture(keys, current);
        if (!captured) return false;
        const requested = structuredClone(inputs);
        const result = await evaluate(captured, requested);
        // A mismatched definition must not turn a writer change into a successful no-op.
        const stated = result.nodes.find(node => node.path === path)?.attributes;
        for (const key of Object.keys(stated ?? {})) {
          if (!key.startsWith('ifcxparam::value::')) continue;
          const id = key.slice(key.lastIndexOf(':') + 1);
          if (Object.hasOwn(requested, id) && keyById.get(id) !== key) throw new Error('The room input definition changed');
        }
        return captured.install(result);
      },
    };
  };

  return { beginEdit, dispose() { binding.dispose(); off(); stop(); } };
}
