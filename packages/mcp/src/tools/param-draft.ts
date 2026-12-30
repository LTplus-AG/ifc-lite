/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Places, moves, changes and deletes parametric objects in a draft layer (LTplus-AG/ifcx-param#95). The writer of
 * `@ifc-lite/ifcx` decides what a draft has to state; this file checks the draft's scope claims for all of it, and
 * writes it as one change. As with `draft_apply_ops`, only `publish_layer` ends a draft.
 */

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as Y from 'yjs';
import { createCollabDoc, deleteEntity, extractMinimalLayer, metaMap, setAttribute, snapshotToIfcx } from '@ifc-lite/collab';
import { IFCLITE_ATTR, type IfcxFile, type ParamDraftContent, type ParamDraftOp, type ParamDraftResult } from '@ifc-lite/ifcx';
import type { ToolResult } from 'ifcx-param/tools';
import { scopeAllows } from '../auth/scope.js';
import type { ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import type { JsonSchema } from '../protocol/index.js';
import { DESTRUCTIVE_NOT_IDEMPOTENT } from './annotations.js';
import { requireOwnedDraft } from './layer-access.js';
import { assertOpWithinClaims, deriveLayerDescriptors } from './layer-ops.js';
import { applyLayerNode, getLayerWorkspace, isCurrentWorkspace, ifcClassOfAttributes, type DraftLayer } from './layer-store.js';
import { PARAM_DRAFT_WORKER_SOURCE } from './param-draft-worker-source.js';
import { ParamWorker } from './param-worker.js';
import type { Tool } from './types.js';
import { fmtCount, okResult } from './util.js';

type Outcome = Pick<ParamDraftResult, 'applied' | 'nodes' | 'removed' | 'schemas'> & { refused?: { index: number; message: string; code?: string } };

function draftModules() {
  const require = createRequire(import.meta.url);
  const url = (id: string) => pathToFileURL(require.resolve(id)).href;
  try {
    return {
      ifcx: url('@ifc-lite/ifcx'), runtime: url('@ifc-lite/param-runtime/local'),
      kernel: url('@ifc-lite/wasm/ifcx-param'), evaluator: url('ifcx-param'),
      kernelWasm: require.resolve('@ifc-lite/wasm/ifcx-param_bg.wasm'), evaluatorWasm: require.resolve('ifcx-param/wasm'),
    };
  } catch {
    throw new ToolExecutionError({
      code: ToolErrorCode.INTERNAL_ERROR, message: 'The server could not load the parametric draft evaluator.',
      hint: 'Check that the IFCX writer, local runtime and both WASM files are installed.',
    });
  }
}

/** Its own thread, so that a long batch does not hold up the `param_*` tools. */
const worker = new ParamWorker(draftModules, undefined, PARAM_DRAFT_WORKER_SOURCE);

const TEXT: JsonSchema = { type: 'string', minLength: 1 };
const POSITION: JsonSchema = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const op = (name: ParamDraftOp['op'], properties: Record<string, JsonSchema>, required: string[]): JsonSchema => ({
  type: 'object', properties: { op: { const: name }, ...properties }, required: ['op', ...required], additionalProperties: false,
});
/** The list of tools has a byte budget, so a member is described once, in the first operation that has it. */
const OPS: JsonSchema[] = [
  op('place', {
    storey: { ...TEXT, description: 'Path of an IfcBuildingStorey.' },
    position: { ...POSITION, description: '[x, y, z] in metres in the frame of the storey, z up.' },
    rotation: { type: 'number', description: 'Degrees about z, counter-clockwise from above.' },
    inputs: { type: 'object', description: 'Values by input id: SI number, {"q":"900","u":"mm"}, enum member id, or {"uri"} or {"ref"} of a material. null = default.' },
    type: { ...TEXT, description: 'Path of the type. Give this or `definition`.' },
    definition: { type: ['string', 'object'], description: '"<id>@<version>" held by the draft or its base, or a whole ifcx-param definition.' },
    name: TEXT,
    path: { ...TEXT, description: 'Path of the new object, by default a UUID.' },
  }, ['storey', 'position']),
  op('move', { path: TEXT, position: POSITION, storey: TEXT, rotation: { type: 'number' } }, ['path']),
  op('set_inputs', { path: TEXT, inputs: { type: 'object' } }, ['path', 'inputs']),
  op('delete', { path: TEXT }, ['path']),
];

/** All that the batch writes has to be within the claims, also what it changes beside the objects it names. */
function assertWithinClaims(draft: DraftLayer, state: IfcxFile, { nodes, removed }: Outcome): void {
  if (!draft.claims.length) return;
  // Removing a draft-only shape undoes a creation. Deleting a base object requires model.delete.
  const gone = new Set(removed);
  const inBase = new Set<string>();
  const attributes = new Map<string, Record<string, unknown> | undefined>();
  if (gone.size) {
    for (const file of draft.baseFiles) for (const { path } of file.data) if (gone.has(path)) inBase.add(path);
    for (const node of state.data) if (gone.has(node.path) && node.attributes) attributes.set(node.path, node.attributes);
  }
  const descriptors = [
    ...deriveLayerDescriptors({ ...state, data: nodes }, draft.baseFiles),
    ...removed.map(path => {
      const ifcType = ifcClassOfAttributes(attributes.get(path));
      return { capability: inBase.has(path) ? 'model.delete' : 'model.create', path, ...(ifcType !== undefined && { ifcType }) };
    }),
  ];
  for (const { path, ...descriptor } of descriptors) assertOpWithinClaims(draft.claims, draft.rawClaims, descriptor, { op: 'draft_apply_param_ops', path });
}

function write(doc: Y.Doc, { nodes, removed, schemas }: Outcome): void {
  doc.transact(() => {
    for (const node of nodes) {
      applyLayerNode(doc, node);
      // Stated and not only removed: the object lets go of the shapes it shares, which the others keep.
      if (node.attributes?.[IFCLITE_ATTR.DELETED] === true) setAttribute(doc, node.path, IFCLITE_ATTR.DELETED, true);
    }
    for (const path of removed) deleteEntity(doc, path);
    if (Object.keys(schemas).length > 0) {
      const meta = metaMap(doc);
      meta.set('schemas', { ...meta.get('schemas') as IfcxFile['schemas'] | undefined, ...schemas });
    }
  });
}

/** Yjs transactions do not roll back on throw. Prepare the entire update on an isolated replica. */
function stage(doc: Y.Doc, result: Outcome): Uint8Array {
  const replica = createCollabDoc({ gc: false });
  try {
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc));
    const before = Y.encodeStateVector(replica);
    write(replica, result);
    return Y.encodeStateAsUpdate(replica, before);
  } finally {
    replica.destroy();
  }
}

