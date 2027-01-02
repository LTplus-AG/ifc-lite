/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Linear-scaling and exact-parity regression tests for large-pack IDS diff,
 * re-identification, patch generation, and three-way merge (#15259).
 *
 * Uses only public package entry points so the revert oracle can replay this
 * file directly against `origin/main` without load errors, and asserts exact
 * operation counts (via getters / Proxies) rather than wall-clock timings so
 * RED -> GREEN stays deterministic across hosts.
 */

import { describe, expect, it } from 'vitest';
import type { IDSDocument, IDSSpecification } from '@ifc-lite/ids';
import {
  apply,
  deriveId,
  diffDocuments,
  diffToOps,
  fromIdsDocument,
  mergeDocuments,
  mergeOps,
  reidentify,
  verifyNodeIndex,
  type PrimitiveOp,
  type StudioDocument,
  type StudioOp,
  type Uuid,
} from '../index.js';

function makeIdGenerator(seed: string): () => Uuid {
  let n = 0;
  return () => deriveId(seed, `id:${n++}`);
}

function makeOp<K extends PrimitiveOp['kind']>(
  newId: () => Uuid,
  kind: K,
  payload: Extract<PrimitiveOp, { kind: K }>['payload'],
): StudioOp {
  return { kind, opId: newId(), payload } as StudioOp;
}

function makeSpec(
  index: number,
  options: { name?: string; identifier?: string; predefinedType?: string } = {},
): IDSSpecification {
  const code = `PROP_${index}`;
  const predefined = options.predefinedType ?? `TYPE_${index}`;
  return {
    id: `raw-spec-${index}`,
    name: options.name ?? `Specification ${index}`,
    ...(options.identifier !== undefined ? { identifier: options.identifier } : {}),
    ifcVersions: ['IFC4'],
    applicability: {
      facets: [
        {
          type: 'entity',
          name: { type: 'simpleValue', value: 'IFCWALL' },
          predefinedType: { type: 'simpleValue', value: predefined },
        },
      ],
    },
    requirements: [
      {
        id: `raw-req-${index}-0`,
        optionality: 'required',
        facet: {
          type: 'property',
          propertySet: { type: 'simpleValue', value: 'Pset_WallCommon' },
          baseName: { type: 'simpleValue', value: code },
          dataType: { type: 'simpleValue', value: 'IFCLABEL' },
        },
      },
      {
        id: `raw-req-${index}-1`,
        optionality: 'optional',
        facet: {
          type: 'attribute',
          name: { type: 'simpleValue', value: `Attr_${index}` },
        },
      },
    ],
  };
}

function makePack(
  count: number,
  seed: string,
  specOptions?: (i: number) => { name?: string; identifier?: string; predefinedType?: string },
): StudioDocument {
  const newId = makeIdGenerator(seed);
  const idsDoc: IDSDocument = {
    info: { title: `Pack ${seed}` },
    specifications: Array.from({ length: count }, (_, i) => makeSpec(i, specOptions?.(i))),
  };
  return fromIdsDocument(idsDoc, { newId });
}

function instrumentSpecProperty<K extends keyof IDSSpecification>(
  doc: StudioDocument,
  prop: K,
): { doc: StudioDocument; reads: () => number } {
  let count = 0;
  const specs = doc.ids.specifications.map((spec) => {
    const clone: IDSSpecification = { ...spec };
    const value = spec[prop];
    Object.defineProperty(clone, prop, {
      enumerable: true,
      configurable: true,
      get() {
        count++;
        return value;
      },
    });
    return clone;
  });
  return {
    doc: { ...doc, ids: { ...doc.ids, specifications: specs } },
    reads: () => count,
  };
}

function instrumentTestCaseIds(
  doc: StudioDocument,
  specId: Uuid,
): { doc: StudioDocument; reads: () => number } {
  let count = 0;
  const suite = doc.meta.tests[specId];
  if (!suite) throw new Error(`missing test suite for ${specId}`);
  const instrumentedCases = suite.cases.map((testCase) => {
    const clone = { ...testCase };
    const value = testCase.id;
    Object.defineProperty(clone, 'id', {
      enumerable: true,
      configurable: true,
      get() {
        count++;
        return value;
      },
    });
    return clone;
  });
  return {
    doc: {
      ...doc,
      meta: {
        ...doc.meta,
        tests: {
          ...doc.meta.tests,
          [specId]: { ...suite, cases: instrumentedCases },
        },
      },
    },
    reads: () => count,
  };
}

describe('large-pack diff, match, patch, and merge scaling', () => {
  it('diffDocuments matches lineage specs by node id in linear time without O(N^2) id scans (#15259)', () => {
    const measure = (count: number, seed: string): number => {
      const base = makePack(count, seed);
      const instrumented = instrumentSpecProperty(base, 'id');
      const diff = diffDocuments(instrumented.doc, base, { byNodeId: true });
      expect(diff.identical).toBe(true);
      expect(diff.entries).toEqual([]);
      return instrumented.reads();
    };

    const N = 60;
    const singleReads = measure(N, 'diff-lineage-n');
    const doubleReads = measure(N * 2, 'diff-lineage-2n');

    // Full diff walks specs + facets linearly (~14 reads/spec), whereas O(N^2)
    // matching reads `a.id` >= N * N (3600 at N=60, 14400 at 2N=120, ~3.6x growth).
    expect(singleReads).toBeGreaterThan(0);
    expect(singleReads).toBeLessThan(N * 20);
    expect(doubleReads).toBeLessThan(N * 2 * 20);
    expect(doubleReads).toBeLessThanOrEqual(singleReads * 2.5);
  });

  it('reidentify matches same-named specs by signature without quadratic applicability reads and preserves tie-breaking', () => {
    const N = 50;
    const prev = makePack(N, 'reid-sig', (i) => ({ name: 'Shared Spec Name', predefinedType: `PT_${i}` }));
    let appReads = 0;
    const incomingSpecs = [...prev.ids.specifications].reverse().map((spec, i) => {
      const clone: IDSSpecification = {
        ...spec,
        id: `incoming-${i}`,
        requirements: spec.requirements.map((r, j) => ({ ...r, id: `incoming-req-${i}-${j}` })),
      };
      const applicability = spec.applicability;
      Object.defineProperty(clone, 'applicability', {
        enumerable: true,
        configurable: true,
        get() {
          appReads++;
          return applicability;
        },
      });
      return clone;
    });
    const incoming: IDSDocument = { info: prev.ids.info, specifications: incomingSpecs };

    const { doc, report } = reidentify(prev, incoming, { newId: makeIdGenerator('reid-sig-out') });

    expect(report.specs.added).toEqual([]);
    expect(report.specs.removed).toEqual([]);
    expect(report.specs.matched).toHaveLength(N);
    expect(report.specs.matched.every((m) => m.by === 'signature')).toBe(true);
    expect(doc.ids.specifications.map((s) => s.id)).toEqual([...prev.ids.specifications.map((s) => s.id)].reverse());
    expect(verifyNodeIndex(doc)).toEqual([]);
    // O(N^2) pairwise signature checks read `applicability` >= N * N = 2500 times; indexed lookup stays O(N).
    expect(appReads).toBeLessThan(N * 6);
  });

  it('reidentify preserves exact duplicate-key tie-breaking by nearest index then document order', () => {
    const prev = makePack(4, 'dup-tie', (i) => ({
      name: i === 0 || i === 2 ? 'Duplicate Spec' : `Unique ${i}`,
      predefinedType: i === 0 || i === 2 ? 'SHARED' : `U_${i}`,
    }));
    const prevIds = prev.ids.specifications.map((s) => s.id);
    // Single incoming duplicate at index 1 is equidistant (|0-1| === |2-1| === 1) from prev[0] and prev[2]:
    // smaller prev index (0) wins.
    const incoming: IDSDocument = {
      info: prev.ids.info,
      specifications: [
        { ...prev.ids.specifications[1], id: 'x-0' },
        { ...prev.ids.specifications[2], id: 'x-1' },
      ],
    };
    const { doc, report } = reidentify(prev, incoming, { newId: makeIdGenerator('dup-tie-out') });
    expect(report.specs.matched.map((m) => m.id)).toEqual([prevIds[1], prevIds[0]]);
    expect(doc.ids.specifications.map((s) => s.id)).toEqual([prevIds[1], prevIds[0]]);
    expect(verifyNodeIndex(doc)).toEqual([]);
  });

  it('diffToOps checks in-place specification order without O(N^2) findIndex scans', () => {
    const N = 60;
    const base = makePack(N, 'patch-order');
    const newId = makeIdGenerator('patch-order-edit');
    const next = apply(base, [
      makeOp(newId, 'spec.set', { specId: base.ids.specifications[0].id, field: 'description', value: 'updated' }),
    ]).doc;
    const diff = diffDocuments(base, next, { byNodeId: true });
    const instrumented = instrumentSpecProperty(base, 'id');

    const ops = diffToOps(instrumented.doc, diff, { seed: 'patch-order-seed' });

    expect(ops).toHaveLength(1);
    expect(ops[0].kind).toBe('spec.patch');
    expect(apply(base, ops).doc.ids.specifications[0].description).toBe('updated');
    // O(N^2) findIndex scans specs 0..i per position (~N*(N-1)/2 = 1770 reads); direct index check stays O(N).
    expect(instrumented.reads()).toBeLessThan(N * 6);
  });

  it('mergeDocuments merges sidecar suppressions without rebuilding the suppression map per key', () => {
    const K = 50;
    const base0 = makePack(2, 'sidecar-sup');
    const newId = makeIdGenerator('sidecar-sup-ops');
    const specId = base0.ids.specifications[0].id;
    const seedOps: StudioOp[] = Array.from({ length: K }, (_, i) =>
      makeOp(newId, 'meta.suppress', {
        nodeId: specId,
        suppression: { rule: `IDSL-TEST-${String(i).padStart(3, '0')}`, reason: `base ${i}`, at: '2026-10-01' },
      }),
    );
    const base = apply(base0, seedOps).doc;
    const lastRule = `IDSL-TEST-${String(K - 1).padStart(3, '0')}`;
    const ours = apply(base, [
      makeOp(newId, 'meta.suppress', {
        nodeId: specId,
        suppression: { rule: lastRule, reason: 'ours updated', at: '2026-10-02' },
      }),
    ]).doc;
    const theirs = apply(base, [
      makeOp(newId, 'meta.suppress', {
        nodeId: specId,
        suppression: { rule: 'IDSL-TEST-EXTRA', reason: 'theirs added', at: '2026-10-03' },
      }),
    ]).doc;

    let suppressionScans = 0;
    const trackedBase: StudioDocument = {
      ...base,
      meta: {
        ...base.meta,
        suppressions: new Proxy(base.meta.suppressions, {
          ownKeys(target) {
            suppressionScans++;
            return Reflect.ownKeys(target);
          },
        }),
      },
    };

    const merged = mergeDocuments(trackedBase, ours, theirs);

    expect(merged.clean).toBe(true);
    expect(merged.conflicts).toEqual([]);
    const finalList = merged.doc.meta.suppressions[specId] ?? [];
    expect(finalList).toHaveLength(K + 1);
    expect(finalList.find((s) => s.rule === lastRule)?.reason).toBe('ours updated');
    expect(finalList.find((s) => s.rule === 'IDSL-TEST-EXTRA')?.reason).toBe('theirs added');
    // O(K^2) scans call Object.entries(doc.meta.suppressions) once per unchanged key (> 50 scans); incremental map does <= 4.
    expect(suppressionScans).toBeLessThanOrEqual(4);
  });

  it('mergeDocuments reconciles one large test suite without quadratic findIndex scans on unchanged cases (#15259)', () => {
    const measure = (count: number, seed: string): number => {
      const base0 = makePack(2, seed);
      const newId = makeIdGenerator(`${seed}-ops`);
      const specId = base0.ids.specifications[0].id;
      const caseIds = Array.from({ length: count }, () => newId());
      const seedOps: StudioOp[] = caseIds.map((id, i) =>
        makeOp(newId, 'meta.test.add', {
          specId,
          testCase: {
            id,
            name: `Case ${i}`,
            fixture: { kind: 'file', path: `fixture-${i}.ifc` },
            expect: 'pass',
          },
        }),
      );
      const base = apply(base0, seedOps).doc;
      const midIndex = Math.floor(count / 2);
      const midId = caseIds[midIndex];
      const ours = apply(base, [
        makeOp(newId, 'meta.test.setExpectation', {
          testId: midId,
          expect: 'notApplicable',
          expectFailureOn: null,
        }),
      ]).doc;
      const extraId = newId();
      const theirs = apply(base, [
        makeOp(newId, 'meta.test.add', {
          specId,
          testCase: {
            id: extraId,
            name: 'Extra case',
            fixture: { kind: 'file', path: 'extra.ifc' },
            expect: 'pass',
          },
        }),
      ]).doc;

      const tracked = instrumentTestCaseIds(base, specId);
      const merged = mergeDocuments(tracked.doc, ours, theirs);

      expect(merged.clean).toBe(true);
      expect(merged.conflicts).toEqual([]);
      const finalCases = merged.doc.meta.tests[specId]?.cases ?? [];
      expect(finalCases).toHaveLength(count + 1);
      expect(finalCases[midIndex]?.id).toBe(midId);
      expect(finalCases[midIndex]?.expect).toBe('notApplicable');
      expect(finalCases[count]?.id).toBe(extraId);
      expect(finalCases.slice(0, count).map((c) => c.id)).toEqual(caseIds);
      return tracked.reads();
    };

    const T = 60;
    const singleReads = measure(T, 'sidecar-one-suite-t');
    const doubleReads = measure(T * 2, 'sidecar-one-suite-2t');

    // Indexed lookup + compare-before-findIndex keeps reads O(T) (~9.5 * T, ~2.0x growth);
    // scanning `suite.cases.findIndex` for every unchanged case does >= T*(T+1)/2 reads (~3.5x growth).
    expect(singleReads).toBeGreaterThan(0);
    expect(singleReads).toBeLessThan(T * 15);
    expect(doubleReads).toBeLessThan(T * 2 * 15);
    expect(doubleReads).toBeLessThanOrEqual(singleReads * 2.5);
  });

  it('mergeDocuments preserves exact order, delete-vs-edit conflict grouping, test suites, and comments across concurrent edits', () => {
    const base = makePack(6, 'merge-parity');
    const newId = makeIdGenerator('merge-parity-ops');
    const [s0, s1, s2, s3, s4, s5] = base.ids.specifications;

    // 1. Concurrent reorder + multi-insertions (head, middle, tail)
    const addHead = newId();
    const addMid1 = newId();
    const addMid2 = newId();
    const addTail = newId();
    const orderResult = mergeOps(
      base,
      [
        makeOp(newId, 'spec.add', { specId: addHead, index: 0, name: 'Head', ifcVersions: ['IFC4'] }),
        makeOp(newId, 'spec.add', { specId: addMid1, index: 3, name: 'Mid 1', ifcVersions: ['IFC4'] }),
        makeOp(newId, 'spec.add', { specId: addMid2, index: 4, name: 'Mid 2', ifcVersions: ['IFC4'] }),
        makeOp(newId, 'spec.add', { specId: addTail, index: 9, name: 'Tail', ifcVersions: ['IFC4'] }),
      ],
      [
        makeOp(newId, 'spec.move', { specId: s5.id, toIndex: 0 }),
        makeOp(newId, 'spec.move', { specId: s1.id, toIndex: 4 }),
      ],
    );
    expect(orderResult.clean).toBe(true);
    expect(orderResult.diagnostics).toEqual([]);
    // Theirs reordered: [s5, s0, s2, s3, s1, s4].
    // Ours order: [addHead, s0, s1, addMid1, addMid2, s2, s3, s4, s5, addTail].
    // Each added spec lands immediately after its nearest predecessor in ours:
    // addHead at 0, addMid1+addMid2 after s1, addTail after s5.
    expect(orderResult.doc.ids.specifications.map((s) => s.id)).toEqual([
      addHead,
      s5.id,
      addTail,
      s0.id,
      s2.id,
      s3.id,
      s1.id,
      addMid1,
      addMid2,
      s4.id,
    ]);
    expect(verifyNodeIndex(orderResult.doc)).toEqual([]);

    // 2. Concurrent conflicting reorders emit MERGE-ORDER-001 and keep theirs
    const conflictOrder = mergeOps(
      base,
      [makeOp(newId, 'spec.move', { specId: s4.id, toIndex: 0 })],
      [makeOp(newId, 'spec.move', { specId: s0.id, toIndex: 5 })],
    );
    expect(conflictOrder.diagnostics.map((d) => d.code)).toEqual(['MERGE-ORDER-001']);
    expect(conflictOrder.doc.ids.specifications.map((s) => s.id)).toEqual([
      s1.id,
      s2.id,
      s3.id,
      s4.id,
      s5.id,
      s0.id,
    ]);

    // 3. Delete-vs-edit + facet-replace-vs-edit conflicts group per node and resolve cleanly
    const targetReq = s2.requirements[0];
    const replaceReq = s3.requirements[0];
    const oursConflict = apply(base, [
      makeOp(newId, 'spec.remove', { specId: s2.id }),
      makeOp(newId, 'facet.replace', {
        facetId: replaceReq.id,
        facet: { type: 'material', value: { kind: 'equals', value: 'Concrete' } },
      }),
    ]).doc;
    const theirsConflict = apply(base, [
      makeOp(newId, 'spec.set', { specId: s2.id, field: 'name', value: 'Renamed s2' }),
      makeOp(newId, 'requirement.setOptionality', { facetId: targetReq.id, optionality: 'optional' }),
      makeOp(newId, 'requirement.setOptionality', { facetId: replaceReq.id, optionality: 'prohibited' }),
    ]).doc;

    const unresolved = mergeDocuments(base, oursConflict, theirsConflict);
    expect(unresolved.clean).toBe(false);
    expect(unresolved.conflicts).toHaveLength(2);
    expect(unresolved.conflicts.every((c) => c.kind === 'deleteEdit')).toBe(true);

    const resolutions = Object.fromEntries(unresolved.conflicts.map((c) => [c.id, 'theirs' as const]));
    const resolved = mergeDocuments(base, oursConflict, theirsConflict, { resolutions });
    expect(resolved.clean).toBe(true);
    expect(resolved.doc.ids.specifications.find((s) => s.id === s2.id)?.name).toBe('Renamed s2');
    expect(resolved.doc.ids.specifications.find((s) => s.id === s3.id)?.requirements[0].optionality).toBe('prohibited');
    expect(verifyNodeIndex(resolved.doc)).toEqual([]);

    // 4. Test suites and comment threads merge cleanly alongside edits
    const tc1 = newId();
    const tc2 = newId();
    const thread1 = newId();
    const thread2 = newId();
    const withSidecar = apply(base, [
      makeOp(newId, 'meta.test.add', {
        specId: s0.id,
        testCase: { id: tc1, name: 'Base test', fixture: { kind: 'file', path: 'a.ifc' }, expect: 'pass' },
      }),
      makeOp(newId, 'meta.comment.add', {
        nodeId: s0.id,
        threadId: thread1,
        author: 'alice',
        at: '2026-10-01T00:00:00Z',
        text: 'initial',
      }),
    ]).doc;
    const oursSidecar = apply(withSidecar, [
      makeOp(newId, 'meta.test.setExpectation', { testId: tc1, expect: 'notApplicable', expectFailureOn: null }),
      makeOp(newId, 'meta.comment.reply', {
        threadId: thread1,
        author: 'alice',
        at: '2026-10-02T00:00:00Z',
        text: 'ours reply',
      }),
    ]).doc;
    const theirsSidecar = apply(withSidecar, [
      makeOp(newId, 'meta.test.add', {
        specId: s1.id,
        testCase: { id: tc2, name: 'Theirs test', fixture: { kind: 'file', path: 'b.ifc' }, expect: 'pass' },
      }),
      makeOp(newId, 'meta.comment.reply', {
        threadId: thread1,
        author: 'bob',
        at: '2026-10-03T00:00:00Z',
        text: 'theirs reply',
      }),
      makeOp(newId, 'meta.comment.add', {
        nodeId: s1.id,
        threadId: thread2,
        author: 'bob',
        at: '2026-10-03T00:01:00Z',
        text: 'new thread',
      }),
    ]).doc;

    const sidecarMerged = mergeDocuments(withSidecar, oursSidecar, theirsSidecar);
    expect(sidecarMerged.clean).toBe(true);
    expect(sidecarMerged.doc.meta.tests[s0.id]?.cases.map((c) => [c.id, c.expect])).toEqual([[tc1, 'notApplicable']]);
    expect(sidecarMerged.doc.meta.tests[s1.id]?.cases.map((c) => c.id)).toEqual([tc2]);
    expect(sidecarMerged.doc.meta.comments[s0.id]?.[0].comments.map((c) => c.text)).toEqual([
      'initial',
      'ours reply',
      'theirs reply',
    ]);
    expect(sidecarMerged.doc.meta.comments[s1.id]?.map((t) => t.id)).toEqual([thread2]);
  });
});
