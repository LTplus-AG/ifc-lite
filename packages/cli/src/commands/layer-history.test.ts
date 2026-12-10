/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `layer bake|revert|log|diff` and `ref` command suites (split from layer.test.ts). */

import { initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { IFCLITE_ATTR, PROVENANCE_KEY, computeLayerId, computeStackHash, getProvenance } from '@ifc-lite/ifcx';
import { extractStackState } from '@ifc-lite/merge';
import { getRef, loadLayer, loadRefLayers, setRef, storeLayer } from './layer-store.js';
import { publishLayer } from './layer-publish.js';
import { diffLayerStacks } from './layer-diff.js';
import { mergeIntoRef } from './layer-merge.js';
import { bakeRef, layerBakeCommand, layerLogCommand, logRef, rebaseLayerOnto, revertInRef } from './layer-history.js';
import { createRef, listRefs, protectRef } from './ref.js';
import { CLASS, FIRE, makeDelta, setupMain, tmpStore } from './layer-test-helpers.js';

// #8042: these tests call synchronous hashing/merge APIs directly.
beforeAll(async () => { await initDiff(); });

describe('bake', () => {
  it('refuses -o and --out together, and a flag as the -o path, before reading the store (#12143)', async () => {
    await expect(layerBakeCommand(['main', '-o', 'a.ifcx', '--out', 'b.ifcx'])).rejects.toThrow(/-o or --out, not both/);
    await expect(layerBakeCommand(['main', '-o', '--json'])).rejects.toThrow(/Usage: ifc-lite layer bake/);
  });

  it('writes tombstone-free output', () => {
    const store = tmpStore();
    setupMain(store);
    const tombstone = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [IFCLITE_ATTR.DELETED]: true } }]),
      baseRef: 'main',
      intent: 'Delete wall-1',
      principal: 'bob',
    });
    mergeIntoRef(store, { candidateId: tombstone.layerId, into: 'main' });

    const baked = bakeRef(store, 'main');
    const paths = baked.data.map((n) => n.path);
    expect(paths).not.toContain('wall-1');
    for (const node of baked.data) {
      for (const key of Object.keys(node.attributes ?? {})) {
        expect(key.startsWith('ifclite::')).toBe(false);
      }
    }
  });
});

describe('revert', () => {
  it('restores the base state and appends to the ref', () => {
    const store = tmpStore();
    const baseId = setupMain(store);
    const edit = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI120' } }]),
      baseRef: 'main',
      intent: 'Bump fire rating',
      principal: 'bob',
    });
    mergeIntoRef(store, { candidateId: edit.layerId, into: 'main' });

    const result = revertInRef(store, edit.layerId, 'main', { principal: 'carol' });
    if (result.status !== 'reverted') throw new Error('expected clean revert');
    expect(getRef(store, 'main')?.layers).toEqual([baseId, edit.layerId, result.revertLayerId]);

    const reverted = extractStackState(loadRefLayers(store, 'main'));
    const baseline = extractStackState([loadLayer(store, baseId)]);
    expect(reverted.get('wall-1')?.components.get('pset:Pset_FireSafety')).toEqual(
      baseline.get('wall-1')?.components.get('pset:Pset_FireSafety')
    );
    expect(() => revertInRef(store, 'blake3:0000', 'main')).toThrow();
  });

  it('conflicts instead of clobbering later edits to the same component', () => {
    // A→B (revert target), then a later B→C edit: reverting A→B must not
    // silently produce A.
    const store = tmpStore();
    setupMain(store);
    const toB = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'B' } }]),
      baseRef: 'main',
      intent: 'A to B',
      principal: 'bob',
    });
    mergeIntoRef(store, { candidateId: toB.layerId, into: 'main' });
    const toC = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'C' } }]),
      baseRef: 'main',
      intent: 'B to C',
      principal: 'dave',
    });
    mergeIntoRef(store, { candidateId: toC.layerId, into: 'main' });

    const outcome = revertInRef(store, toB.layerId, 'main');
    if (outcome.status !== 'conflicts') throw new Error('expected conflicts');
    expect(outcome.conflicts.map((c) => c.componentKey)).toEqual(['pset:Pset_FireSafety']);

    // ours keeps the later edit (C); the disjoint parts still revert.
    const kept = revertInRef(store, toB.layerId, 'main', { resolve: 'ours' });
    if (kept.status !== 'reverted') throw new Error('expected revert with resolution');
    const state = extractStackState(loadRefLayers(store, 'main'));
    expect(state.get('wall-1')?.components.get('pset:Pset_FireSafety')).toEqual({ [FIRE]: 'C' });
  });
});

