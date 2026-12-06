/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two branches of the shared ref-merge flow that no test in `merge`, `cli`
 * or `collab-server` reached:
 *
 * 1. `checkRefPolicy` failing CLOSED on a candidate with NO provenance
 *    manifest. On the registry paths this is masked by defense in depth
 *    (the manual endpoint rejects manifest-less candidates on
 *    `requireHumanApproval` refs before calling `mergeIntoRef`, and
 *    `runAutoMerges` skips those refs), so it is reachable unmasked only
 *    through local merges in the CLI and viewer.
 *
 * 2. `resolveAncestor`'s `base.kind === 'layer'` branch, which must include
 *    the named base layer ITSELF in the ancestor stack. `packages/mcp`
 *    emits a layer base when a draft is seeded from a specific published
 *    layer, so such candidates do reach the merge flow.
 */

import { initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it } from 'vitest';
import { PROVENANCE_KEY, computeLayerId, computeStackHash, createProvenanceManifest, getProvenance, setProvenance } from '@ifc-lite/ifcx';
import type { IfcxFile, IfcxNode, ProvenanceBase } from '@ifc-lite/ifcx';
import { extractStackState } from './component-state.js';
import { checkRefPolicy, mergeIntoRef, resolveAncestor } from './ref-flow.js';
import type { LayerRefStore, RefEntry } from './ref-flow.js';

// #8042: these tests call synchronous hashing/merge APIs directly.
beforeAll(async () => { await initDiff(); });

const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
const SOUND = 'bsi::ifc::v5a::Pset_Acoustic::Rw';

class MemoryStore implements LayerRefStore {
  private layers = new Map<string, IfcxFile>();
  private refs = new Map<string, RefEntry>();
  storeLayer(file: IfcxFile): string {
    this.layers.set(file.header.id, structuredClone(file));
    return file.header.id;
  }
  loadLayer(id: string): IfcxFile {
    const f = this.layers.get(id);
    if (!f) throw new Error(`no layer ${id}`);
    return structuredClone(f);
  }
  getRef(name: string): RefEntry | undefined {
    const e = this.refs.get(name);
    return e ? structuredClone(e) : undefined;
  }
  setRef(name: string, entry: RefEntry): void {
    this.refs.set(name, structuredClone(entry));
  }
}