function checkAccess(ctx: ToolContext, user: string | undefined): void {
  if (ctx.signal.aborted) throw new ToolExecutionError({ code: ToolErrorCode.CANCELLED, message: 'Draft operations cancelled.' });
  const live = ctx.currentScope?.() ?? ctx.scope;
  if (ctx.config.readOnly || !scopeAllows(ctx.scope, 'mutate') || !scopeAllows(live, 'mutate') || live.user !== user) {
    throw new ToolExecutionError({ code: ToolErrorCode.PERMISSION_DENIED, message: 'Draft operations require mutate scope for the same user.' });
  }
}

function stale(index?: number): never {
  throw new ToolExecutionError({
    code: ToolErrorCode.STATE_CHANGED,
    message: `${index === undefined ? '' : `ops[${index}]: `}The draft changed during evaluation. No operations were applied.`,
    details: { cause: 'stale', index },
    hint: 'Inspect the current draft again before retrying.',
  });
}

/** A published reset must override the base value. A full-state deletion would turn
 * into a null input mask in the stored layer, which IFCX readers reject. Let the
 * writer choose the layer fallback or refuse the operation before installing it. */
function batchContent(draft: DraftLayer, state: IfcxFile, ops: ParamDraftOp[]): ParamDraftContent {
  const stack = draft.baseFiles;
  if (stack.length && ops.some(op => op.op === 'set_inputs' && Object.values(op.inputs).includes(null))) {
    const delta = extractMinimalLayer(draft.doc, draft.baseline);
    // Include schemas introduced by earlier batches without turning their nodes into base entities.
    return { stack: [...stack, { ...delta, data: [] }], draft: delta.data };
  }
  return { stack, state };
}

