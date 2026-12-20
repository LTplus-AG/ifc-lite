/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Review checkpoints (#6923). Invariants: a checkpoint is plain JSON and
 * survives a JSON round trip unchanged; only the proposal a reviewer approved
 * (by digest) can be claimed; it is claimed at most once, also under
 * concurrent claims; a graph or source change after review refuses the
 * claim; an owner lost mid-resume never hands the checkpoint to a second
 * owner.
 */

import { describe, expect, it, vi } from 'vitest';
import { CheckpointNotPortableError, checkpointProposal, createCheckpoint, graphDigest, resumeOutputs, type FlowCheckpoint } from './checkpoint-record.js';
import {
  approveCheckpoint, CheckpointError, claimCheckpoint, finishCheckpoint, MemoryCheckpointStore, parseCheckpoint,
  recoverCheckpoint, rejectCheckpoint, releaseCheckpoint, startCheckpoint, updateCheckpoint,
} from './checkpoint-state.js';
import { FLOW_VERSION, type FlowDocument } from './document.js';
import { NodeRegistry } from './registry.js';
import { runFlow } from './scheduler.js';

const table = { kind: 'table', access: 'item' } as const;
interface Host { sunk: unknown[]; handle?: unknown }
const registry = new NodeRegistry<Host>().registerAll([
  {
    type: 't.rows', title: 'Rows', category: 't', inputs: [], outputs: [{ name: 't', type: table }], params: [], capabilities: [],
    run: (ctx) => ({ t: ctx.host.handle ?? { columns: [{ name: 'GlobalId', type: 'identifier' }], rows: [{ GlobalId: 'a' }, { GlobalId: 'b' }], key: 'GlobalId' } }),
  },
  {
    type: 't.classify', title: 'Classify', category: 't', inputs: [{ name: 't', type: table }], outputs: [{ name: 'labels', type: { kind: 'scalar', access: 'list' } }],
    params: [], capabilities: [], volatile: true, review: 'required',
    run: () => ({ labels: ['wall', 'unknown'] }),
  },
  {
    type: 't.sink', title: 'Sink', category: 't', inputs: [{ name: 'v', type: { kind: 'scalar', access: 'list' } }], outputs: [], params: [], capabilities: [], writes: 'model',
    run: (ctx, i) => { ctx.host.sunk.push(i.v); return {}; },
  },
]);
const doc: FlowDocument = {
  flowVersion: FLOW_VERSION, id: 'g', name: 'classify', capabilities: [], inputs: [], outputs: [],
  nodes: [{ id: 'rows', type: 't.rows', pos: [0, 0] }, { id: 'ai', type: 't.classify' }, { id: 'sink', type: 't.sink' }],
  edges: [{ from: ['rows', 't'], to: ['ai', 't'] }, { from: ['ai', 'labels'], to: ['sink', 'v'] }],
};

async function paused(host: Host = { sunk: [] }): Promise<FlowCheckpoint> {
  const result = await runFlow(doc, { host, registry });
  return createCheckpoint({ doc, registry, result, sourceDigest: 'model-hash-1', budget: { requests: 2 }, now: 1_000 });
}

const claim = (owner: string, now = 2_000) => ({ owner, graphDigest: graphDigest(doc, {}, registry), sourceDigest: 'model-hash-1', leaseMs: 60_000, now });

async function ownedClaim(checkpoint: FlowCheckpoint, input: Parameters<typeof claimCheckpoint>[1]): Promise<FlowCheckpoint> {
  const store = new MemoryCheckpointStore();
  await store.write(checkpoint, null);
  return updateCheckpoint(store, checkpoint.id, current => claimCheckpoint(current, input));
}

describe('createCheckpoint', () => {
  it('is plain JSON that round-trips and resumes the downstream node once with the reviewed value', async () => {
    const checkpoint = await paused();
    const revived = parseCheckpoint(JSON.parse(JSON.stringify(checkpoint)));
    expect(revived).toEqual(checkpoint);
    expect(checkpoint).toMatchObject({ state: 'prepared', reviewNodes: ['ai'], budget: { requests: 2 } });
    expect([...checkpointProposal(revived).keys()]).toEqual(['ai']);
    const host: Host = { sunk: [] };
    const resumed = await runFlow(doc, { host, registry, resume: resumeOutputs(await ownedClaim(approveCheckpoint(revived, revived.proposalDigest, 1_500), claim('owner', Date.now()))) });
    expect(host.sunk).toEqual([['wall', 'unknown']]);
    expect(resumed.reports.find((r) => r.nodeId === 'ai')?.status).toBe('restored');
  });

  it('names the node and port of a value that is not plain JSON', async () => {
    const host: Host = { sunk: [], handle: new Map([['opaque', 1]]) };
    await expect(paused(host)).rejects.toThrow(CheckpointNotPortableError);
    await expect(paused(host)).rejects.toThrow(/rows\.t/);
    class Handle { readonly token = 'viewer-only'; }
    await expect(paused({ sunk: [], handle: { key: 'GlobalId', columns: [], rows: [], extra: new Handle() } })).rejects.toThrow(/rows\.t\.extra/);
  });

  it('ignores layout but not params or Player inputs in the graph digest', () => {
    const moved = { ...doc, nodes: doc.nodes.map((n) => ({ ...n, pos: [9, 9] as const })) };
    expect(graphDigest(moved, {}, registry)).toBe(graphDigest(doc, {}, registry));
    const edited = { ...doc, nodes: doc.nodes.map((n) => (n.id === 'ai' ? { ...n, params: { categories: ['x'] } } : n)) };
    expect(graphDigest(edited, {}, registry)).not.toBe(graphDigest(doc, {}, registry));
    expect(graphDigest(doc, { 'rows.limit': 3 }, registry)).not.toBe(graphDigest(doc, {}, registry));
  });
});

describe('checkpoint lifecycle', () => {
  it('approves only the digest the reviewer saw', async () => {
    const checkpoint = await paused();
    expect(() => approveCheckpoint(checkpoint, 'other-digest')).toThrow(/different proposal/);
    expect(approveCheckpoint(checkpoint, checkpoint.proposalDigest).state).toBe('reviewed');
    expect(() => claimCheckpoint(checkpoint, claim('tab-a'))).toThrow(CheckpointError);
    expect(rejectCheckpoint(checkpoint).state).toBe('rejected');
  });

  it('refuses a proposal edited after approval', async () => {
    const reviewed = approveCheckpoint(await paused(), (await paused()).proposalDigest);
    const tampered = JSON.parse(JSON.stringify(reviewed)) as { outputs: Record<string, Record<string, { items: string[] }>> };
    tampered.outputs.ai.labels.items = ['door', 'door'];
    expect(() => parseCheckpoint(tampered)).toThrow(/do not match the proposal digest/);
  });

  it('refuses a claim after the graph or the sources changed', async () => {
    const checkpoint = await paused();
    const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
    expect(() => claimCheckpoint(reviewed, { ...claim('a'), graphDigest: 'changed' })).toThrow(expect.objectContaining({ code: 'graph-changed' }));
    expect(() => claimCheckpoint(reviewed, { ...claim('a'), sourceDigest: 'model-hash-2' })).toThrow(expect.objectContaining({ code: 'sources-changed' }));
  });

  it('lets exactly one of two concurrent claimers consume a reviewed checkpoint', async () => {
    const store = new MemoryCheckpointStore();
    const checkpoint = await paused();
    await store.write(approveCheckpoint(checkpoint, checkpoint.proposalDigest), null);
    const results = await Promise.allSettled([
      updateCheckpoint(store, checkpoint.id, (c) => claimCheckpoint(c, claim('tab-a'))),
      updateCheckpoint(store, checkpoint.id, (c) => claimCheckpoint(c, claim('tab-b'))),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ code: 'not-reviewed' });
    const owner = (await store.read(checkpoint.id))!.checkpoint.claim!.owner;
    const other = owner === 'tab-a' ? 'tab-b' : 'tab-a';
    expect(() => finishCheckpoint((results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<FlowCheckpoint>).value, other, { ok: true }))
      .toThrow(expect.objectContaining({ code: 'not-owner' }));
    const done = await updateCheckpoint(store, checkpoint.id, (c) => finishCheckpoint(c, owner, { ok: true }));
    expect(done.state).toBe('completed');
    await expect(updateCheckpoint(store, checkpoint.id, (c) => claimCheckpoint(c, claim('tab-c')))).rejects.toMatchObject({ code: 'not-reviewed' });
  });

  it('marks a failed resume and a lost owner as partially committed, never claimable again', async () => {
    const checkpoint = await paused();
    const applying = claimCheckpoint(approveCheckpoint(checkpoint, checkpoint.proposalDigest), claim('tab-a', 2_000));
    expect(finishCheckpoint(applying, 'tab-a', { ok: false, message: 'sink failed' })).toMatchObject({ state: 'partially-committed', outcome: { ok: false, message: 'sink failed' } });
    // Crash after claiming: before the lease runs out nothing changes; after it, the checkpoint is blocked.
    expect(recoverCheckpoint(applying, 2_000 + 30_000)).toBeNull();
    const recovered = recoverCheckpoint(applying, 2_000 + 60_001)!;
    expect(recovered.state).toBe('partially-committed');
    expect(() => claimCheckpoint(recovered, claim('tab-b', 70_000))).toThrow(expect.objectContaining({ code: 'not-reviewed' }));
    // Crash before claiming: a reviewed checkpoint is untouched by recovery and still claimable.
    const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
    expect(recoverCheckpoint(reviewed, 1e12)).toBeNull();
    expect(claimCheckpoint(reviewed, claim('tab-b')).state).toBe('applying');
  });
});

it('#7038 refuses a resume when a previously completed node now requires review', async () => {
  const checkpoint = await paused();
  const changed = new NodeRegistry<Host>().registerAll(registry.list().map(def =>
    def.type === 't.rows' ? { ...def, review: 'required' as const } : def));
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  expect(() => claimCheckpoint(reviewed, { ...claim('owner'), graphDigest: graphDigest(doc, {}, changed) }))
    .toThrow(expect.objectContaining({ code: 'graph-changed' }));
});

it('#7038 rejects malformed ports outside the proposal and invalid claim metadata', async () => {
  const checkpoint = await paused();
  for (const data of [{ kind: 'group', branches: 5 }, { kind: 'list', items: 5 }, { kind: 'item' }, { kind: 'unknown', value: 1 }]) {
    expect(() => parseCheckpoint({ ...checkpoint, outputs: { ...checkpoint.outputs, rows: { t: data } } }))
      .toThrow(/malformed or non-portable/);
  }
  for (const claim of [{ owner: 42, leaseUntil: 3, at: 2 }, { owner: 'me', leaseUntil: '3', at: 2 }, { owner: 'me', leaseUntil: Infinity, at: 2 }]) {
    expect(() => parseCheckpoint({ ...checkpoint, claim })).toThrow(/invalid claim/);
  }
});

it('#7038 rejects cyclic checkpoint values instead of hanging during portability validation', async () => {
  const checkpoint = await paused();
  const value: { again?: unknown } = {};
  value.again = value;
  expect(() => parseCheckpoint({ ...checkpoint, outputs: { ...checkpoint.outputs, rows: { t: { kind: 'item', value } } } }))
    .toThrow(/malformed or non-portable/);
});


it('#7038 renaming a graph or node invalidates approval for its default write target', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  const changedGraphs: FlowDocument[] = [
    { ...doc, name: 'different-target' },
    { ...doc, id: 'different-graph' },
    { ...doc, nodes: doc.nodes.map(node => node.id === 'sink' ? { ...node, label: 'different-target' } : node) },
  ];
  for (const changed of changedGraphs) {
    expect(() => claimCheckpoint(reviewed, { ...claim('owner'), graphDigest: graphDigest(changed, {}, registry) }))
      .toThrow(expect.objectContaining({ code: 'graph-changed' }));
  }
});