function bare(data: IfcxNode[]): IfcxFile {
  return {
    header: {
      id: '',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1.0.0',
      author: 't',
      timestamp: '2026-08-04T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data,
  };
}

function withId(file: IfcxFile): IfcxFile {
  return { ...file, header: { ...file.header, id: computeLayerId(file) } };
}

/** A publishable layer carrying a provenance manifest with an explicit base. */
function publishable(data: IfcxNode[], intent: string, base: ProvenanceBase | null): IfcxFile {
  const manifest = createProvenanceManifest({
    author: { kind: 'human', principal: 'alice' },
    intent,
    base,
    created: '2026-08-04T00:00:00Z',
  });
  return withId(setProvenance(bare(data), manifest));
}

/** A layer with NO provenance manifest at all (`getProvenance` → undefined). */
function manifestLess(data: IfcxNode[]): IfcxFile {
  return withId(bare(data));
}

/** A publishable layer carrying a provenance manifest with an agent author. */
function agentAuthored(data: IfcxNode[], intent: string, base: ProvenanceBase | null): IfcxFile {
  const manifest = createProvenanceManifest({
    author: { kind: 'agent', principal: 'bot' },
    intent,
    base,
    created: '2026-08-04T00:00:00Z',
  });
  return withId(setProvenance(bare(data), manifest));
}

describe('checkRefPolicy requires approval for agent or unattributed candidates', () => {
  /**
   * A candidate with no manifest could be an agent layer with the manifest
   * stripped, so `requireHumanApproval` must still bite. Treating "no
   * manifest" as "not agent-authored" would let any unapproved layer walk
   * straight onto a protected ref.
   */
  function protectedRef() {
    const store = new MemoryStore();
    const base = publishable(
      [{ path: 'wall-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI30' } }],
      'Base',
      null,
    );
    store.storeLayer(base);
    store.setRef('protected', {
      layers: [base.header.id],
      policy: { requireHumanApproval: true },
    });
    // Touches a path the ref does not, so the three-way plan is
    // conflict-free and the flow reaches the policy gate.
    const candidate = manifestLess([
      { path: 'wall-2', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI90' } },
    ]);
    store.storeLayer(candidate);
    return { store, base, candidate };
  }

  it('refuses a manifest-less candidate on a requireHumanApproval ref', () => {
    const { store, base, candidate } = protectedRef();
    const outcome = mergeIntoRef(store, { candidateId: candidate.header.id, into: 'protected' });
    expect(outcome.status).toBe('policy-failure');
    if (outcome.status !== 'policy-failure') return;
    expect(outcome.reason).toMatch(/human approval/i);
    // The ref must be untouched by the refused merge.
    expect(store.getRef('protected')?.layers).toEqual([base.header.id]);
  });

  it('refuses, rather than crashes on, a candidate whose stored manifest has no author (#12390)', () => {
    const { store, base } = protectedRef();
    // Older history or another tool: a manifest with no author at all.
    const file = bare([{ path: 'wall-2', attributes: { [FIRE]: 'REI90' } }]);
    const foreign = withId({ ...file, header: { ...file.header, [PROVENANCE_KEY]: { v: 1, intent: 'x', base: null } } as IfcxFile['header'] });
    store.storeLayer(foreign);
    const outcome = mergeIntoRef(store, { candidateId: foreign.header.id, into: 'protected' });
    expect(outcome).toMatchObject({ status: 'policy-failure', reason: expect.stringMatching(/human approval/i) });
    expect(store.getRef('protected')?.layers).toEqual([base.header.id]);
  });

  it.each([
    { kind: 'human', principal: ' \t', fastForward: true },
    { kind: 'hybrid', principal: '', fastForward: false },
    { kind: 'human', principal: undefined, fastForward: false },
  ])('requires approval for $kind authors with principal $principal (fast-forward: $fastForward) (#12404)', ({ kind, principal, fastForward }) => {
    const { store, base } = protectedRef();
    const file = bare([{ path: 'wall-2', attributes: { [FIRE]: 'REI90' } }]);
    const manifest = {
      author: { kind, principal },
      base: fastForward ? { kind: 'stack', id: computeStackHash([base.header.id]) } : null,
    };
    const candidate = withId({ ...file, header: { ...file.header, [PROVENANCE_KEY]: manifest } as IfcxFile['header'] });
    store.storeLayer(candidate);
    const init = { candidateId: candidate.header.id, into: 'protected' };

    for (const approvedBy of [undefined, '', '  ']) {
      expect(mergeIntoRef(store, { ...init, approvedBy })).toMatchObject({
        status: 'policy-failure',
        reason: expect.stringMatching(/human approval/i),
      });
      expect(store.getRef('protected')?.layers).toEqual([base.header.id]);
    }
    expect(mergeIntoRef(store, {
      ...init,
      approvedBy: 'bob',
      principal: 'bob',
      created: '2026-08-04T01:00:00Z',
    }).status).toBe(fastForward ? 'fast-forward' : 'merged');
  });

  it('refuses a candidate whose stored base is unreadable as unrelated, not as baseless (#12390)', () => {
    const { store, base } = protectedRef();
    const file = bare([{ path: 'wall-2', attributes: { [FIRE]: 'REI90' } }]);
    const manifest = { v: 1, intent: 'x', base: 'blake3:00', author: { kind: 'human', principal: 'alice' } };
    const foreign = withId({ ...file, header: { ...file.header, [PROVENANCE_KEY]: manifest } as IfcxFile['header'] });
    store.storeLayer(foreign);
    store.setRef('open', { layers: [base.header.id] });
    expect(mergeIntoRef(store, { candidateId: foreign.header.id, into: 'open' }).status).toBe('unrelated-base');
  });

  it('admits the same manifest-less candidate once a human approves it', () => {
    const { store, candidate } = protectedRef();
    const outcome = mergeIntoRef(store, {
      candidateId: candidate.header.id,
      into: 'protected',
      approvedBy: 'bob',
      principal: 'bob',
      created: '2026-08-04T01:00:00Z',
    });
    expect(outcome.status).toBe('merged');
  });

  it('still admits a manifest-less candidate on a ref with no approval requirement', () => {
    const { store, base, candidate } = protectedRef();
    store.setRef('open', { layers: [base.header.id] });
    const outcome = mergeIntoRef(store, {
      candidateId: candidate.header.id,
      into: 'open',
      principal: 'bob',
      created: '2026-08-04T01:00:00Z',
    });
    expect(outcome.status).toBe('merged');
  });

  /**
   * `checkRefPolicy`'s gate is `manifest === undefined || manifest.author.kind
   * === 'agent'`. Every test above the manifest-less side only; this fixture
   * is the agent-with-manifest side, which had NO coverage anywhere in the
   * repo — a mutation swapping the literal to `'human'` (still fail-closed on
   * the manifest-less branch, so every other test here keeps passing) made
   * `pnpm test` fully green. That is exactly the shape the approval gate
   * exists to stop: an agent-authored, manifest-carrying candidate walking
   * onto a `requireHumanApproval` ref unattended.
   */
  it('refuses an agent-authored candidate WITH a manifest on a requireHumanApproval ref', () => {
    const store = new MemoryStore();
    const base = publishable(
      [{ path: 'wall-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI30' } }],
      'Base',
      null,
    );
    store.storeLayer(base);
    store.setRef('protected', {
      layers: [base.header.id],
      policy: { requireHumanApproval: true },
    });
    const candidate = agentAuthored(
      [{ path: 'wall-2', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI90' } }],
      'Agent draft',
      null,
    );
    store.storeLayer(candidate);

    const refused = mergeIntoRef(store, { candidateId: candidate.header.id, into: 'protected' });
    expect(refused.status).toBe('policy-failure');
    if (refused.status !== 'policy-failure') return;
    expect(refused.reason).toMatch(/human approval/i);
    expect(store.getRef('protected')?.layers).toEqual([base.header.id]);

    // Control: the same candidate merges once a human approves it — proves
    // the gate is reachable and not permanently closed.
    const approved = mergeIntoRef(store, {
      candidateId: candidate.header.id,
      into: 'protected',
      approvedBy: 'bob',
      principal: 'bob',
      created: '2026-08-04T01:00:00Z',
    });
    expect(approved.status).toBe('merged');
  });
});

describe('resolveAncestor: layer base includes the named layer itself', () => {
  /**
   * Ref stack is [L0, L1, L2]; the candidate declares `{ kind: 'layer', id: L1 }`.
   *
   * The correct ancestor is [L0, L1]. An ancestor one layer short ([L0])
   * still reports `matched: true`, so the unrelated-base refusal cannot
   * catch it — only the merge OUTCOME can. The fixture is built so the two
   * ancestors disagree: the candidate restates L1's FireRating verbatim.
   *
   *   - correct ancestor [L0, L1]: FIRE is REI60 in both ancestor and
   *     theirs → theirs did not change it → ours (REI90) wins cleanly.
   *   - short ancestor [L0]: FIRE is REI30 in the ancestor while theirs
   *     ([L0, candidate]) says REI60 and ours says REI90 → both sides
   *     changed it divergently → CONFLICT.
   */
  function layerBasedSetup() {
    const store = new MemoryStore();
    const l0 = publishable(
      [
        {
          path: 'wall-1',
          attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI30', [SOUND]: 40 },
        },
      ],
      'L0',
      null,
    );
    store.storeLayer(l0);
    const l1 = publishable([{ path: 'wall-1', attributes: { [FIRE]: 'REI60' } }], 'L1', {
      kind: 'stack',
      id: computeStackHash([l0.header.id]),
    });
    store.storeLayer(l1);
    const l2 = publishable([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }], 'L2', {
      kind: 'stack',
      id: computeStackHash([l0.header.id, l1.header.id]),
    });
    store.storeLayer(l2);
    store.setRef('main', { layers: [l0.header.id, l1.header.id, l2.header.id] });

    // Draft seeded from L1 (the shape `packages/mcp` emits): it rewrites
    // the fire pset unchanged and bumps the acoustic rating.
    const candidate = publishable(
      [{ path: 'wall-1', attributes: { [FIRE]: 'REI60', [SOUND]: 50 } }],
      'Draft off L1',
      { kind: 'layer', id: l1.header.id },
    );
    store.storeLayer(candidate);
    return { store, l0, l1, l2, candidate };
  }

  it('resolves a layer base to the prefix ENDING AT that layer', () => {
    const { store, l0, l1, l2 } = layerBasedSetup();
    const resolved = resolveAncestor(store, [l0.header.id, l1.header.id, l2.header.id], {
      kind: 'layer',
      id: l1.header.id,
    });
    expect(resolved.matched).toBe(true);
    expect(resolved.ids).toEqual([l0.header.id, l1.header.id]);
    expect(resolved.layers).toHaveLength(2);
  });

  it('merges without conflict — a one-layer-short ancestor would conflict', () => {
    const { store, candidate } = layerBasedSetup();
    const outcome = mergeIntoRef(store, {
      candidateId: candidate.header.id,
      into: 'main',
      principal: 'bob',
      created: '2026-08-04T01:00:00Z',
    });
    // Under a short ancestor ([L0] instead of [L0, L1]) the candidate's
    // verbatim REI60 reads as a change away from REI30 and collides with
    // ours (REI90): the status would be 'conflicts', not 'merged'.
    expect(outcome.status).toBe('merged');
    if (outcome.status !== 'merged') return;
    expect(outcome.ancestorMatched).toBe(true);
    expect(outcome.plan.conflicts).toEqual([]);

    const state = extractStackState(outcome.refLayers.map((id) => store.loadLayer(id)));
    const wall = state.get('wall-1');
    // Ours kept its later fire rating; the candidate's acoustic edit landed.
    expect(wall?.components.get('pset:Pset_FireSafety')?.[FIRE]).toBe('REI90');
    expect(wall?.components.get('pset:Pset_Acoustic')?.[SOUND]).toBe(50);
  });

  it('previews the same layer-based candidate as a conflict-free plan', () => {
    const { store, candidate } = layerBasedSetup();
    const outcome = mergeIntoRef(store, {
      candidateId: candidate.header.id,
      into: 'main',
      preview: true,
    });
    expect(outcome.status).toBe('preview');
    if (outcome.status !== 'preview') return;
    expect(outcome.ancestorMatched).toBe(true);
    expect(outcome.plan.conflicts).toEqual([]);
  });
});

describe('checkRefPolicy: requiredChecks enforcement', () => {
  const entry: RefEntry = { layers: [], policy: { requiredChecks: ['spec-a'] } };

  it('refuses when the required check has no passing evidence and is not waived', () => {
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'x',
      base: null,
      checks: [],
    });
    const reason = checkRefPolicy(entry, manifest, [], undefined);
    expect(reason).toMatch(/spec-a/);
  });

  it('does not accept a passing check for a DIFFERENT spec as satisfying the required one', () => {
    // A predicate that ORs spec-match with pass-result (instead of ANDing
    // them) would let an unrelated passing check satisfy any required spec.
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'x',
      base: null,
      checks: [{ tool: 't', spec: 'spec-b', result: 'pass' }],
    });
    const reason = checkRefPolicy(entry, manifest, [], undefined);
    expect(reason).toMatch(/spec-a/);
  });

  it('admits once the manifest carries a passing check for that exact spec', () => {
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'x',
      base: null,
      checks: [{ tool: 't', spec: 'spec-a', result: 'pass' }],
    });
    expect(checkRefPolicy(entry, manifest, [], undefined)).toBeUndefined();
  });

  it('admits a missing/failing required check once it is explicitly waived', () => {
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'x',
      base: null,
      checks: [],
    });
    const reason = checkRefPolicy(entry, manifest, [{ spec: 'spec-a', reason: 'known flaky' }], undefined);
    expect(reason).toBeUndefined();
  });

  it('still refuses an UNwaived required check when a different spec is waived', () => {
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'x',
      base: null,
      checks: [],
    });
    const reason = checkRefPolicy(entry, manifest, [{ spec: 'spec-other', reason: 'unrelated' }], undefined);
    expect(reason).toMatch(/spec-a/);
  });
});