async function applyBatch(id: string, ops: ParamDraftOp[], ctx: ToolContext) {
  const { user } = ctx.scope;
  checkAccess(ctx, user);
  const ws = getLayerWorkspace(ctx.session?.id);
  const draft = requireOwnedDraft(ws, id, ctx.session?.principal);
  const { doc, owner } = draft;
  // Watch from before the snapshot through the queue and evaluation. Only the main thread
  // can check the live owner and workspace, including a replacement under the same id.
  const revision = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const invalidate = () => { Atomics.store(revision, 0, 1); };
  const check = (index?: number) => {
    checkAccess(ctx, user);
    if (!isCurrentWorkspace(ws, ctx.session?.id) || ws.drafts.get(id) !== draft || draft.doc !== doc ||
        draft.owner !== owner || doc.isDestroyed || Atomics.load(revision, 0)) stale(index);
    requireOwnedDraft(ws, id, ctx.session?.principal);
  };
  doc.on('update', invalidate);
  doc.on('destroy', invalidate);
  ctx.signal.addEventListener('abort', invalidate);
  try {
    const state = snapshotToIfcx(doc);
    const answer = await worker.call('draft_apply_param_ops', { content: batchContent(draft, state, ops), ops }, ctx, 'unused', revision);
    const outcome = answer.result as ToolResult & Outcome;
    const { refused } = outcome;
    check(refused?.code === 'stale' ? refused.index : undefined);
    if (refused) {
      const { index, code, message } = refused;
      if (code === 'stale') stale(index);
      throw new ToolExecutionError({
        code: code === 'notFound' ? ToolErrorCode.ENTITY_NOT_FOUND : ToolErrorCode.INVALID_INPUT,
        message: `ops[${index}]: ${message}`,
        details: { index, cause: code ?? 'invalid', op: ops[index]?.op },
        hint: code === 'notFound' ? 'Inspect the draft and correct the path before retrying the batch.'
          : 'Correct this operation and retry the whole batch. No operations were applied.',
      });
    }
    assertWithinClaims(draft, state, outcome);
    const update = stage(doc, outcome);
    check();
    Y.applyUpdate(doc, update);
    return outcome.applied;
  } finally {
    doc.off('update', invalidate);
    doc.off('destroy', invalidate);
    ctx.signal.removeEventListener('abort', invalidate);
  }
}

export const paramDraftTools: Tool[] = [{
  name: 'draft_apply_param_ops', title: 'Apply parametric draft operations', annotations: DESTRUCTIVE_NOT_IDEMPOTENT,
  description:
    'Place, move, change or delete parametric (ifcx-param) objects in a draft layer, with their evaluated geometry. ' +
    'All operations are applied or none.',
  scope: 'mutate',
  inputSchema: {
    type: 'object',
    properties: { draft_id: { type: 'string' }, ops: { type: 'array', minItems: 1, items: { oneOf: OPS } } },
    required: ['draft_id', 'ops'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    const id = input.draft_id as string;
    const objects = await applyBatch(id, input.ops as ParamDraftOp[], ctx);
    return okResult(`Applied ${fmtCount(objects.length, 'op')} to draft ${id}.`, { draft_id: id, applied: objects.length, objects });
  },
}];
