/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { AppearanceDraftSettings } from '@/lib/appearance/draft-types';
import { transientMutationDenialReason } from '../mutation-permission.js';
import type { StateCreator } from 'zustand';
import type { ViewerState } from '../index.js';
import { defineSliceTeardown } from '../teardown.js';
import { resolvePlacementFrameKey } from '@/lib/model-placement/frame-key-hook.js';
import { appearanceAssets } from '@/lib/appearance/model-assets.js';
import { createReferenceLeases } from '@/lib/appearance/references/leases.js';
import { LockedAppearanceReferenceError, parseReferences, serializeReferences } from '@/lib/appearance/references/persistence.js';
import { MAX_REFERENCES, MAX_REFERENCE_HISTORY, ownReference,
  type RegisteredAppearanceReference, type ReferenceCommand } from '@/lib/appearance/references/types.js';

interface AppearanceReferenceEntry {
  id: string;
  settings?: Partial<AppearanceDraftSettings>;
  editReferenceId?: string;
}

export interface AppearanceReferenceSlice {
  /** One-shot UI request, separate from the user's resumable draft. */
  appearanceReferenceEntry: AppearanceReferenceEntry | null;
  requestAppearanceReference(entry: Omit<AppearanceReferenceEntry, 'id'>): void;
  consumeAppearanceReferenceEntry(id: string): void;

