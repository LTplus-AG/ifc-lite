/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tracked write nodes through the scheduler: create on first run, keep on
 * an identical re-run, update on a param change, remove vanished lanes,
 * retry failed lanes, and `replace` re-creates under fresh GUIDs.
 */

import { describe, expect, it } from 'vitest';
import type { FlowDocument } from './document.js';
import { NodeRegistry, type NodeDef } from './registry.js';
import { ORPHAN_NODE_ID } from './orphans.js';
import { MemoCache, runFlow, type RunLogEntry } from './scheduler.js';
import { MemoryTrackingStore } from './tracking.js';
import { list } from './values.js';

interface Elements {
  created: Map<string, { laneKey: string; value: unknown }>;
  log: string[];
}

const place: NodeDef<Elements> = {
  type: 'test.place',
  title: 'Place',
  category: 'test',
  inputs: [
    { name: 'at', type: { kind: 'entity', access: 'item' } },
    { name: 'size', type: { kind: 'scalar', access: 'item' } },
  ],
  outputs: [{ name: 'entity', type: { kind: 'entity', access: 'item' } }],
  params: [],
  capabilities: ['model.create'],
  writes: 'model',
  tracked: true,
  run: (ctx, inputs) => {
    const t = ctx.tracking!;
    ctx.host.log.push(`${t.action}:${t.globalId}`);
    if (inputs.size === 'boom') throw new Error('boom');
    if (t.action !== 'keep') ctx.host.created.set(t.globalId, { laneKey: ctx.laneKey!, value: inputs.size });
    return { entity: { globalId: t.globalId } };
  },
  remove: (ctx, globalId) => {
    ctx.host.log.push(`remove:${globalId}`);
    ctx.host.created.delete(globalId);
  },
};

const wallsNode = (walls: string[]): NodeDef<Elements> => ({
  type: 'test.walls',
  title: 'Walls',
  category: 'test',
  inputs: [],
  outputs: [{ name: 'walls', type: { kind: 'entity', access: 'list' } }],
  params: [],
  capabilities: [],
  run: () => ({ walls: walls.map((globalId) => ({ globalId })) }),
});

const sizeNode: NodeDef<Elements> = {
  type: 'test.size',
  title: 'Size',
  category: 'test',
  inputs: [],
  outputs: [{ name: 'size', type: { kind: 'scalar', access: 'item' } }],
  params: [{ name: 'value', kind: 'string', default: 's' }],
  capabilities: [],
  run: (_c, _i, p) => ({ size: p.value }),
};

const doc: FlowDocument = {
  flowVersion: 1,
  id: 'g4',
  name: 'columns',
  capabilities: [],
  inputs: [],
  outputs: [],
  nodes: [
    { id: 'walls', type: 'test.walls' },
    { id: 'size', type: 'test.size' },
    { id: 'place', type: 'test.place', label: 'columns at walls' },
  ],
  edges: [
    { from: ['walls', 'walls'], to: ['place', 'at'] },
    { from: ['size', 'size'], to: ['place', 'size'] },
  ],
};

const countCreated: NodeDef<Elements> = {
  type: 'test.countCreated', title: 'Count', category: 'test', reads: 'model',
  inputs: [], outputs: [{ name: 'count', type: { kind: 'scalar', access: 'item' } }], params: [], capabilities: [],
  run: (ctx) => ({ count: ctx.host.created.size }),
};
const countDoc: FlowDocument = { ...doc, nodes: [{ id: 'count', type: 'test.countCreated' }], edges: [] };

const KEY = 'columns/columns at walls';
const elements = (): Elements => ({ created: new Map(), log: [] });
const reg = (walls: string[]) => new NodeRegistry<Elements>().registerAll([wallsNode(walls), sizeNode, place]);
const trackingOf = (r: Awaited<ReturnType<typeof runFlow>>) => r.reports.find((x) => x.nodeId === 'place')?.tracking;