it('#7038 distinct runs at the same millisecond retain independent approvals', async () => {
  const first = await paused();
  const second = await paused();
  expect(first.createdAt).toBe(second.createdAt);
  expect(first.graphDigest).toBe(second.graphDigest);
  expect(first.proposalDigest).toBe(second.proposalDigest);
  expect(first.id).not.toBe(second.id);
  const store = new MemoryCheckpointStore();
  expect(await store.write(first, null)).toBe(true);
  expect(await store.write(second, null)).toBe(true);
  await updateCheckpoint(store, first.id, checkpoint => approveCheckpoint(checkpoint, first.proposalDigest));
  expect((await store.read(first.id))?.checkpoint.state).toBe('reviewed');
  expect((await store.read(second.id))?.checkpoint.state).toBe('prepared');
});

// #7038 portability and approval bind the values actually resumed.
it('#7038 rejects nonportable budgets and snapshots caller-owned values', async () => {
  const result = await runFlow(doc, { host: { sunk: [] }, registry });
  const prepared = await paused();
  for (const budget of [new Map([['spent', 2]]), Infinity, () => 2]) {
    expect(() => createCheckpoint({ doc, registry, result, sourceDigest: 'source', budget })).toThrow(/budget/);
    expect(() => parseCheckpoint({ ...prepared, budget })).toThrow(/budget/);
  }
  const budget = { requests: 2 };
  const checkpoint = createCheckpoint({ doc, registry, result, sourceDigest: 'source', budget });
  budget.requests = 9;
  const labels = result.outputs.get('ai')!.get('labels')!;
  if (labels.kind !== 'list') throw new Error('expected label list');
  (labels.items as string[])[0] = 'changed';
  expect(checkpoint.budget).toEqual({ requests: 2 });
  expect(checkpoint.outputs.ai.labels).toEqual({ kind: 'list', items: ['wall', 'unknown'] });
});