describe('log', () => {
  it('lists intents newest first, with author and created', () => {
    const store = tmpStore();
    setupMain(store);
    const edit = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI120' } }]),
      baseRef: 'main',
      intent: 'Bump fire rating',
      principal: 'bob',
      kind: 'agent',
    });
    mergeIntoRef(store, { candidateId: edit.layerId, into: 'main' });

    const entries = logRef(store, 'main');
    expect(entries.map((e) => e.intent)).toEqual(['Bump fire rating', 'Import base model']);
    expect(entries[0]).toMatchObject({ authorKind: 'agent', principal: 'bob', hasManifest: true });
    expect(entries[0].created).toBeTruthy();
  });
  it('prints layers from another tool whatever their manifest lacks, never crashing (#12203)', async () => {
    const store = tmpStore();
    setupMain(store);
    const bare = makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }]);
    const created = '2026-01-01T00:00:00.000Z';
    const manifests: unknown[] = [
      { v: 1, intent: 'No author', created, base: null },
      { v: 1, intent: 'Blank principal', created, base: null, author: { kind: 'human', principal: '  ' } },
      { v: 1, intent: 'Numeric principal', created, base: null, author: { kind: 'agent', principal: 42 } },
      { v: 1, base: null, author: { kind: 'human', principal: 'bob' } }, // no intent, no created
      null,
    ];
    const stored = manifests.map((manifest, i) => {
      const file = { ...bare, header: { ...bare.header, dataVersion: `1.0.${i}`, [PROVENANCE_KEY]: manifest } };
      return storeLayer(store, { ...file, header: { ...file.header, id: computeLayerId(file) } });
    });
    const main = getRef(store, 'main')!;
    setRef(store, 'main', { ...main, layers: [...main.layers, ...stored] });

    expect(logRef(store, 'main').slice(0, 5).reverse()).toMatchObject([
      { hasManifest: true, authorKind: undefined, principal: undefined, intent: 'No author' },
      { hasManifest: true, authorKind: 'human', principal: undefined },
      { hasManifest: true, authorKind: 'agent', principal: undefined },
      { hasManifest: true, principal: 'bob', intent: undefined, created: undefined },
      { hasManifest: false },
    ]);
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    try {
      await layerLogCommand(['main', '--store', store.dir]);
    } finally {
      spy.mockRestore();
    }
    expect(out.slice(0, 5).reverse().map((line) => line.slice(line.indexOf('  ') + 2))).toEqual([
      `unknown  ${created}  No author\n`,
      `human:unknown  ${created}  Blank principal\n`,
      `agent:unknown  ${created}  Numeric principal\n`,
      'human:bob  -  -\n',
      '(no manifest)\n',
    ]);
  });
});