describe('tracked nodes', () => {
  it('creates, keeps, updates, and removes vanished lanes across runs', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();

    const first = await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    expect(trackingOf(first)).toEqual({ created: 2, updated: 0, kept: 0, removed: 0 });
    const guids = [...e.created.keys()];
    expect(guids).toHaveLength(2);
    expect(store.load(KEY)?.entries.W1.globalId).toBe(guids[0]);

    const same = await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    expect(trackingOf(same)).toEqual({ created: 0, updated: 0, kept: 2, removed: 0 });
    expect(same.outputs.get('place')?.get('entity')).toEqual(list([{ globalId: guids[0] }, { globalId: guids[1] }]));

    const bigger = await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store, inputs: { 'size.value': 'L' } });
    expect(trackingOf(bigger)).toEqual({ created: 0, updated: 2, kept: 0, removed: 0 });
    expect([...e.created.keys()]).toEqual(guids);

    const fewer = await runFlow(doc, { host: e, registry: reg(['W2', 'W3']), tracking: store, inputs: { 'size.value': 'L' } });
    expect(trackingOf(fewer)).toEqual({ created: 1, updated: 0, kept: 1, removed: 1 });
    expect(e.log.filter((l) => l.startsWith('remove:'))).toEqual([`remove:${guids[0]}`]);
    expect(e.created.has(guids[0])).toBe(false);
    expect(e.created.get(guids[1])).toEqual({ laneKey: 'W2', value: 'L' });
  });

  it('GUIDs depend on the tracking key and lane key only — a reload or another graph id changes nothing', async () => {
    const a = elements();
    const b = elements();
    await runFlow(doc, { host: a, registry: reg(['W1']), tracking: new MemoryTrackingStore() });
    await runFlow({ ...doc, id: 'another-id' }, { host: b, registry: reg(['W1']), tracking: new MemoryTrackingStore() });
    expect([...b.created.keys()]).toEqual([...a.created.keys()]);
  });

  it('a lane that failed keeps its previous entry so the next run retries instead of forgetting the element', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store });
    const before = store.load(KEY)!.entries.W1;
    const failed = await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store, inputs: { 'size.value': 'boom' } });
    expect(failed.reports.find((r) => r.nodeId === 'place')?.laneErrors).toBe(1);
    expect(store.load(KEY)!.entries.W1).toEqual(before);
    const retried = await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store, inputs: { 'size.value': 'ok' } });
    expect(trackingOf(retried)).toEqual({ created: 0, updated: 1, kept: 0, removed: 0 });
  });

  it('replace mode re-creates every lane under fresh GUIDs and removes the old ones', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    const replacing: FlowDocument = { ...doc, nodes: doc.nodes.map((n) => (n.id === 'place' ? { ...n, tracking: 'replace' as const } : n)) };
    await runFlow(replacing, { host: e, registry: reg(['W1']), tracking: store });
    const [g1] = [...e.created.keys()];
    const second = await runFlow(replacing, { host: e, registry: reg(['W1']), tracking: store });
    expect(trackingOf(second)).toEqual({ created: 1, updated: 0, kept: 0, removed: 1 });
    expect(e.created.has(g1)).toBe(false);
    expect(e.created.size).toBe(1);
  });

  it('a duplicate driving entity is skipped, not counted as a failed lane that drops the first lane entry', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    const first = await runFlow(doc, { host: e, registry: reg(['W1', 'W1']), tracking: store });
    expect(first.log.some((l) => l.message.includes('duplicate lane key'))).toBe(true);
    expect(trackingOf(first)).toEqual({ created: 1, updated: 0, kept: 0, removed: 0 });
    expect(store.load(KEY)?.entries.W1).toBeDefined();
    // Before: the entry was dropped, and the re-run planned `create` against
    // the element the first run had made.
    const again = await runFlow(doc, { host: e, registry: reg(['W1', 'W1']), tracking: store });
    expect(trackingOf(again)).toEqual({ created: 0, updated: 0, kept: 1, removed: 0 });
    expect(e.created.size).toBe(1);
  });

  it('a set whose node was deleted from the graph is removed from the model and dropped from the store', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    expect(store.load(KEY)?.nodeType).toBe('test.place');
    const guids = [...e.created.keys()];

    const withoutPlace: FlowDocument = { ...doc, nodes: doc.nodes.filter((n) => n.id !== 'place'), edges: [] };
    const r = await runFlow(withoutPlace, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    expect(r.ok).toBe(true);
    expect(r.writes).toBe(1);
    expect(e.log.filter((l) => l.startsWith('remove:'))).toEqual(guids.map((g) => `remove:${g}`));
    expect(e.created.size).toBe(0);
    expect(store.keys()).toEqual([]);
    expect(r.log.find((l) => l.nodeId === ORPHAN_NODE_ID)?.message).toContain(`removed 2 element(s) of deleted node "${KEY}"`);
  });

  it('a renamed tracking key removes the old set and creates the new one', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store });
    const [old] = [...e.created.keys()];
    const renamed: FlowDocument = { ...doc, nodes: doc.nodes.map((n) => (n.id === 'place' ? { ...n, trackingKey: 'columns/v2' } : n)) };
    const r = await runFlow(renamed, { host: e, registry: reg(['W1']), tracking: store });
    expect(trackingOf(r)).toEqual({ created: 1, updated: 0, kept: 0, removed: 0 });
    expect(e.created.has(old)).toBe(false);
    expect(store.keys()).toEqual(['columns/v2']);
  });

  it('an orphaned set whose type is unknown stays in the store, with a warning, rather than being forgotten', async () => {
    const store = new MemoryTrackingStore();
    store.save({ trackingKey: 'columns/gone', generation: 0, entries: { a: { globalId: 'G', digest: 'd' } }, nodeType: 'test.vanished' });
    const e = elements();
    const r = await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store });
    expect(r.ok).toBe(true);
    expect(store.load('columns/gone')).toBeDefined();
    expect(r.log.find((l) => l.nodeId === ORPHAN_NODE_ID)?.level).toBe('warn');
  });

  it('a failed orphan removal keeps the set for the next run and fails the run', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store });
    const locked = new Error('locked');
    const failingRemove: NodeDef<Elements> = { ...place, remove: () => { throw locked; } };
    const registry = new NodeRegistry<Elements>().registerAll([wallsNode(['W1']), sizeNode, failingRemove]);
    const withoutNode: FlowDocument = { ...doc, nodes: doc.nodes.filter((n) => n.id !== 'place'), edges: [] };
    const renamed: FlowDocument = { ...doc, nodes: doc.nodes.map((n) => (n.id === 'place' ? { ...n, trackingKey: 'columns/renamed' } : n)) };
    for (const [graph, keys] of [[withoutNode, [KEY]], [renamed, [KEY, 'columns/renamed']]] as const) {
      const seen: { entry: RunLogEntry; error: unknown }[] = [];
      const r = await runFlow(graph, { host: e, registry, tracking: store, onError: (entry, error) => seen.push({ entry, error }) });
      expect(r.ok).toBe(false);
      expect([...store.keys()].sort()).toEqual([...keys].sort());
      const errors = r.log.filter((l) => l.level === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toContain('locked');
      // The host hears of the failure once, with the log's own entry and the thrown error itself.
      expect(seen).toHaveLength(1);
      expect(seen[0].entry).toBe(errors[0]);
      expect(seen[0].entry.nodeId).toBe(ORPHAN_NODE_ID);
      expect(seen[0].error).toBe(locked);
    }
  });

  it('a retyped node reports each failed removal of the old elements once, and the next run retries only those', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    const [g1, g2] = [...e.created.keys()];
    const locked = new Error('locked');
    const flaky: NodeDef<Elements> = { ...place, remove: (ctx, globalId) => { if (globalId === g2) throw locked; place.remove!(ctx, globalId); } };
    const other: NodeDef<Elements> = { ...place, type: 'test.place2' };
    const retyped: FlowDocument = { ...doc, nodes: doc.nodes.map((n) => (n.id === 'place' ? { ...n, type: 'test.place2' } : n)) };
    const seen: { entry: RunLogEntry; error: unknown }[] = [];
    const onError = (entry: RunLogEntry, error: unknown) => seen.push({ entry, error });
    const r = await runFlow(retyped, { host: e, registry: new NodeRegistry<Elements>().registerAll([wallsNode(['W1', 'W2']), sizeNode, flaky, other]), tracking: store, onError });
    expect(r.ok).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].error).toBe(locked);
    expect(seen[0].entry).toMatchObject({ nodeId: 'place', laneKey: 'W2', level: 'error' });
    // The log also holds the engine's own refusal of the node, which nothing threw.
    const errors = r.log.filter((l) => l.level === 'error');
    expect(errors).toHaveLength(2);
    expect(seen[0].entry).toBe(errors[0]);
    expect(errors[1].message).toContain('give this node its own tracking key');
    expect(Object.values(store.load(KEY)!.entries).map((x) => x.globalId)).toEqual([g2]);

    const retried = await runFlow(retyped, { host: e, registry: new NodeRegistry<Elements>().registerAll([wallsNode(['W1', 'W2']), sizeNode, place, other]), tracking: store, onError });
    expect(retried.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(e.log.filter((l) => l.startsWith('remove:'))).toEqual([`remove:${g1}`, `remove:${g2}`]);
    expect(store.load(KEY)?.nodeType).toBe('test.place2');
  });

  it('a vanished lane whose removal threw keeps its entry, so the next run retries the removal', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    const [g1] = [...e.created.keys()];
    const locked: NodeDef<Elements> = { ...place, remove: (ctx, globalId) => { if (globalId === g1) throw new Error('locked'); ctx.host.created.delete(globalId); } };
    const registry = new NodeRegistry<Elements>().registerAll([wallsNode(['W2']), sizeNode, locked]);
    const r = await runFlow(doc, { host: e, registry, tracking: store });
    expect(r.reports.find((x) => x.nodeId === 'place')?.laneErrors).toBe(1);
    expect(Object.keys(store.load(KEY)!.entries).sort()).toEqual(['W1', 'W2']);
    const retried = await runFlow(doc, { host: e, registry: reg(['W2']), tracking: store });
    expect(trackingOf(retried)).toEqual({ created: 0, updated: 0, kept: 1, removed: 1 });
    expect(e.created.has(g1)).toBe(false);
    expect(Object.keys(store.load(KEY)!.entries)).toEqual(['W2']);
  });

  it('a create that failed leaves no entry, so the next run plans create again under the same GlobalId', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    const failed = await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store, inputs: { 'size.value': 'boom' } });
    expect(failed.reports.find((r) => r.nodeId === 'place')?.laneErrors).toBe(1);
    expect(store.load(KEY)?.entries).toEqual({});
    const retried = await runFlow(doc, { host: e, registry: reg(['W1']), tracking: store });
    expect(trackingOf(retried)).toEqual({ created: 1, updated: 0, kept: 0, removed: 0 });
    expect(e.log.filter((l) => l.startsWith('create:'))).toEqual([e.log[0], e.log[0]]);
  });

  it('a set made by another node type under the same key is removed through that type, not adopted', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    const guids = [...e.created.keys()];
    const other: NodeDef<Elements> = { ...place, type: 'test.place2' };
    const registry = new NodeRegistry<Elements>().registerAll([wallsNode(['W1', 'W2']), sizeNode, place, other]);
    const retyped: FlowDocument = { ...doc, nodes: doc.nodes.map((n) => (n.id === 'place' ? { ...n, type: 'test.place2' } : n)) };
    const r = await runFlow(retyped, { host: e, registry, tracking: store });
    expect(r.ok).toBe(true);
    expect(e.log.filter((l) => l.startsWith('remove:'))).toEqual(guids.map((g) => `remove:${g}`));
    expect(trackingOf(r)).toEqual({ created: 2, updated: 0, kept: 0, removed: 0 });
    expect(store.load(KEY)?.nodeType).toBe('test.place2');

    // Removal succeeded but the new node then failed: the store must not still
    // name the removed elements under the old type, or the next run retries a
    // removal of nothing and blocks the node again.
    const store3 = new MemoryTrackingStore();
    const e3 = elements();
    await runFlow(doc, { host: e3, registry: reg(['W1']), tracking: store3 });
    const failing = await runFlow(retyped, { host: e3, registry, tracking: store3, inputs: { 'size.value': 'boom' } });
    expect(failing.reports.find((x) => x.nodeId === 'place')?.laneErrors).toBe(2);
    expect(e3.created.size).toBe(0);
    expect(store3.load(KEY)).toEqual({ trackingKey: KEY, generation: 0, entries: {}, nodeType: 'test.place2' });

    // The old type cannot remove (unknown here): the node fails rather than overwriting the set.
    const store2 = new MemoryTrackingStore();
    store2.save({ trackingKey: KEY, generation: 0, entries: { a: { globalId: 'G', digest: 'd' } }, nodeType: 'test.vanished' });
    const blocked = await runFlow(doc, { host: elements(), registry: reg(['W1']), tracking: store2 });
    expect(blocked.ok).toBe(false);
    expect(blocked.reports.find((x) => x.nodeId === 'place')?.error).toContain('give this node its own tracking key');
    expect(store2.load(KEY)?.nodeType).toBe('test.vanished');
  });

  it('cancellation while a previous independent async node drains prevents retyped tracking deletion (#6612)', async () => {
    const store = new MemoryTrackingStore();
    const host = elements();
    await runFlow(doc, { host, registry: reg(['W1', 'W2']), tracking: store });
    const existing = structuredClone(store.load(KEY));
    const globalIds = [...host.created.keys()];
    host.log.length = 0;
    let entered!: () => void;
    let settle!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const wait: NodeDef<Elements> = { type: 'test.pending', title: 'Pending', category: 'test',
      inputs: [], outputs: [], params: [], capabilities: [],
      run: async () => { entered(); await pending; return {}; },
    };
    const retyped: NodeDef<Elements> = { ...place, type: 'test.place2', inputs: [] };
    const graph: FlowDocument = { ...doc, nodes: [
      { id: 'pending', type: 'test.pending' },
      { id: 'place', type: 'test.place2', label: 'columns at walls' },
    ], edges: [] };
    const controller = new AbortController();
    const running = runFlow(graph, { host, registry: new NodeRegistry<Elements>().registerAll([wait, place, retyped]), tracking: store, signal: controller.signal });
    await started;
    controller.abort(); settle();
    const result = await running;
    expect(result.ok).toBe(false);
    expect(result.reports.find((report) => report.nodeId === 'place')?.error).toBe('aborted');
    expect(host.log).toEqual([]);
    expect([...host.created.keys()]).toEqual(globalIds);
    expect(store.load(KEY)).toEqual(existing);
    expect(result.outputs.has('pending')).toBe(false);
  });

  it('accounts a successful lane completing after abort and prevents reuse of pre-write model reads (#6612)', async () => {
    const host = elements();
    const cache = new MemoCache();
    await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().register(countCreated), cache });
    let entered!: () => void, settle!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const slowPlace: NodeDef<Elements> = { ...place, run: async (ctx, inputs, params) => {
      const output = await place.run(ctx, inputs, params);
      entered(); await pending;
      return output;
    } };
    const tracking = new MemoryTrackingStore();
    const controller = new AbortController();
    const running = runFlow(doc, { host, registry: new NodeRegistry<Elements>().registerAll([wallsNode(['W1', 'W2']), sizeNode, slowPlace]),
      tracking, cache, signal: controller.signal });
    await started;
    controller.abort(); settle();
    const result = await running;
    expect(result.ok).toBe(false);
    expect(host.created.size, 'the first lane wrote; cancellation prevented the second lane').toBe(1);
    expect(result.writes).toBe(1);
    expect(cache.writeGeneration).toBe(1);
    expect(Object.keys(tracking.load(KEY)?.entries ?? {})).toEqual(['W1']);
    expect(tracking.load(KEY)?.entries.W1.globalId).toBe([...host.created.keys()][0]);
    const next = await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().register(countCreated), cache });
    expect(next.outputs.get('count')?.get('count')).toEqual({ kind: 'item', value: 1 });
    expect(next.reports[0].status, 'the previously memoised zero-count read must be recomputed').toBe('ok');
    const cleanup = await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().registerAll([countCreated, place]), tracking });
    expect(cleanup.ok).toBe(true);
    expect(host.created.size).toBe(0);
    expect(tracking.load(KEY)).toBeUndefined();
  });


  for (const mode of ['update', 'replace'] as const) it(`cancelled ${mode} preserves prior unrun/vanished lanes and owns completed replacements (#6612)`, async () => {
    const host = elements(), tracking = new MemoryTrackingStore();
    await runFlow(doc, { host, registry: reg(['W0', 'W1', 'W2']), tracking });
    const previous = tracking.load(KEY)!;
    let entered!: () => void, settle!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const slowPlace: NodeDef<Elements> = { ...place, run: async (ctx, inputs, params) => {
      const output = await place.run(ctx, inputs, params);
      entered(); await pending; return output;
    } };
    const graph: FlowDocument = { ...doc, nodes: doc.nodes.map((node) => node.id === 'place'
      ? { ...node, tracking: mode } : node.id === 'size' ? { ...node, params: { value: 'updated' } } : node) };
    const controller = new AbortController();
    const running = runFlow(graph, { host, registry: new NodeRegistry<Elements>().registerAll([wallsNode(['W1', 'W2', 'W3']), sizeNode, slowPlace]),
      tracking, signal: controller.signal });
    await started;
    controller.abort(); settle();
    const result = await running;
    expect(result.ok).toBe(false);
    const saved = tracking.load(KEY)!;
    expect(saved.entries.W0).toEqual(previous.entries.W0);
    expect(saved.entries.W2).toEqual(previous.entries.W2);
    expect(saved.entries.W3).toBeUndefined();
    expect(host.created.get(saved.entries.W1.globalId)?.value).toBe('updated');
    expect(new Set(Object.values(saved.entries).map((entry) => entry.globalId))).toEqual(new Set(host.created.keys()));
    expect(host.log.some((entry) => entry.startsWith('remove:'))).toBe(false);
    expect(host.created.size).toBe(mode === 'replace' ? 4 : 3);
    const cleanup = await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().registerAll([countCreated, place]), tracking });
    expect(cleanup.ok).toBe(true);
    expect(host.created.size).toBe(0);
    expect(tracking.load(KEY)).toBeUndefined();
  });

  it('a failed replacement removal retains both generations until retry and orphan cleanup (#6612)', async () => {
    const host = elements(), tracking = new MemoryTrackingStore();
    await runFlow(doc, { host, registry: reg(['W1']), tracking });
    const oldGlobalId = [...host.created.keys()][0];
    const replaceDoc: FlowDocument = { ...doc, nodes: doc.nodes.map((node) => node.id === 'place' ? { ...node, tracking: 'replace' } : node) };
    const locked: NodeDef<Elements> = { ...place, remove: () => { throw new Error('locked'); } };
    const result = await runFlow(replaceDoc, { host, registry: new NodeRegistry<Elements>().registerAll([wallsNode(['W1']), sizeNode, locked]), tracking });
    expect(result.reports.find((report) => report.nodeId === 'place')?.laneErrors).toBe(1);
    const saved = tracking.load(KEY)!;
    expect(saved.entries.W1.globalId).not.toBe(oldGlobalId);
    expect(new Set(Object.values(saved.entries).map((entry) => entry.globalId))).toEqual(new Set(host.created.keys()));
    expect(host.created.size).toBe(2);
    const retry = await runFlow(doc, { host, registry: reg(['W1']), tracking });
    expect(retry.ok).toBe(true);
    expect(host.created.has(oldGlobalId)).toBe(false);
    expect(host.created.size).toBe(1);
    expect(Object.keys(tracking.load(KEY)!.entries)).toEqual(['W1']);
    const cleanup = await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().registerAll([countCreated, place]), tracking });
    expect(cleanup.ok).toBe(true);
    expect(host.created.size).toBe(0);
    expect(tracking.load(KEY)).toBeUndefined();
  });

  it('cancellation during asynchronous removal preserves unremoved entries and stops later deletions (#6612)', async () => {
    const store = new MemoryTrackingStore();
    const host = elements();
    await runFlow(doc, { host, registry: reg(['W1', 'W2']), tracking: store });
    const globalIds = [...host.created.keys()];
    let entered!: () => void;
    let settle!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const slowRemove: NodeDef<Elements> = { ...place, remove: async (ctx, globalId) => {
      entered(); await pending; ctx.host.created.delete(globalId);
    } };
    const cache = new MemoCache();
    await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().register(countCreated), cache });
    const controller = new AbortController();
    const running = runFlow(doc, { host, registry: new NodeRegistry<Elements>().registerAll([wallsNode([]), sizeNode, slowRemove]), tracking: store, signal: controller.signal, cache });
    await started;
    controller.abort(); settle();
    const result = await running;
    expect(result.ok).toBe(false);
    expect(result.writes).toBe(1);
    expect(cache.writeGeneration).toBe(1);
    const next = await runFlow(countDoc, { host, registry: new NodeRegistry<Elements>().register(countCreated), cache });
    expect(next.outputs.get('count')?.get('count')).toEqual({ kind: 'item', value: 1 });
    expect(next.reports[0].status).toBe('ok');
    expect([...host.created.keys()]).toEqual([globalIds[1]]);
    expect(Object.values(store.load(KEY)?.entries ?? {}).map((entry) => entry.globalId)).toEqual([globalIds[1]]);
  });

  it('a partly failed orphan removal keeps only the entries still to remove', async () => {
    const store = new MemoryTrackingStore();
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1', 'W2']), tracking: store });
    const [g1, g2] = [...e.created.keys()];
    const flaky: NodeDef<Elements> = { ...place, remove: (ctx, globalId) => { if (globalId === g2) throw new Error('locked'); ctx.host.created.delete(globalId); } };
    const registry = new NodeRegistry<Elements>().registerAll([wallsNode(['W1', 'W2']), sizeNode, flaky]);
    const r = await runFlow({ ...doc, nodes: doc.nodes.filter((n) => n.id !== 'place'), edges: [] }, { host: e, registry, tracking: store });
    expect(r.ok).toBe(false);
    expect(e.created.has(g1)).toBe(false);
    expect(Object.values(store.load(KEY)!.entries).map((x) => x.globalId)).toEqual([g2]);
  });

  it('without a tracking store every run creates, so a caller that wants re-runs must supply one', async () => {
    const e = elements();
    await runFlow(doc, { host: e, registry: reg(['W1']) });
    const r = await runFlow(doc, { host: e, registry: reg(['W1']) });
    expect(trackingOf(r)).toEqual({ created: 1, updated: 0, kept: 0, removed: 0 });
    expect(e.created.size).toBe(1);
  });

  // Issue #5197: `remove` is optional on `NodeDef`, and nothing makes
  // `tracked: true` imply it. A vanished lane whose node type simply has no
  // `remove` hook must land in the same place as one whose `remove` threw
  // (see the test above) — orphans.ts's `removeSet` guard already treats
  // the two identically; the scheduler's own remove loop must too.
  describe('a tracked node type with no remove hook at all (#5197)', () => {
    // `place` always defines `remove`; strip the property rather than set it
    // to `undefined`, so this matches a real registration that never wrote one.
    const { remove: _unused, ...noRemoveBase } = place;
    const noRemove: NodeDef<Elements> = noRemoveBase;
    const regNoRemove = (walls: string[]) => new NodeRegistry<Elements>().registerAll([wallsNode(walls), sizeNode, noRemove]);

    it('vanished lanes stay in the model, are not counted as removed, and keep their tracking entry for a retry', async () => {
      const store = new MemoryTrackingStore();
      const e = elements();

      await runFlow(doc, { host: e, registry: regNoRemove(['W1', 'W2', 'W3']), tracking: store });
      expect(e.created.size).toBe(3);
      const guidsBefore = [...e.created.keys()].sort();
      expect(Object.keys(store.load(KEY)!.entries).sort()).toEqual(['W1', 'W2', 'W3']);

      const r = await runFlow(doc, { host: e, registry: regNoRemove(['W1']), tracking: store });
      expect(r.ok).toBe(true);

      // 1. Still in the model — nothing ran to remove them.
      expect(e.created.size).toBe(3);
      expect([...e.created.keys()].sort()).toEqual(guidsBefore);

      // 2. NOT counted as removed: the bug reported `removed: 2` here
      // because `def.remove?.()` on an absent hook is a silent no-op.
      expect(trackingOf(r)).toEqual({ created: 0, updated: 0, kept: 1, removed: 0 });

      // 3. Their entries are RETAINED in the tracking store, not dropped —
      // the bug persisted `trackingPlan.next`, which already excluded them,
      // so a later run could never retry the removal.
      expect(Object.keys(store.load(KEY)!.entries).sort()).toEqual(['W1', 'W2', 'W3']);

      // A warning names the condition, mirroring orphans.ts's `removeSet` guard.
      expect(r.log.some((l) => l.nodeId === 'place' && l.level === 'warn' && l.message.includes('no remove hook'))).toBe(true);
    });

    it('a later run can still retry: once the node regains a remove hook, the retained entries are removed normally', async () => {
      const store = new MemoryTrackingStore();
      const e = elements();
      await runFlow(doc, { host: e, registry: regNoRemove(['W1', 'W2']), tracking: store });
      await runFlow(doc, { host: e, registry: regNoRemove([]), tracking: store });
      expect(Object.keys(store.load(KEY)!.entries).sort()).toEqual(['W1', 'W2']);

      // The node is re-registered with its remove hook restored.
      const retried = await runFlow(doc, { host: e, registry: reg([]), tracking: store });
      expect(trackingOf(retried)).toEqual({ created: 0, updated: 0, kept: 0, removed: 2 });
      expect(e.created.size).toBe(0);
      expect(store.load(KEY)?.entries ?? {}).toEqual({});
    });
  });
});