it('#7038 rejects proposal mutations during the in-memory approval lifecycle', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  const labels = reviewed.outputs.ai.labels;
  if (labels.kind !== 'list') throw new Error('expected label list');
  (labels.items as string[])[0] = 'changed';
  expect(() => claimCheckpoint(reviewed, claim('owner'))).toThrow(/proposal digest/);
});

it('#7038 rejects invalid leases before claiming and permits recovery of valid claims', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  for (const leaseMs of [Infinity, NaN, 0, -1]) {
    expect(() => claimCheckpoint(reviewed, { ...claim('owner'), leaseMs })).toThrow(/finite positive lease/);
  }
  expect(reviewed.state).toBe('reviewed');
  const applying = claimCheckpoint(reviewed, claim('owner'));
  expect(parseCheckpoint(JSON.parse(JSON.stringify(applying)))).toEqual(applying);
  expect(recoverCheckpoint(applying, applying.claim!.leaseUntil)?.state).toBe('partially-committed');
});

it('#7038 refuses duplicate portable group keys instead of dropping one branch', async () => {
  const checkpoint = await paused();
  expect(() => parseCheckpoint({ ...checkpoint, outputs: { ...checkpoint.outputs, rows: { t: { kind: 'group', branches: [['zone', [1]], ['zone', [2]]] } } } }))
    .toThrow(/malformed or non-portable/);
});

it('#7038 file-slot bindings are already included through Player input definitions', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  const changed: FlowDocument = { ...doc, inputs: [{ nodeId: 'rows', param: 'sources', label: 'Files', kind: 'files',
    fileSlots: [{ id: 'models', label: 'Models', accept: '.ifc', multiple: true, required: true }] }] };
  expect(() => claimCheckpoint(reviewed, { ...claim('owner'), graphDigest: graphDigest(changed, {}, registry) }))
    .toThrow(expect.objectContaining({ code: 'graph-changed' }));
  expect(graphDigest(changed, {}, registry)).not.toBe(graphDigest({ ...changed, inputs: [{ ...changed.inputs[0], nodeId: 'sink' }] }, {}, registry));
});


it('#7038 approval also binds upstream outputs so removing a completed node cannot repeat it', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  const outputs = Object.fromEntries(Object.entries(reviewed.outputs).filter(([node]) => node !== 'rows'));
  const missing = { ...reviewed, outputs };
  expect(() => parseCheckpoint(missing)).toThrow(/proposal digest/);
  expect(() => claimCheckpoint(missing, claim('owner'))).toThrow(/proposal digest/);
});

it('#7038 invalid lifecycle timestamps cannot approve, recover or finish a valid checkpoint', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  const applying = claimCheckpoint(reviewed, claim('owner'));
  for (const now of [NaN, Infinity, -Infinity]) {
    expect(() => approveCheckpoint(checkpoint, checkpoint.proposalDigest, now)).toThrow(/timestamp must be finite/);
    expect(() => rejectCheckpoint(checkpoint, now)).toThrow(/timestamp must be finite/);
    expect(() => finishCheckpoint(applying, 'owner', { ok: true }, now)).toThrow(/timestamp must be finite/);
    expect(() => recoverCheckpoint(applying, now)).toThrow(/timestamp must be finite/);
  }
  expect(recoverCheckpoint(applying, applying.claim!.at)).toBeNull();
});


