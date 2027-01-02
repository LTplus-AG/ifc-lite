/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Parametric objects in a draft layer over a loaded IFCX model (LTplus-AG/ifcx-param#95). */

import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snapshotToIfcx } from '@ifc-lite/collab';
import { composeIfcx, computeLayerId, parseFederatedIfcx, readProvenance, type IfcxFile } from '@ifc-lite/ifcx';
import { fullScope, readOnlyScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { ToolExecutionError } from '../errors.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { draftLayerTools } from './layer.js';
import { layerReviewTools } from './layer-review.js';
import { ParamWorker } from './param-worker.js';
import { getLayerWorkspace, resetLayerWorkspace } from './layer-store.js';
import { paramDraftTools } from './param-draft.js';

const ROOT = new URL('../../../../', import.meta.url);
// Plain .mjs outside the package: a computed specifier keeps it out of the typed module graph.
const { skipUnlessFilesExist } = await import(new URL('scripts/lib/host-preconditions.mjs', ROOT).href) as {
  skipUnlessFilesExist: (root: string, files: string[], remedy: string) => string | false;
};
const PAYLOAD = 'packages/wasm/pkg-ifcx-param/ifc-lite-ifcx-param';
/** Evaluation needs the built packages and the kernel. CI fails without them. */
const MISSING = skipUnlessFilesExist(fileURLToPath(ROOT), [
  `${PAYLOAD}.js`, `${PAYLOAD}_bg.wasm`, 'packages/ifcx/dist/index.js', 'packages/param-runtime/dist/local.js',
], 'pnpm build:wasm && pnpm build');

const cls = (code: string) => ({ 'bsi::ifc::class': { code, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/${code}` } });
const FILE: IfcxFile = {
  header: { id: 'site', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'test', timestamp: '2026-01-01T00:00:00Z' }, imports: [], schemas: {},
  data: [
    { path: 'project', attributes: cls('IfcProject'), children: { Ground: 'ground', First: 'first' } },
    { path: 'ground', attributes: cls('IfcBuildingStorey'), children: { Wall: 'wall' } },
    { path: 'first', attributes: cls('IfcBuildingStorey') },
    { path: 'wall', attributes: cls('IfcWall') },
  ],
};
const SHELF = {
  form: 'source', kind: 'definition', language: 'ifcx-param/1.0', id: 'example.org/test/shelf', version: '1.0.0', class: 'IfcFurniture',
  manufacturer: 'Example Ltd', uri: 'https://example.org/shelf',
  inputs: { width: { type: 'length', scope: 'instance', default: { q: '600', u: 'mm' }, range: [{ q: '100', u: 'mm' }, { q: '2', u: 'm' }] } },
  properties: { 'org.example::prop::Width': { expr: '=width' } },
  representations: [{ identifier: 'Body', ops: [{ id: 'board', op: 'block', x: ['=0 mm', '=width'], y: ['=0 mm', '=400 mm'], z: ['=0 mm', '=20 mm'] }] }],
};
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

let registry: InMemoryModelRegistry;
const makeCtx = (extra: Partial<ToolContext> = {}): ToolContext => ({
  registry, scope: fullScope(), progress: NOOP_PROGRESS, log: SILENT_LOGGER, signal: new AbortController().signal, config: { ...DEFAULT_CONFIG }, ...extra,
});
const tools = [...draftLayerTools, ...paramDraftTools, ...layerReviewTools];

async function call(name: string, input: Record<string, unknown>, ctx = makeCtx()): Promise<Record<string, unknown>> {
  const result = await tools.find((tool) => tool.name === name)!.handler(input, ctx);
  return result.structuredContent as Record<string, unknown>;
}
async function refusal(name: string, input: Record<string, unknown>, ctx = makeCtx()): Promise<ToolExecutionError> {
  const error = await call(name, input, ctx).then(() => undefined, (err: unknown) => err);
  expect(error).toBeInstanceOf(ToolExecutionError);
  return error as ToolExecutionError;
}
const draftOn = async (extra: Record<string, unknown> = {}, ctx = makeCtx()) => (await call('create_draft_layer', { base: 'site', intent: 'shelves', ...extra }, ctx)).draft_id as string;
const place = (extra: Record<string, unknown> = {}) => ({ op: 'place', path: 'shelf-1', storey: 'ground', definition: SHELF, position: [2, 0, 0], ...extra });

beforeEach(async () => {
  resetLayerWorkspace();
  registry = new InMemoryModelRegistry();
  registry.add(await loadIfcModelFromBytes(bytes(FILE), 'site.ifcx', 'site'));
});

afterEach(() => {
  vi.restoreAllMocks();
  resetLayerWorkspace();
  for (const model of registry.list()) registry.remove(model.id);
});

describe('draft_apply_param_ops', () => {
  if (MISSING) console.warn(`[mcp] skipping the tests that evaluate: ${MISSING}`);

  it.skipIf(MISSING)('installs one update per batch, preserves the wall and bakes the edited shelf at its new position', async () => {
    const draftId = await draftOn();
    const { doc } = getLayerWorkspace().drafts.get(draftId)!;
    let updates = 0;
    doc.on('update', () => { updates++; });
    const applied = await call('draft_apply_param_ops', { draft_id: draftId, ops: [
      place(), place({ path: 'shelf-2', rotation: 90, inputs: { width: { q: '900', u: 'mm' } } }),
    ] });
    expect(applied).toMatchObject({ draft_id: draftId, applied: 2, objects: [{ op: 'place', path: 'shelf-1' }, { op: 'place', path: 'shelf-2' }] });
    const [one, two] = applied.objects as { type: string }[];
    expect(two.type).toBe(one.type);
    await call('draft_apply_param_ops', { draft_id: draftId, ops: [
      { op: 'set_inputs', path: 'shelf-1', inputs: { width: 1.5 } }, { op: 'move', path: 'shelf-1', storey: 'first', position: [5, 0, 0] }, { op: 'delete', path: 'shelf-2' },
    ] });
    expect(getLayerWorkspace().layers.size, 'nothing is published by the tool').toBe(0);
    expect(updates).toBe(2);
    const state = snapshotToIfcx(doc);
    const composed = composeIfcx(state);
    expect([...composed.get('ground')!.children.keys()]).toEqual(['Wall']);
    expect(composed.has('shelf-2')).toBe(false);
    expect(composed.get('first')!.children.get('shelf-1')?.path).toBe('shelf-1');
    expect(state.schemas).toHaveProperty(['ifcxparam::value::org.example::test.shelf::width']);
    const diagnostics: string[] = [];
    const model = await parseFederatedIfcx([{ name: 'draft', buffer: bytes(state).buffer as ArrayBuffer }], {
      onParamDiagnostic: ({ path, status, message }) => diagnostics.push(`${path} ${status} ${message}`),
    });
    expect(diagnostics).toEqual(['shelf-1 unverified Stored bake matches its stamps and was not evaluated']);
    expect(model.meshes.length).toBeGreaterThan(0);
    const right = Math.max(...model.meshes.map(({ positions }) => Math.max(...[...positions].filter((_, i) => i % 3 === 0))));
    expect(right).toBeCloseTo(6.5, 5);
  }, 60_000);

  it.skipIf(MISSING)('keeps loaded resets valid through storage, review and reopening (#15905)', async () => {
    const { drafts, layers } = getLayerWorkspace();
    const state = (id: string) => snapshotToIfcx(drafts.get(id)!.doc);
    const width = 'ifcxparam::value::org.example::test.shelf::width';
    const attrs = (file: IfcxFile) => file.data.find(node => node.path === 'shelf-1')!.attributes!;
    const set = (inputs: Record<string, unknown>) => ({ op: 'set_inputs', path: 'shelf-1', inputs });
    const move = { op: 'move', path: 'shelf-1', storey: 'first', position: [5, 0, 0] };
    const definition = { ...SHELF, inputs: { ...SHELF.inputs, note: { type: 'string', scope: 'instance', optional: true } } };
    const seed = await draftOn();
    await call('draft_apply_param_ops', { draft_id: seed, ops: [place({ definition, inputs: { width: 0.9, note: 'loaded' } })] });
    const file = state(seed);
    file.imports = [{ uri: 'urn:example:IFC5' }];
    file.schemas = {
      ...file.schemas,
      [width]: { ...file.schemas[width], uri: 'urn:example:width' },
      'org.example::prop::Comment': { value: { dataType: 'String' }, uri: 'urn:example:comment' },
    };
    const original = bytes(file);
    // The same optional input can be cleared while it exists only in the draft.
    const note = 'ifcxparam::value::org.example::test.shelf::note';
    expect(attrs(file)[note]).toBe('loaded');
    await call('draft_apply_param_ops', { draft_id: seed, ops: [set({ note: null })] });
    expect(attrs(state(seed))).not.toHaveProperty([note]);
    const model = await loadIfcModelFromBytes(original.slice(), 'placed.ifcx', 'placed');
    registry.add(model);
    const draft_id = await draftOn({ base: 'placed' });
    const doc = drafts.get(draft_id)!.doc;
    const before = Y.encodeStateAsUpdate(doc);
    // A null mask over an optional input would make the stored layer unreadable.
    const error = await refusal('draft_apply_param_ops', { draft_id, ops: [move, set({ width: 1.3 }), set({ note: null })] });
    expect(error).toMatchObject({ code: 'INVALID_INPUT', details: { index: 2, cause: 'unset' } });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    await call('draft_apply_param_ops', { draft_id, ops: [set({ width: 1.2 })] });
    await call('draft_apply_param_ops', { draft_id, ops: [set({ width: null }), move] });
    expect(attrs(state(draft_id))[width]).toBe(0.6);
    const { layer_id, scope_verified } = await call('publish_layer', { draft_id });
    const stored = layers.get(layer_id as string)!;
    expect(scope_verified).toBe(true);
    expect(computeLayerId(stored)).toBe(layer_id);
    expect(readProvenance(stored)?.base).toEqual({ kind: 'layer', id: computeLayerId(file) });
    const frozen = bytes(stored);
    const { review_id } = await call('request_review', { layer_id, into: 'main' });
    const response = await call('respond_to_review', { review_id });
    const reviewBase = state(response.draft_id as string);
    expect(attrs(reviewBase)[width]).toBe(0.9);
    const reopened = await draftOn({ base: layer_id });
    for (const snapshot of [stored, reviewBase, state(reopened)]) {
      expect(snapshot.schemas).toEqual(file.schemas);
      expect(snapshot.imports).toEqual(file.imports);
    }
    for (const snapshot of [stored, state(reopened)]) {
      expect(attrs(snapshot)).toMatchObject({ [width]: 0.6, 'org.example::prop::Width': 0.6 });
    }
    // Read the actual layer over its source. A Yjs snapshot alone would hide a nullValue error.
    const diagnostics: string[] = [];
    const parsed = await parseFederatedIfcx([original, frozen].map((data, i) => ({ name: String(i), buffer: data.buffer as ArrayBuffer })), {
      onParamDiagnostic: ({ path, status }) => diagnostics.push(`${path} ${status}`),
    });
    expect(diagnostics).toEqual(['shelf-1 unverified']);
    expect(parsed.meshes).toHaveLength(1);
    await call('draft_apply_param_ops', { draft_id: reopened, ops: [set({ width: 1.25 })] });
    expect(attrs(state(reopened))[width]).toBe(1.25);
    expect(bytes(stored)).toEqual(frozen);
    expect(await model.store.source.withMaterializedAsync(async content => content.slice())).toEqual(original);
  }, 60_000);

  it.skipIf(MISSING)('applies a batch as a whole or not at all, and says which operation it was', async () => {
    const draftId = await draftOn();
    const { doc } = getLayerWorkspace().drafts.get(draftId)!;
    const before = Y.encodeStateAsUpdate(doc);
    const error = await refusal('draft_apply_param_ops', { draft_id: draftId, ops: [place(), place({ path: 'shelf-2', inputs: { width: 5 } })] });
    expect(error).toMatchObject({ code: 'INVALID_INPUT', details: { index: 1, cause: 'range', op: 'place' } });
    expect(JSON.stringify(error.details)).not.toContain(SHELF.id);
    expect(error.message).toMatch(/^ops\[1\]: shelf-2 cannot be evaluated: range/);
    expect((await refusal('draft_apply_param_ops', { draft_id: draftId, ops: [{ op: 'delete', path: 'none' }] })).code).toBe('ENTITY_NOT_FOUND');
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  }, 60_000);

  it.skipIf(MISSING)('checks the scope claims for all that a batch writes', async () => {
    const draftId = await draftOn({ scope: ['model.create'] });
    const { doc } = getLayerWorkspace().drafts.get(draftId)!;
    const before = Y.encodeStateAsUpdate(doc);
    const error = await refusal('draft_apply_param_ops', { draft_id: draftId, ops: [place()] });
    expect(error).toMatchObject({ code: 'PERMISSION_DENIED', details: { claims: ['model.create'] } });
    expect(error.message).toMatch(/model\.mutate:/);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    const wide = await draftOn({ scope: ['model.create', 'model.mutate:children@IfcProject', 'model.mutate:children@IfcBuildingStorey', 'model.mutate:bakeProfile@IfcProject'] });
    expect(await call('draft_apply_param_ops', { draft_id: wide, ops: [place()] })).toMatchObject({ applied: 1 });
    // Its first shape was never published, so changing or removing the object deletes nothing of the model.
    const [set_inputs, remove] = [{ op: 'set_inputs', path: 'shelf-1', inputs: { width: 1.5 } }, { op: 'delete', path: 'shelf-1' }];
    expect(await call('draft_apply_param_ops', { draft_id: wide, ops: [set_inputs] })).toMatchObject({ applied: 1 });
    const edited = getLayerWorkspace().drafts.get(wide)!.doc;
    registry.add(await loadIfcModelFromBytes(bytes(snapshotToIfcx(edited)), 'placed.ifcx', 'placed'));
    expect(await call('draft_apply_param_ops', { draft_id: wide, ops: [remove] })).toMatchObject({ applied: 1 });
    // In a model that already contains the shelf its removal needs a delete claim.
    const next = await draftOn({ base: 'placed', scope: ['model.create', 'model.mutate:*'] });
    const base = getLayerWorkspace().drafts.get(next)!.doc;
    const original = Y.encodeStateAsUpdate(base);
    expect((await refusal('draft_apply_param_ops', { draft_id: next, ops: [remove] })).message).toMatch(/model\.delete/);
    expect(Y.encodeStateAsUpdate(base)).toEqual(original);
  }, 60_000);

  it.skipIf(MISSING)('checks persisted edits beside a tombstone and permits plain deletion of a baked occurrence', async () => {
    const seed = await draftOn();
    await call('draft_apply_param_ops', { draft_id: seed, ops: [place()] });
    const { drafts } = getLayerWorkspace();
    const file = snapshotToIfcx(drafts.get(seed)!.doc);
    registry.add(await loadIfcModelFromBytes(bytes(file), 'placed.ifcx', 'placed'));
    const open = (scope: string[]) => draftOn({ base: 'placed', scope });
    const move = { op: 'move', path: 'shelf-1', position: [8, 0, 0] };
    const remove = { op: 'delete', path: 'shelf-1' };
    const change = { op: 'set_inputs', path: 'shelf-1', inputs: { width: 1.5 } };
    const draft_id = await open(['model.delete']);
    const { doc } = drafts.get(draft_id)!;
    const before = Y.encodeStateAsUpdate(doc);
    const denied = await refusal('draft_apply_param_ops', { draft_id, ops: [move, remove] });
    expect(denied).toMatchObject({ code: 'PERMISSION_DENIED', details: { capability: 'model.mutate:xformop' } });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    const rebake = await open(['model.delete', 'model.create', 'model.mutate:children']);
    const reeval = drafts.get(rebake)!.doc;
    const original = Y.encodeStateAsUpdate(reeval);
    const error = await refusal('draft_apply_param_ops', { draft_id: rebake, ops: [change, remove] });
    expect(error.code).toBe('PERMISSION_DENIED');
    expect(error.details?.capability).toMatch(/^model\.mutate:/);
    expect(Y.encodeStateAsUpdate(reeval)).toEqual(original);

    const attrs = (id: string) => snapshotToIfcx(drafts.get(id)!.doc).data.find(node => node.path === 'shelf-1')!.attributes!;
    const initial = attrs(draft_id)['usd::xformop'];
    await call('draft_apply_param_ops', { draft_id, ops: [remove] });
    expect(attrs(draft_id)).toMatchObject({ 'ifclite::deleted': true, 'usd::xformop': initial });
    const deleted = Y.encodeStateAsUpdate(doc);
    expect((await refusal('draft_apply_param_ops', { draft_id, ops: [place()] })).code).toBe('INVALID_INPUT');
    expect(Y.encodeStateAsUpdate(doc)).toEqual(deleted);

    const wide = await open(['model.delete', 'model.mutate:xformop']);
    await call('draft_apply_param_ops', { draft_id: wide, ops: [move, remove] });
    expect(attrs(wide)['ifclite::deleted']).toBe(true);
    expect(attrs(wide)['usd::xformop']).toHaveProperty('transform.3.0', 8);
  }, 60_000);

  it.skipIf(MISSING)('keeps unreferenced base paths reserved after inherited and current draft deletions', async () => {
    const file = { ...FILE, data: [...FILE.data,
      { path: 'gone', attributes: { 'ifclite::deleted': true } },
      { path: 'loose', attributes: cls('IfcWall') },
    ] };
    registry.add(await loadIfcModelFromBytes(bytes(file), 'reserved.ifcx', 'reserved'));
    const draft_id = await draftOn({ base: 'reserved' });
    await call('draft_apply_ops', { draft_id, ops: [{ op: 'delete_entity', path: 'loose' }] });
    const { doc } = getLayerWorkspace().drafts.get(draft_id)!;
    const before = Y.encodeStateAsUpdate(doc);
    for (const path of ['gone', 'loose']) {
      expect(snapshotToIfcx(doc).data.some(node => node.path === path)).toBe(false);
      const error = await refusal('draft_apply_param_ops', { draft_id, ops: [place({ path })] });
      expect(error).toMatchObject({ code: 'INVALID_INPUT', details: { index: 0 } });
      expect(error.message).toContain(`${path} cannot be the path of a new object`);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    }
  }, 60_000);

  it('requires the owner and mutate permission before evaluating', async () => {
    const draft_id = await draftOn({}, makeCtx({ session: { id: 'a', principal: 'ann' } }));
    const input = { draft_id, ops: [place()] };
    const bob = makeCtx({ session: { id: 'a', principal: 'bob' } });
    expect((await refusal('draft_apply_param_ops', input, bob)).code).toBe('ENTITY_NOT_FOUND');
    expect((await refusal('draft_apply_param_ops', input, makeCtx({ scope: readOnlyScope() }))).code).toBe('PERMISSION_DENIED');
  });

  it.skipIf(MISSING)('invalidates even a queued evaluation when an ordinary edit wins', async () => {
    const draft_id = await draftOn();
    const { doc } = getLayerWorkspace().drafts.get(draft_id)!;
    const first = call('draft_apply_param_ops', { draft_id: await draftOn(), ops: [place()] });
    const queued = refusal('draft_apply_param_ops', { draft_id, ops: [place()] });
    await call('draft_apply_ops', { draft_id, ops: [{ op: 'set_attribute', path: 'wall', name: 'bsi::ifc::prop::Name', value: 'W' }] });
    const edited = Y.encodeStateAsUpdate(doc);
    await first;
    expect(await queued).toMatchObject({ code: 'STATE_CHANGED', details: { index: 0, cause: 'stale' } });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(edited);
  }, 60_000);

  it.skipIf(MISSING)('rechecks after a delayed worker reply, even when evaluation succeeded', async () => {
    const draft_id = await draftOn();
    const { drafts } = getLayerWorkspace();
    const draft = drafts.get(draft_id)!;
    const { doc } = draft;
    const controller = new AbortController();
    let live = fullScope();
    const ctx = makeCtx({ signal: controller.signal, currentScope: () => live });
    const run = ParamWorker.prototype.call;
    const spy = vi.spyOn(ParamWorker.prototype, 'call');
    async function race(intervene: () => void, code: string) {
      let expected = Y.encodeStateAsUpdate(doc);
      spy.mockImplementationOnce(async function (this: ParamWorker, ...args) {
        const reply = await run.call(this, ...args);
        expect(reply.result.ok).toBe(true);
        intervene();
        expected = Y.encodeStateAsUpdate(doc);
        return reply;
      });
      expect((await refusal('draft_apply_param_ops', { draft_id, ops: [place()] }, ctx)).code).toBe(code);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(expected);
    }
    await race(() => doc.getMap('other').set('revision', 1), 'STATE_CHANGED');
    await race(() => drafts.set(draft_id, { ...draft }), 'STATE_CHANGED');
    drafts.set(draft_id, draft);
    await race(() => { live = readOnlyScope(); }, 'PERMISSION_DENIED');
    live = fullScope();
    await race(() => controller.abort(), 'CANCELLED');
  }, 60_000);
});