  appearanceReferences: ReadonlyMap<string, RegisteredAppearanceReference>;
  referenceUndo: readonly ReferenceCommand[];
  referenceRedo: readonly ReferenceCommand[];
  referenceRevision: number;
  selectedAppearanceReferenceId: string | null;
  selectAppearanceReference(id: string | null): void;
  addAppearanceReference(record: RegisteredAppearanceReference): void;
  replaceAppearanceReference(id: string, record: RegisteredAppearanceReference): void;
  updateAppearanceReference(id: string, patch: Partial<Omit<RegisteredAppearanceReference, 'id' | 'sourceId' | 'assetId' | 'pdf'>>): void;
  removeAppearanceReference(id: string): void;
  replayAppearanceReference(direction: 'undo' | 'redo'): void;
  exportAppearanceReferences(): string;
  importAppearanceReferences(text: string, decode?: typeof parseReferences): void;
  /** Restores bytes only when their content digest exactly matches the saved record. */
  relinkAppearanceReference(id: string, image: File, signal?: AbortSignal): Promise<void>;
}
export const createAppearanceReferenceSlice: StateCreator<ViewerState, [], [], AppearanceReferenceSlice> = (set, get, api) => {
  const leases = createReferenceLeases();
  api.subscribe((state, previous) => {
    if (state.appearanceReferences !== previous.appearanceReferences || state.referenceUndo !== previous.referenceUndo
      || state.referenceRedo !== previous.referenceRedo || state.appearanceSources !== previous.appearanceSources) leases.sync(state);
  });
  function publish(records: ReadonlyMap<string, RegisteredAppearanceReference>): void {
    const before = get();
    if (records.size === before.appearanceReferences.size && [...records].every(([id, record]) =>
      JSON.stringify(record) === JSON.stringify(before.appearanceReferences.get(id)))) return;
    const command: ReferenceCommand = Object.freeze({ id: crypto.randomUUID(), timestamp: Date.now(),
      before: before.appearanceReferences, after: records });
    const patch = { appearanceReferences: records,
      referenceUndo: [...before.referenceUndo, command].slice(-MAX_REFERENCE_HISTORY), referenceRedo: [],
      referenceRevision: before.referenceRevision + 1,
      selectedAppearanceReferenceId: before.selectedAppearanceReferenceId && records.has(before.selectedAppearanceReferenceId)
        ? before.selectedAppearanceReferenceId : null };
    leases.sync({ ...patch, appearanceSources: get().appearanceSources });
    set(patch);
  }
  function required(id: string): RegisteredAppearanceReference {
    const record = get().appearanceReferences.get(id);
    if (!record) throw new Error('The drawing reference was removed.');
    return record;
  }
  return {
  appearanceReferenceEntry: null,
  requestAppearanceReference(entry) {
    set({ appearanceReferenceEntry: { ...entry, settings: entry.settings ? { ...entry.settings } : undefined, id: crypto.randomUUID() } });
  },
  consumeAppearanceReferenceEntry(id) {
    if (get().appearanceReferenceEntry?.id === id) set({ appearanceReferenceEntry: null });
  },
    appearanceReferences: new Map(), referenceUndo: [], referenceRedo: [], referenceRevision: 0, selectedAppearanceReferenceId: null,
    selectAppearanceReference(id) { if (id !== null) required(id); set({ selectedAppearanceReferenceId: id }); },
    addAppearanceReference(input) {
      const record = ownReference(input), state = get();
      if (record.frameKey !== resolvePlacementFrameKey(state)) throw new Error('The drawing reference coordinate frame differs from this workspace.');
      if (!appearanceAssets.get(record.assetId)) throw new Error('The drawing image is unavailable. Relink its original image first.');
      if (state.appearanceReferences.has(record.id)) throw new Error('The drawing reference already exists.');
      if (state.appearanceReferences.size >= MAX_REFERENCES) throw new Error('The workspace drawing reference limit was reached.');
      publish(new Map(state.appearanceReferences).set(record.id, record));
    },
    replaceAppearanceReference(id, input) {
      if (required(id).locked) throw new Error('Unlock the drawing reference before replacing it.');
      const record = ownReference(input);
      if (record.id !== id) throw new Error('A replacement must keep the drawing reference identifier.');
      if (record.frameKey !== resolvePlacementFrameKey(get())) throw new Error('The drawing reference coordinate frame differs from this workspace.');
      if (!appearanceAssets.get(record.assetId)) throw new Error('The replacement drawing image is unavailable.');
      publish(new Map(get().appearanceReferences).set(id, record));
    },
    updateAppearanceReference(id, patch) {
      const before = required(id);
      // Unlock is deliberate and separate; a locked registration cannot move,
      // change opacity, visibility or frame as a side effect of another edit.
      if (before.locked && (Object.keys(patch).length !== 1 || patch.locked !== false)) {
        throw new Error('Unlock the drawing reference before changing it.');
      }
      const record = ownReference({ ...before, ...patch, id, sourceId: before.sourceId, assetId: before.assetId, pdf: before.pdf });
      const unlocking = before.locked && patch.locked === false && Object.keys(patch).length === 1;
      if (record.frameKey !== resolvePlacementFrameKey(get()) && !unlocking) throw new Error('The drawing reference coordinate frame differs from this workspace.');
      publish(new Map(get().appearanceReferences).set(id, record));
    },
    removeAppearanceReference(id) {
      if (required(id).locked) throw new Error('Unlock the drawing reference before removing it.');
      const records = new Map(get().appearanceReferences); records.delete(id); publish(records);
    },
    replayAppearanceReference(direction) {
      if (transientMutationDenialReason()) return;
      const state = get(), command = (direction === 'undo' ? state.referenceUndo : state.referenceRedo).at(-1);
      if (!command) return;
      const records = direction === 'undo' ? command.before : command.after;
      // History restores registrations verbatim, including unresolved old frames.
      // The renderer guards frame compatibility; refusing replay here strands all
      // older workspace history after an explicit cross-frame replacement.
      const patch = { appearanceReferences: records,
        referenceUndo: direction === 'undo' ? state.referenceUndo.slice(0, -1) : [...state.referenceUndo, command],
        referenceRedo: direction === 'redo' ? state.referenceRedo.slice(0, -1) : [...state.referenceRedo, command],
        referenceRevision: state.referenceRevision + 1,
        selectedAppearanceReferenceId: state.selectedAppearanceReferenceId && records.has(state.selectedAppearanceReferenceId)
          ? state.selectedAppearanceReferenceId : null };
      leases.sync({ ...patch, appearanceSources: get().appearanceSources }); set(patch);
    },
    exportAppearanceReferences: () => serializeReferences(get().appearanceReferences, resolvePlacementFrameKey(get())),
    importAppearanceReferences(text, decode = parseReferences) {
      const records = decode(text, resolvePlacementFrameKey(get()));
      // Import replaces registrations atomically, but never silently moves or
      // deletes a locked reference. Missing assets remain in the restored list.
      for (const [id, record] of get().appearanceReferences) if (record.locked
        && JSON.stringify(records.get(id)) !== JSON.stringify(record)) {
        throw new LockedAppearanceReferenceError('Unlock existing drawing references before replacing their registration.');
      }
      publish(records);
    },
    async relinkAppearanceReference(id, image, signal) {
      const before = required(id), owner = { kind: 'draft' as const, id: `reference-relink:${crypto.randomUUID()}` };
      try {
        const asset = await appearanceAssets.add(image, { owner, signal });
        if (signal?.aborted) throw new DOMException('Image relinking cancelled.', 'AbortError');
        if (asset.id !== before.assetId) throw new Error('This image does not match the drawing registration. Choose the original image bytes.');
        if (get().appearanceReferences.get(id) !== before) throw new Error('The drawing reference changed while its image was loading.');
        leases.sync(get());
        set(state => ({ referenceRevision: state.referenceRevision + 1 }));
      } finally { appearanceAssets.releaseOwner(owner); }
    },
  };
};

export const appearanceReferenceTeardown = defineSliceTeardown('appearanceReferenceSlice',
  ['appearanceReferenceEntry', 'appearanceReferences', 'referenceUndo', 'referenceRedo', 'referenceRevision', 'selectedAppearanceReferenceId'], {
    'model-removed': () => ({}),
    'session-reset': () => ({ appearanceReferenceEntry: null, appearanceReferences: new Map(), referenceUndo: [], referenceRedo: [], referenceRevision: 0, selectedAppearanceReferenceId: null }),
    // Georeferencing reloads clear IFC models without resetting the workspace.
    // Reference identities contain no IFC IDs; keep registrations and their leases.
    // An unopened import request belongs to the old live section and is discarded.
    'all-models-cleared': () => ({ appearanceReferenceEntry: null }),
  });