it('#7038 rejected, partial and expired checkpoints cannot supply downstream write inputs', async () => {
  const prepared = await paused();
  const reviewed = approveCheckpoint(prepared, prepared.proposalDigest, 1_500);
  const applying = claimCheckpoint(reviewed, claim('owner'));
  const partial = finishCheckpoint(applying, 'owner', { ok: false }, 3_000);
  for (const checkpoint of [prepared, reviewed, rejectCheckpoint(prepared, 1_500), partial,
    finishCheckpoint(applying, 'owner', { ok: true }, 3_000), applying]) {
    const host: Host = { sunk: [] };
    expect(() => resumeOutputs(checkpoint, 3_001)).toThrow(/actively claimed/);
    // Inspection remains possible, but its raw proposal map must reach and fail
    // the scheduler boundary before a sink can write (#7038).
    await expect(runFlow(doc, { host, registry, resume: checkpointProposal(checkpoint) }))
      .rejects.toThrow(/resume requires/);
    expect(host.sunk).toEqual([]);
  }
  expect(() => resumeOutputs(applying, 62_000)).toThrow(/actively claimed/);
  // Review inspection does not authorize a resume.
  expect([...checkpointProposal(prepared).keys()]).toEqual(['ai']);
});


it('#7038 prototype-named completed nodes and ports survive checkpoints without repeating writes', async () => {
  for (const special of ['__proto__', 'constructor', 'toString']) {
    let writes = 0;
    const ownRegistry = new NodeRegistry<Host>().registerAll([
      { type: 't.write', title: 'Write', category: 't', inputs: [], outputs: [{ name: special, type: table }],
        params: [], capabilities: [], writes: 'model',
        run: () => { writes++; return Object.fromEntries([[special, { columns: [], rows: [] }]]); } },
      registry.get('t.classify')!, registry.get('t.sink')!,
    ]);
    const graph: FlowDocument = { ...doc,
      nodes: [{ id: special, type: 't.write' }, { id: 'ai', type: 't.classify' }, { id: 'sink', type: 't.sink' }],
      edges: [{ from: [special, special], to: ['ai', 't'] }, { from: ['ai', 'labels'], to: ['sink', 'v'] }],
    };
    const host: Host = { sunk: [] };
    const paused = await runFlow(graph, { host, registry: ownRegistry });
    expect(writes).toBe(1);
    const checkpoint = parseCheckpoint(JSON.parse(JSON.stringify(createCheckpoint({ doc: graph, registry: ownRegistry, result: paused, sourceDigest: 'source' }))));
    expect(Object.hasOwn(checkpoint.outputs, special)).toBe(true);
    expect(Object.hasOwn(checkpoint.outputs[special], special)).toBe(true);
    const owned = await ownedClaim(approveCheckpoint(checkpoint, checkpoint.proposalDigest), {
      owner: 'owner', graphDigest: graphDigest(graph, {}, ownRegistry), sourceDigest: 'source', leaseMs: 60_000,
    });
    const completed = await runFlow(graph, { host, registry: ownRegistry, resume: resumeOutputs(owned) });
    expect(completed.ok).toBe(true);
    expect(writes).toBe(1);
    expect(host.sunk).toEqual([['wall', 'unknown']]);
  }
});

it('#7038 checkpoint creation cannot omit or replace the actual paused Player inputs', async () => {
  const inputs = { factor: 7 };
  const result = await runFlow(doc, { host: { sunk: [] }, registry, inputs });
  expect(() => createCheckpoint({ doc, registry, result, sourceDigest: 'source' })).toThrow(/actual paused run/);
  expect(() => createCheckpoint({ doc, registry, result, sourceDigest: 'source', inputs: { factor: 1 } })).toThrow(/actual paused run/);
  const checkpoint = createCheckpoint({ doc, registry, result, sourceDigest: 'source', inputs });
  expect(checkpoint.graphDigest).toBe(graphDigest(doc, { factor: 7 }, registry));
  inputs.factor = 1;
  expect(() => createCheckpoint({ doc, registry, result, sourceDigest: 'source', inputs })).toThrow(/actual paused run/);
});

it('#7038 empty owners are refused before persisting a claim', async () => {
  const checkpoint = await paused();
  const reviewed = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  for (const owner of ['', '   ']) {
    expect(() => claimCheckpoint(reviewed, claim(owner))).toThrow(/owner must be nonempty/);
    expect(() => parseCheckpoint({ ...claimCheckpoint(reviewed, claim('owner')), claim: { owner, leaseUntil: 10, at: 1 } })).toThrow(/invalid claim/);
  }
  expect(reviewed.state).toBe('reviewed');
});

it('#7038 async resumed children cannot change another restored proposal or its nested values', async () => {
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const ownRegistry = new NodeRegistry<Host>().registerAll([
    registry.get('t.rows')!, registry.get('t.classify')!, registry.get('t.sink')!,
    { type: 't.await', title: 'Await', category: 't', inputs: [{ name: 'v', type: { kind: 'scalar', access: 'list' } }],
      outputs: [], params: [], capabilities: [], run: async () => { entered(); await blocked; return {}; } },
  ]);
  const graph: FlowDocument = { ...doc, nodes: [doc.nodes[0], { id: 'a', type: 't.classify' },
    { id: 'wait', type: 't.await' }, { id: 'z', type: 't.classify' }, { id: 'sink', type: 't.sink' }],
    edges: [{ from: ['rows', 't'], to: ['a', 't'] }, { from: ['a', 'labels'], to: ['wait', 'v'] },
      { from: ['rows', 't'], to: ['z', 't'] }, { from: ['z', 'labels'], to: ['sink', 'v'] }],
  };
  const host: Host = { sunk: [] };
  const result = await runFlow(graph, { host, registry: ownRegistry });
  const prepared = createCheckpoint({ doc: graph, registry: ownRegistry, result, sourceDigest: 'source' });
  const owned = await ownedClaim(approveCheckpoint(prepared, prepared.proposalDigest), {
    owner: 'owner', graphDigest: graphDigest(graph, {}, ownRegistry), sourceDigest: 'source', leaseMs: 60_000,
  });
  const resume = resumeOutputs(owned);
  const completed = runFlow(graph, { host, registry: ownRegistry, resume });
  await started;
  const proposal = resume.get('z')!.get('labels')!;
  if (proposal.kind !== 'list') throw new Error('expected list');
  (proposal.items as string[])[0] = 'unreviewed nested value';
  resume.set('z', new Map([['labels', { kind: 'list', items: ['unreviewed replacement'] }]]));
  release();
  expect((await completed).ok).toBe(true);
  expect(host.sunk).toEqual([['wall', 'unknown']]);
});