describe('diff', () => {
  it('reports added, deleted and modified entities with component keys', () => {
    const store = tmpStore();
    setupMain(store);
    const base = loadRefLayers(store, 'main');
    const next = makeDelta([
      { path: 'wall-1', attributes: { [FIRE]: 'REI120' } },
      { path: 'wall-2', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' } } },
      { path: 'storey-eg', attributes: { [IFCLITE_ATTR.DELETED]: true } },
    ]);
    const result = diffLayerStacks(base, [...base, next]);
    expect(result.added).toEqual(['wall-2']);
    // Tombstoning the storey shadows its subtree: wall-1 is deleted with
    // it, so its concurrent pset edit is no longer a "modified" entry.
    expect(result.deleted).toEqual(['storey-eg', 'wall-1']);
    expect(result.modified).toEqual([]);
  });
});

describe('rebase', () => {
  it('preserves the stored author record when rebasing a layer (PR #12404)', () => {
    const store = tmpStore();
    setupMain(store);
    const published = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }]),
      baseRef: 'main', intent: 'Bump fire rating', principal: 'bob',
    });
    const original = loadLayer(store, published.layerId);
    const manifest = getProvenance(original);
    if (!manifest) throw new Error('no manifest');
    const author = { ...manifest.author, 'vendor:role': 'reviewer' };
    const candidate = {
      ...original,
      header: { ...original.header, id: '', [PROVENANCE_KEY]: { ...manifest, author } },
    };
    const id = storeLayer(store, { ...candidate, header: { ...candidate.header, id: computeLayerId(candidate) } });

    const outcome = rebaseLayerOnto(store, id, 'main');
    if (outcome.status !== 'rebased') throw new Error(`expected rebased, got ${outcome.status}`);
    expect(getProvenance(loadLayer(store, outcome.layerId))?.author).toEqual(author);
  });

  it('re-verifies a carried scope claim against the rebased delta and flags a violation', () => {
    const store = tmpStore();
    setupMain(store);
    // Candidate touches FireRating (covered by its claim) AND sneaks in an
    // acoustics edit (not covered) — same shape as the publish-path
    // 'flags ops outside the declared claims' test, but authored so the
    // candidate's base goes stale before it is rebased.
    const candidate = publishLayer(store, {
      delta: makeDelta([
        {
          path: 'wall-1',
          attributes: {
            [FIRE]: 'REI90',
            'bsi::ifc::v5a::Pset_Acoustics::SoundRating': 42,
          },
        },
      ]),
      baseRef: 'main',
      intent: 'Edit fire rating (and sneak in acoustics)',
      scope: ['model.mutate:Pset_FireSafety*@IfcWall'],
      principal: 'agent-1',
      kind: 'agent',
    });
    expect(candidate.scopeVerified).toBe(false);

    // Advance the ref past the candidate's base so a real rebase is needed.
    const advance = publishLayer(store, {
      delta: makeDelta([
        { path: 'storey-eg', children: { Wall: 'wall-1', Wall2: 'wall-2' } },
        { path: 'wall-2', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' } } },
      ]),
      baseRef: 'main',
      intent: 'Add wall-2',
      principal: 'carol',
    });
    mergeIntoRef(store, { candidateId: advance.layerId, into: 'main' });

    const outcome = rebaseLayerOnto(store, candidate.layerId, 'main');
    expect(outcome.status).toBe('rebased');
    if (outcome.status !== 'rebased') throw new Error('expected rebased');
    expect(outcome.scopeVerified).toBe(false);
    expect(outcome.violations).toEqual([
      { path: 'wall-1', capability: 'model.mutate:Pset_Acoustics', ifcType: 'IfcWall' },
    ]);
  });

  it('verifies cleanly when the carried claim still covers the rebased delta', () => {
    const store = tmpStore();
    setupMain(store);
    const candidate = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }]),
      baseRef: 'main',
      intent: 'Bump fire rating',
      scope: ['model.mutate:Pset_FireSafety*@IfcWall'],
      principal: 'agent-1',
      kind: 'agent',
    });
    expect(candidate.scopeVerified).toBe(true);

    // Advance the ref past the candidate's base so a real rebase is needed.
    const advance = publishLayer(store, {
      delta: makeDelta([
        { path: 'storey-eg', children: { Wall: 'wall-1', Wall2: 'wall-2' } },
        { path: 'wall-2', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' } } },
      ]),
      baseRef: 'main',
      intent: 'Add wall-2',
      principal: 'carol',
    });
    mergeIntoRef(store, { candidateId: advance.layerId, into: 'main' });

    const outcome = rebaseLayerOnto(store, candidate.layerId, 'main');
    expect(outcome.status).toBe('rebased');
    if (outcome.status !== 'rebased') throw new Error('expected rebased');
    expect(outcome.scopeVerified).toBe(true);
    expect(outcome.violations).toEqual([]);
  });
});