/**
 * `mergeIntoRef`'s "candidate authored against the ref's current stack"
 * fast-forward branch (the common push-with-no-conflicts case) was never
 * exercised by any test in `merge`, `cli`, or `collab-server` — every
 * existing `fast-forward` assertion instead went through the EARLIER
 * "candidate already on the ref" branch. That left `waiversConsumed`'s
 * effect on this specific branch unpinned: a merge that only succeeds
 * because a required check was waived must fall through to the three-way
 * path so the waiver lands in a durable `manifest.merge.waived_checks`
 * record, rather than fast-forwarding (which appends no merge layer, so
 * the waiver is never recorded). Verified BEFORE writing these tests, by
 * mutating the `if (!waiversConsumed(...))` guard at ref-flow.ts to
 * `if (true)`: the full unmodified suite (88 tests) stayed green, and so
 * did a second mutation on the same branch's `refLayers` construction —
 * proving the branch was entirely unreached. Production itself is
 * correct; this closes the gap.
 */
describe('mergeIntoRef: fast-forward branch for a candidate built on the ref tip', () => {
  const store = () => new MemoryStore();

  function seedRef(policy?: RefEntry['policy']) {
    const s = store();
    const baseLayer = publishable([{ path: 'wall-1', attributes: {} }], 'Base', null);
    s.storeLayer(baseLayer);
    s.setRef('protected', { layers: [baseLayer.header.id], ...(policy ? { policy } : {}) });
    const stackId = computeStackHash([baseLayer.header.id]);
    return { store: s, baseLayer, stackId };
  }

  it('fast-forwards a plain candidate with no ref policy', () => {
    const { store: s, baseLayer, stackId } = seedRef();
    const candidate = publishable(
      [{ path: 'wall-1', attributes: { [FIRE]: 'REI180' } }],
      'Edit',
      { kind: 'stack', id: stackId },
    );
    s.storeLayer(candidate);
    const outcome = mergeIntoRef(s, { candidateId: candidate.header.id, into: 'protected' });
    expect(outcome.status).toBe('fast-forward');
    if (outcome.status !== 'fast-forward') return;
    // ORDER is the contract this branch implements: the base layer stays
    // first and the candidate is appended after it. `arrayContaining` (or
    // asserting `status` alone) passes for a fast-forward that produced the
    // wrong layer order, which is exactly the failure worth catching.
    expect(outcome.refLayers).toEqual([baseLayer.header.id, candidate.header.id]);
  });

  it('does NOT fast-forward when completion relies on a waived required check — it must record the waiver on a merge layer', () => {
    const { store: s, stackId } = seedRef({ requiredChecks: ['spec-a'] });
    const candidate = publishable(
      [{ path: 'wall-1', attributes: { [FIRE]: 'REI180' } }],
      'Edit',
      { kind: 'stack', id: stackId },
    );
    s.storeLayer(candidate);
    const outcome = mergeIntoRef(s, {
      candidateId: candidate.header.id,
      into: 'protected',
      waivers: [{ spec: 'spec-a', reason: 'known flaky, waived' }],
    });
    expect(outcome.status).toBe('merged');
    if (outcome.status !== 'merged') return;

    // The POINT of falling through to the three-way path is that the waiver
    // becomes durable, not merely that the fast path was skipped. Asserting
    // `status` alone passes for an implementation that waives the check and
    // records NOTHING -- which would leave the ref indistinguishable from one
    // whose required check genuinely passed.
    const mergeLayer = s.loadLayer(outcome.mergeLayerId);
    expect(getProvenance(mergeLayer)?.merge?.waived_checks).toEqual([
      expect.objectContaining({ spec: 'spec-a', reason: 'known flaky, waived' }),
    ]);
  });

  it('fast-forwards when the required check genuinely passes (no waiver consumed)', () => {
    const { store: s, baseLayer, stackId } = seedRef({ requiredChecks: ['spec-a'] });
    const manifest = createProvenanceManifest({
      author: { kind: 'human', principal: 'alice' },
      intent: 'Edit',
      base: { kind: 'stack', id: stackId },
      created: '2026-08-04T00:00:00Z',
      checks: [{ tool: 't', spec: 'spec-a', result: 'pass' }],
    });
    const candidate = withId(
      setProvenance(bare([{ path: 'wall-1', attributes: { [FIRE]: 'REI180' } }]), manifest),
    );
    s.storeLayer(candidate);
    const outcome = mergeIntoRef(s, { candidateId: candidate.header.id, into: 'protected' });
    expect(outcome.status).toBe('fast-forward');
    if (outcome.status !== 'fast-forward') return;
    expect(outcome.refLayers).toEqual([baseLayer.header.id, candidate.header.id]);
  });
});