// #7038: completed outputs must belong to the graph actually executed.
it('#7038 refuses an edited graph supplied with an original paused result', async () => {
  const result = await runFlow(doc, { host: { sunk: [] }, registry });
  const changed = { ...doc, nodes: doc.nodes.map(n => n.id === 'rows' ? { ...n, params: { revision: 'edited' } } : n) };
  expect(() => createCheckpoint({ doc: changed, registry, result, sourceDigest: 'source' })).toThrow(/actual paused run/);
});

it('#7038 cannot renew an expired real lease with its historical claim timestamp', async () => {
  const checkpoint = await paused();
  const owned = await ownedClaim(approveCheckpoint(checkpoint, checkpoint.proposalDigest), claim('owner', Date.now() - 60_001));
  expect(() => resumeOutputs(owned, owned.claim!.at)).toThrow(/actively claimed/);
});


it('#7039 refuses removal or inflation of the approved root budget', async () => {
  const result = await runFlow(doc, { host: { sunk: [] }, registry });
  const checkpoint = createCheckpoint({ doc, registry, result, sourceDigest: 'source', budget: { maxRequests: 2, requests: 1 } });
  const approved = approveCheckpoint(checkpoint, checkpoint.proposalDigest);
  const { budget: _budget, ...withoutBudget } = approved;
  for (const edited of [withoutBudget, { ...approved, budget: { maxRequests: 100, requests: 0 } }]) {
    expect(() => parseCheckpoint(JSON.parse(JSON.stringify(edited)))).toThrow(/proposal digest/);
    expect(() => claimCheckpoint(edited, { ...claim('owner', Date.now()), sourceDigest: 'source' })).toThrow();
  }
  expect(parseCheckpoint(JSON.parse(JSON.stringify(approved))).budget).toEqual({ maxRequests: 2, requests: 1 });
});