describe('refs', () => {
  it('creates, moves, protects and lists refs', () => {
    const store = tmpStore();
    const baseId = setupMain(store);
    createRef(store, 'option-b', 'main');
    expect(getRef(store, 'option-b')?.layers).toEqual([baseId]);
    expect(() => createRef(store, 'main')).toThrow(/already exists/);

    protectRef(store, 'main', { requireHumanApproval: true });
    const refs = listRefs(store);
    expect(refs.map((r) => r.name)).toEqual(['main', 'option-b']);
    expect(refs[0].policy?.requireHumanApproval).toBe(true);
    expect(refs[0].stackHash).toBe(computeStackHash([baseId]));

    // requireHumanApproval blocks agent-authored fast-forwards without approval.
    const agentEdit = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI120' } }]),
      baseRef: 'main',
      intent: 'Agent edit',
      principal: 'agent-1',
      kind: 'agent',
    });
    const blocked = mergeIntoRef(store, { candidateId: agentEdit.layerId, into: 'main' });
    expect(blocked.status).toBe('policy-failure');
    const approved = mergeIntoRef(store, {
      candidateId: agentEdit.layerId,
      into: 'main',
      approvedBy: 'alice',
    });
    expect(approved.status).toBe('fast-forward');
  });
});

describe('rebase of a layer with a blank stored principal', () => {
  it('authors the rebased layer as the rebasing principal instead of failing', () => {
    const store = tmpStore();
    setupMain(store);
    const published = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }]),
      baseRef: 'main', intent: 'Bump fire rating', principal: 'bob',
    });
    // A layer stored with a blank principal (legacy or hand-built).
    const original = loadLayer(store, published.layerId);
    const manifest = getProvenance(original);
    if (!manifest) throw new Error('no manifest');
    const blank = { ...original, header: { ...original.header, id: '', [PROVENANCE_KEY]: { ...manifest, author: { ...manifest.author, principal: '   ' } } } };
    const legacyId = storeLayer(store, { ...blank, header: { ...blank.header, id: computeLayerId(blank) } });

    const outcome = rebaseLayerOnto(store, legacyId, 'main', { principal: 'carol' });
    if (outcome.status !== 'rebased') throw new Error(`expected rebased, got ${outcome.status}`);
    expect(getProvenance(loadLayer(store, outcome.layerId))?.author.principal).toBe('carol');
  });
  it('skips a blank USER when choosing the default principal (PR #12203 review)', () => {
    const store = tmpStore();
    setupMain(store);
    const published = publishLayer(store, {
      delta: makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }]),
      baseRef: 'main', intent: 'Bump fire rating', principal: 'bob',
    });
    const original = loadLayer(store, published.layerId);
    const manifest = getProvenance(original);
    if (!manifest) throw new Error('no manifest');
    // A legacy manifest with no author object at all must not crash the rebase either.
    const authorless: Record<string, unknown> = { ...manifest };
    delete authorless.author;
    const legacy = { ...original, header: { ...original.header, id: '', [PROVENANCE_KEY]: { ...manifest, author: { ...manifest.author, principal: '   ' } } } };
    const legacyId = storeLayer(store, { ...legacy, header: { ...legacy.header, id: computeLayerId(legacy) } });
    const bare = { ...original, header: { ...original.header, id: '', [PROVENANCE_KEY]: authorless } };
    const bareId = storeLayer(store, { ...bare, header: { ...bare.header, id: computeLayerId(bare) } });

    const env = { USER: process.env.USER, USERNAME: process.env.USERNAME };
    process.env.USERNAME = 'carol';
    try {
      for (const [id, user] of [[legacyId, ' '], [bareId, '   ']]) {
        process.env.USER = user;
        const outcome = rebaseLayerOnto(store, id, 'main');
        if (outcome.status !== 'rebased') throw new Error(`expected rebased, got ${outcome.status}`);
        expect(getProvenance(loadLayer(store, outcome.layerId))?.author.principal).toBe('carol');
      }
    } finally {
      for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});