it('recovers old locks only for dead writers, keeping live and recent locks (lifecycle audit)', async () => {
  const { mkdtemp, mkdir, writeFile, utimes, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const { FileCheckpointStore } = await import('./checkpoint-file.js');
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const root = await mkdtemp(join(tmpdir(), 'checkpoint-lock-'));
  try {
    const path = join(root, 'review.json'), lock = `${path}.lock`;
    const checkpoint = await paused();
    const store = new FileCheckpointStore(path);
    await mkdir(lock);
    const owner = join(lock, await checkpointOwner(dead));
    await writeFile(owner, '');
    expect(await store.write(checkpoint, null)).toBe(false);
    const old = new Date(Date.now() - 120_000);
    await utimes(owner, old, old);
    expect(await store.write(checkpoint, null)).toBe(true);
    await mkdir(lock);
    const live = join(lock, await checkpointOwner(process.pid));
    await writeFile(live, ''); await utimes(live, old, old);
    expect(await store.write(checkpoint, 1)).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('#9540 a delayed reaper cannot remove a replacement writer before its CAS', async () => {
  const { mkdtemp, mkdir, writeFile, utimes, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const root = await mkdtemp(join(tmpdir(), 'checkpoint-race-'));
  let resumeReaper!: () => void, resumeWriter!: () => void;
  const reaperGate = new Promise<void>(resolve => { resumeReaper = resolve; });
  const writerGate = new Promise<void>(resolve => { resumeWriter = resolve; });
  let reaperEntered!: () => void, writerEntered!: () => void;
  const reaperReady = new Promise<void>(resolve => { reaperEntered = resolve; });
  const writerReady = new Promise<void>(resolve => { writerEntered = resolve; });
  let firstWrite: Promise<boolean> | undefined, secondWrite: Promise<boolean> | undefined;
  try {
    const path = join(root, 'review.json'), lock = `${path}.lock`, owner = await checkpointOwner(dead);
    await mkdir(lock); await writeFile(join(lock, owner), '');
    const old = new Date(Date.now() - 120_000); await utimes(join(lock, owner), old, old);
    // Intercept the real filesystem boundary, not a newly added private method:
    // the witness remains loadable when the oracle restores pre-fix production.
    let intercepted = false;
    vi.doMock('node:fs/promises', async () => {
      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return { ...fs, unlink: async (target: Parameters<typeof fs.unlink>[0]) => {
        if (!intercepted && target === join(lock, owner)) {
          intercepted = true; reaperEntered(); await reaperGate;
        }
        return fs.unlink(target);
      }, rm: async (target: Parameters<typeof fs.rm>[0], options: Parameters<typeof fs.rm>[1]) => {
        // The recursive-release mutant must hit the same pause, so CAS cannot
        // hide its deletion of the replacement owner's critical section.
        if (!intercepted && target === lock) {
          intercepted = true; reaperEntered(); await reaperGate;
        }
        return fs.rm(target, options);
      } };
    });
    vi.resetModules();
    const { FileCheckpointStore } = await import('./checkpoint-file.js');
    const checkpoint = await paused(), first = new FileCheckpointStore(path), second = new FileCheckpointStore(path);
    const load = second.load.bind(second);
    second.load = async () => { writerEntered(); await writerGate; return load(); };
    firstWrite = first.write(checkpoint, null);
    // Pre-fix writers refuse the stale directory without ever reaching unlink.
    expect(await Promise.race([reaperReady.then(() => 'reaping'), firstWrite.then(() => 'completed')])).toBe('reaping');
    secondWrite = second.write(checkpoint, null); await writerReady;
    resumeReaper();
    expect(await firstWrite).toBe(false);
    // The replacement owns the real critical section but has not published a
    // checkpoint yet. CAS alone cannot hide deletion of its live lock here.
    expect(await new FileCheckpointStore(path).write(checkpoint, null)).toBe(false);
    resumeWriter(); expect(await secondWrite).toBe(true);
  } finally {
    resumeReaper(); resumeWriter();
    await Promise.allSettled([firstWrite, secondWrite].filter((p): p is Promise<boolean> => p !== undefined));
    vi.doUnmock('node:fs/promises'); vi.resetModules();
    await rm(root, { recursive: true, force: true });
  }
});

it('#9540 refuses a legacy lock file without changing it or the checkpoint', async () => {
  const { mkdtemp, writeFile, readFile, readdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { FileCheckpointStore } = await import('./checkpoint-file.js');
  const root = await mkdtemp(join(tmpdir(), 'checkpoint-legacy-'));
  try {
    const path = join(root, 'review.json'), checkpoint = await paused();
    const store = new FileCheckpointStore(path);
    expect(await store.write(checkpoint, null)).toBe(true);
    const before = await readFile(path, 'utf-8');
    await writeFile(`${path}.lock`, '');
    await expect(store.write(checkpoint, 1)).rejects.toThrow('has no PID');
    expect(await readFile(`${path}.lock`, 'utf-8')).toBe('');
    expect(await readFile(path, 'utf-8')).toBe(before);
    expect((await readdir(root)).sort()).toEqual(['review.json', 'review.json.lock']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function oldIdentityLock(overrides: Partial<TestLockIdentity> = {}) {
  const fs = await import('node:fs/promises');
  const { join } = await import('node:path'); const { tmpdir } = await import('node:os');
  const { FileCheckpointStore } = await import('./checkpoint-file.js');
  const root = await fs.mkdtemp(join(tmpdir(), 'checkpoint-identity-'));
  const path = join(root, 'review.json'), lock = `${path}.lock`, local = await testLockIdentity();
  const owner = testOwnerName({ ...local, ...overrides });
  await fs.mkdir(lock); await fs.writeFile(join(lock, owner), '');
  const old = new Date(Date.now() - 120_000); await fs.utimes(join(lock, owner), old, old);
  return { fs, root, path, lock, local, owner, checkpoint: await paused(), store: new FileCheckpointStore(path),
    cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}

for (const field of ['start', 'boot'] as const) {
  it(`#9540 identity retires a prior ${field} at a still-live reused PID`, async context => {
    const local = await testLockIdentity();
    if (!local[field]) context.skip('Requires Linux procfs process/boot identity');
    const different = field === 'start' ? (local.start === '0' ? '1' : '0') : (local.boot === '0000000000000000' ? '1111111111111111' : '0000000000000000');
    const f = await oldIdentityLock(field === 'start' ? { start: different } : { boot: different });
    try { expect(await f.store.write(f.checkpoint, null)).toBe(true); }
    finally { await f.cleanup(); }
  });
}

it('#9540 identity refuses foreign-host liveness even when that PID is dead locally', async () => {
  const { spawnSync } = await import('node:child_process');
  const local = await testLockIdentity();
  const f = await oldIdentityLock({ pid: spawnSync(process.execPath, ['-e', '']).pid, host: local.host === '0000000000000000' ? '1111111111111111' : '0000000000000000' });
  try {
    await expect(f.store.write(f.checkpoint, null)).rejects.toThrow(`Checkpoint lock ${f.lock} is from another host`);
    expect(await f.fs.readdir(f.lock)).toContain(f.owner);
  } finally { await f.cleanup(); }
});

it('#9540 EPERM at PID 1 preserves the old owner and reports its lock path', async context => {
  let code: string | undefined;
  try { process.kill(1, 0); }
  catch (error) { code = (error as NodeJS.ErrnoException).code; }
  if (code !== 'EPERM') {
    context.skip('Requires an unprivileged process denied signaling PID 1');
    return;
  }
  const f = await oldIdentityLock({ pid: 1 });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    expect(await f.store.write(f.checkpoint, null)).toBe(false);
    expect(await f.fs.readFile(`${f.lock}/${f.owner}`, 'utf8')).toBe('');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Cannot establish liveness'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(f.lock));
  } finally { warn.mockRestore(); await f.cleanup(); }
});

for (const missing of [{}, { start: null }, { boot: null }, { start: null, boot: null }]) {
  it(`#9540 identity preserves a live owner and diagnoses unknown capabilities ${JSON.stringify(missing)}`, async () => {
    const f = await oldIdentityLock(missing); const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(await f.store.write(f.checkpoint, null)).toBe(false);
      expect(await f.fs.readdir(f.lock)).toContain(f.owner);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`live PID ${process.pid}`));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(f.lock));
    } finally { warn.mockRestore(); await f.cleanup(); }
  });
}

it('#9540 identity diagnoses unrecognized or unsafe owner records without deleting them', async () => {
  const { join } = await import('node:path');
  for (const unsafe of [false, true]) {
    const f = await oldIdentityLock();
    try {
      const name = unsafe ? testOwnerName({ ...f.local, pid: Number.MAX_SAFE_INTEGER + 1 }) : 'unknown-owner';
      await f.fs.rename(join(f.lock, f.owner), join(f.lock, name));
      await expect(f.store.write(f.checkpoint, null)).rejects.toThrow('process identity');
      expect(await f.fs.readdir(f.lock)).toEqual([name]);
    } finally { await f.cleanup(); }
  }
});

it('#9540 orphan cleanup reaps only old retired local candidates, including an empty mkdir crash', async () => {
  const fs = await import('node:fs/promises'); const { join } = await import('node:path');
  const { tmpdir } = await import('node:os'); const { spawnSync } = await import('node:child_process');
  const { FileCheckpointStore } = await import('./checkpoint-file.js');
  const root = await fs.mkdtemp(join(tmpdir(), 'checkpoint-orphan-'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const path = join(root, 'review.json'), local = await testLockIdentity();
    const dead = { ...local, pid: spawnSync(process.execPath, ['-e', '']).pid };
    const old = new Date(Date.now() - 120_000), future = new Date(Date.now() + 86_400_000);
    const names = [
      `review.json.lock.${testOwnerName(dead)}`,
      `review.json.lock.${testOwnerName(dead)}`,
      `review.json.lock.${testOwnerName(local)}`,
      `review.json.lock.${testOwnerName({ ...dead, host: local.host === '0000000000000000' ? '1111111111111111' : '0000000000000000' })}`,
      `review.json.lock!${testOwnerName(dead)}`,
      `review.json.lock.${testOwnerName(dead)}`,
      `review.json.lock.${testOwnerName(dead)}`,
      'review.json.lock.unrecognized',
    ];
    for (let i = 0; i < names.length; i++) {
      const candidate = join(root, names[i]);
      if (i === 5) await fs.writeFile(candidate, 'not a candidate directory');
      else await fs.mkdir(candidate);
      if (i !== 1) await fs.utimes(candidate, i === 6 ? future : old, i === 6 ? future : old);
    }
    expect(await new FileCheckpointStore(path).write(await paused(), null)).toBe(true);
    const remaining = await fs.readdir(root);
    expect(remaining).not.toContain(names[0]);
    for (const name of names.slice(1)) expect(remaining).toContain(name);
  } finally { warn.mockRestore(); await fs.rm(root, { recursive: true, force: true }); }
});

// #13605 filesystem-authorization.safe-path-toctou: a checkpoint path an MCP host
// approved must not be redirected by links planted beside it.
describe.skipIf(process.platform === 'win32')('checkpoint files never follow planted links', () => {
  async function linkFixture() {
    const fs = await import('node:fs/promises');
    const { join } = await import('node:path'); const { tmpdir } = await import('node:os');
    const { FileCheckpointStore } = await import('./checkpoint-file.js');
    const root = await fs.mkdtemp(join(tmpdir(), 'checkpoint-links-'));
    const outside = await fs.mkdtemp(join(tmpdir(), 'checkpoint-outside-'));
    return { fs, join, FileCheckpointStore, root, outside, path: join(root, 'review.json'),
      cleanup: () => Promise.all([fs.rm(root, { recursive: true, force: true }), fs.rm(outside, { recursive: true, force: true })]) };
  }

  it('refuses to read a checkpoint through a leaf link', async () => {
    const f = await linkFixture();
    try {
      const checkpoint = await paused();
      const elsewhere = f.join(f.outside, 'other.json');
      expect(await new f.FileCheckpointStore(elsewhere).write(checkpoint, null)).toBe(true);
      await f.fs.symlink(elsewhere, f.path);
      const store = new f.FileCheckpointStore(f.path);
      await expect(store.read(checkpoint.id)).rejects.toMatchObject({ code: 'ELOOP' });
      await expect(store.load()).rejects.toMatchObject({ code: 'ELOOP' });
    } finally { await f.cleanup(); }
  });

  it('does not write through a link planted at the old fixed temporary name', async () => {
    const f = await linkFixture();
    try {
      const victim = f.join(f.outside, 'victim.txt');
      await f.fs.writeFile(victim, 'outside content');
      await f.fs.symlink(victim, `${f.path}.${process.pid}.tmp`);
      expect(await new f.FileCheckpointStore(f.path).write(await paused(), null)).toBe(true);
      expect(await f.fs.readFile(victim, 'utf8')).toBe('outside content');
      expect((await f.fs.lstat(f.path)).isSymbolicLink()).toBe(false);
    } finally { await f.cleanup(); }
  });

  it('does not touch the temp path after a committed rename (#13605)', async () => {
    // Once renamed, the temp name is free again; cleaning it up would act on an
    // entry this writer no longer owns.
    const tempUnlinks: string[] = [];
    vi.resetModules();
    vi.doMock('node:fs/promises', async (original) => {
      const actual = await original<typeof import('node:fs/promises')>();
      return { ...actual, unlink: async (path: Parameters<typeof actual.unlink>[0]) => {
        if (String(path).endsWith('.tmp')) tempUnlinks.push(String(path));
        return actual.unlink(path);
      } };
    });
    const f = await linkFixture();
    try {
      expect(await new f.FileCheckpointStore(f.path).write(await paused(), null)).toBe(true);
      expect(tempUnlinks).toEqual([]);
    } finally {
      vi.doUnmock('node:fs/promises');
      vi.resetModules();
      await f.cleanup();
    }
  });

  it('reports a committed write as written even if lock release fails (#13605)', async () => {
    vi.resetModules();
    vi.doMock('node:fs/promises', async (original) => {
      const actual = await original<typeof import('node:fs/promises')>();
      return { ...actual, rmdir: async (path: Parameters<typeof actual.rmdir>[0]) => {
        if (String(path).endsWith('.lock')) throw Object.assign(new Error('simulated EIO'), { code: 'EIO' });
        return actual.rmdir(path);
      } };
    });
    const f = await linkFixture();
    try {
      expect(await new f.FileCheckpointStore(f.path).write(await paused(), null)).toBe(true);
    } finally {
      vi.doUnmock('node:fs/promises');
      vi.resetModules();
      await f.cleanup();
    }
  });

  it('still reports a lock it could not release after commit (#13605)', async () => {
    // A held owner entry would refuse every later write, so this must not pass silently.
    vi.resetModules();
    vi.doMock('node:fs/promises', async (original) => {
      const actual = await original<typeof import('node:fs/promises')>();
      return { ...actual, unlink: async (path: Parameters<typeof actual.unlink>[0]) => {
        if (/\.lock[\\/][^\\/]+$/.test(String(path))) throw Object.assign(new Error('simulated EIO'), { code: 'EIO' });
        return actual.unlink(path);
      } };
    });
    const f = await linkFixture();
    try {
      await expect(new f.FileCheckpointStore(f.path).write(await paused(), null)).rejects.toMatchObject({ code: 'EIO' });
    } finally {
      vi.doUnmock('node:fs/promises');
      vi.resetModules();
      await f.cleanup();
    }
  });

  it('keeps the write error when temp cleanup also fails (#13605)', async () => {
    vi.resetModules();
    vi.doMock('node:fs/promises', async (original) => {
      const actual = await original<typeof import('node:fs/promises')>();
      const fail = (code: string) => Object.assign(new Error(`simulated ${code}`), { code });
      return {
        ...actual,
        rename: async (from: Parameters<typeof actual.rename>[0], to: Parameters<typeof actual.rename>[1]) => {
          if (String(from).endsWith('.tmp')) throw fail('ENOSPC');
          return actual.rename(from, to);
        },
        unlink: async (path: Parameters<typeof actual.unlink>[0]) => {
          if (String(path).endsWith('.tmp')) throw fail('EIO');
          return actual.unlink(path);
        },
      };
    });
    const f = await linkFixture();
    try {
      await expect(new f.FileCheckpointStore(f.path).write(await paused(), null)).rejects.toMatchObject({ code: 'ENOSPC' });
    } finally {
      vi.doUnmock('node:fs/promises');
      vi.resetModules();
      await f.cleanup();
    }
  });

  it('refuses a link planted at the exact temporary name (exclusive create)', async () => {
    // Pin the random suffix so the planted link sits at the name write() uses.
    vi.resetModules();
    vi.doMock('node:crypto', async (original) => ({ ...await original<typeof import('node:crypto')>(), randomUUID: () => 'pinned' }));
    const f = await linkFixture();
    try {
      const victim = f.join(f.outside, 'victim.txt');
      await f.fs.writeFile(victim, 'outside content');
      const planted = `${f.path}.${process.pid}.pinned.tmp`;
      await f.fs.symlink(victim, planted);
      await expect(new f.FileCheckpointStore(f.path).write(await paused(), null)).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await f.fs.readFile(victim, 'utf8')).toBe('outside content');
      expect((await f.fs.lstat(planted)).isSymbolicLink()).toBe(true);
    } finally {
      vi.doUnmock('node:crypto');
      vi.resetModules();
      await f.cleanup();
    }
  });

  it('refuses to reclaim a lock that is a link to another directory', async () => {
    const f = await linkFixture();
    const { spawnSync } = await import('node:child_process');
    try {
      const owner = f.join(f.outside, await checkpointOwner(spawnSync(process.execPath, ['-e', '']).pid));
      await f.fs.writeFile(owner, '');
      const old = new Date(Date.now() - 120_000); await f.fs.utimes(owner, old, old);
      await f.fs.symlink(f.outside, `${f.path}.lock`);
      await expect(new f.FileCheckpointStore(f.path).write(await paused(), null)).rejects.toThrow();
      expect(await f.fs.readdir(f.outside)).toContain(owner.slice(f.outside.length + 1));
    } finally { await f.cleanup(); }
  });
});

async function checkpointOwner(pid: number): Promise<string> {
  return testOwnerName(await testLockIdentity(pid));
}

// Independent on-disk fixtures: do not import the production identity module,
// which the whole-production revert oracle intentionally removes (#9540).
interface TestLockIdentity { pid: number; host: string; boot: string | null; start: string | null }
async function testLockIdentity(pid = process.pid): Promise<TestLockIdentity> {
  const { createHash } = await import('node:crypto');
  const { readFile } = await import('node:fs/promises');
  const { hostname } = await import('node:os');
  const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
  const proc = async (path: string) => readFile(path, 'utf8').catch((error: unknown) => {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  });
  const boot = await proc('/proc/sys/kernel/random/boot_id'), stat = await proc(`/proc/${pid}/stat`);
  return { pid, host: fingerprint(hostname()), boot: boot ? fingerprint(boot.trim()) : null,
    start: stat ? stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19] : null };
}
function testOwnerName({ pid, host, boot, start }: TestLockIdentity): string {
  // Unique fixture token with the protocol's UUID field layout.
  return `${pid}-v2-${host}-${boot ?? 'u'}-${start ?? 'u'}-${crypto.randomUUID()}`;
}

it('recovers an expired unstarted claim while keeping started claims conservative (#10591)', async () => {
  const pending = await paused();
  const approved = approveCheckpoint(pending, pending.proposalDigest);
  const store = new MemoryCheckpointStore();
  await store.write(approved, null);
  const now = Date.now();
  const reserve = () => updateCheckpoint(store, approved.id, current => claimCheckpoint(current, { ...claim('tab-a', now), deferStart: true }));
  const reserved = await reserve();

  const expireAt = reserved.claim!.leaseUntil;
  expect(recoverCheckpoint(reserved, expireAt - 1)).toBeNull();
  const recovered = recoverCheckpoint(reserved, expireAt);
  expect(recovered).toMatchObject({ state: 'reviewed', review: approved.review });
  expect(recovered?.claim).toBeUndefined();

  expect(() => resumeOutputs(reserved)).toThrow(/started/);
  expect(() => finishCheckpoint(reserved, 'tab-a', { ok: false })).toThrow(/unstarted/);
  expect(() => startCheckpoint(reserved, structuredClone(reserved))).toThrow(/original/);
  const released = await updateCheckpoint(store, approved.id, current => releaseCheckpoint(current, reserved));
  expect(released).toMatchObject({ state: 'reviewed', review: approved.review });
  const replacement = await reserve();
  await expect(updateCheckpoint(store, approved.id, current => releaseCheckpoint(current, reserved))).rejects.toMatchObject({ code: 'not-owner' });

  const applying = await updateCheckpoint(store, approved.id, current => startCheckpoint(current, replacement));
  expect(recoverCheckpoint(applying, applying.claim!.leaseUntil)?.state).toBe('partially-committed');
  const host: Host = { sunk: [] };
  expect((await runFlow(doc, { host, registry, resume: resumeOutputs(applying) })).ok).toBe(true);
  expect(host.sunk).toEqual([['wall', 'unknown']]);
});
