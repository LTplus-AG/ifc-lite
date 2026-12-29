/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression (work-count) and equivalence tests for large-pack IDS linting:
 * - NodeIndex 1-spec delta & node reuse on single-spec edits
 * - Candidate ranking exactness, static/mutable pools, and host edge cases
 * - SPEC-006 grouping & tie-breaking equivalence
 * - Random edit + undo/redo sequences compared against an independent rebuild
 */

import { parseIDS, type IDSConstraint, type IDSSpecification } from '@ifc-lite/ids';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FACET_FIELDS, type FacetFieldName } from '../document/fields.js';
import { allNodeIds, locateNode, verifyNodeIndex } from '../document/node-index.js';
import type { FacetNodes, NodeIndex, NodeLocation, Section, StudioDocument } from '../document/types.js';
import { createGateContext, type GateContext } from '../gate/context.js';
import { osaDistance, rankCandidates, similarity, words } from '../gate/rank.js';
import { studioDocumentFromIds } from '../headless/read.js';
import { commit, createStudioState, redo, undo } from '../history/history.js';
import type { StudioOp } from '../ops/types.js';
import { apply } from '../reducer/apply.js';
import { deriveId, type Uuid } from '../uuid.js';
import { createLintContext } from './context.js';
import { lintDocument } from './engine.js';
import { LINT_RULES } from './rules/index.js';
import { subjectOf } from './rules/spec.js';
import { overlaps } from './solver/solver.js';
import type { DocumentRule, LintContext, SpecView } from './types.js';
import { specView, where } from './walk.js';

let lintCtx: LintContext;
let gateCtx: GateContext;

beforeAll(async () => {
  lintCtx = await createLintContext();
  gateCtx = await createGateContext();
});

/** Independent slow reference for NodeIndex lookup (never touches node-index.ts). */
function refBuildLookup(nodes: NodeIndex): Map<Uuid, NodeLocation> {
  const map = new Map<Uuid, NodeLocation>();
  map.set(nodes.document, { kind: 'document' });
  nodes.specs.forEach((spec, specIndex) => {
    map.set(spec.id, { kind: 'spec', specIndex, specId: spec.id });
    const sections: [Section, readonly FacetNodes[]][] = [
      ['applicability', spec.applicability],
      ['requirements', spec.requirements],
    ];
    for (const [section, facets] of sections) {
      facets.forEach((facet, facetIndex) => {
        const kind = section === 'applicability' ? 'applicabilityFacet' : 'requirement';
        map.set(facet.id, { kind, specIndex, specId: spec.id, section, facetIndex });
        for (const [field, cid] of Object.entries(facet.constraints)) {
          if (!cid) continue;
          map.set(cid, {
            kind: 'constraint',
            specIndex,
            specId: spec.id,
            section,
            facetIndex,
            facetId: facet.id,
            field: field as FacetFieldName,
          });
        }
      });
    }
  });
  return map;
}

/** Independent slow reference for OSA distance, similarity, and rankCandidates. */
function refOsa(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

function refSimilarity(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  const maxLen = Math.max(q.length, c.length) || 1;
  const edit = 1 - refOsa(q, c) / maxLen;
  const qa = new Set(words(query));
  const cb = new Set(words(candidate));
  let jac = 1;
  if (qa.size || cb.size) {
    let inter = 0;
    for (const t of qa) if (cb.has(t)) inter++;
    jac = inter / (qa.size + cb.size - inter);
  }
  return 0.6 * edit + 0.4 * jac;
}

function refRank(
  query: string,
  pool: Iterable<string>,
  options: { limit?: number; minScore?: number; boost?: (c: string) => { boost: number; reason?: string } | undefined } = {},
) {
  const { limit = 5, minScore = 0.3, boost } = options;
  const scored: { value: string; score: number; reason?: string }[] = [];
  for (const value of pool) {
    const base = refSimilarity(query, value);
    if (base < minScore) continue;
    const extra = boost?.(value);
    const score = Math.min(1, base + (extra?.boost ?? 0));
    scored.push(extra?.reason ? { value, score, reason: extra.reason } : { value, score });
  }
  scored.sort((a, b) => b.score - a.score || a.value.localeCompare(b.value));
  return scored.slice(0, limit).map((c) => ({ ...c, score: Math.round(c.score * 1000) / 1000 }));
}

/** Independent O(N^2) reference for IDSL-SPEC-006. */
function refCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(refCanonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${refCanonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function refAppSig(spec: IDSSpecification): string {
  return refCanonical({
    versions: [...spec.ifcVersions].sort(),
    facets: spec.applicability.facets.map(refCanonical).sort(),
  });
}

function refSpec006(specs: readonly SpecView[]) {
  const out: { nodeId: Uuid; message: string }[] = [];
  const required = (s: SpecView) => s.requirements.filter((r) => r.requirement?.optionality === 'required');
  specs.forEach((b, j) => {
    for (const a of specs.slice(0, j)) {
      if (refAppSig(a.spec) !== refAppSig(b.spec)) continue;
      for (const rb of required(b)) {
        const sb = subjectOf(rb.facet);
        if (!sb?.constraint) continue;
        for (const ra of required(a)) {
          const sa = subjectOf(ra.facet);
          if (!sa?.constraint || sa.key !== sb.key || (sa.dataType && sb.dataType && sa.dataType !== sb.dataType)) continue;
          if (overlaps(sa.constraint, sb.constraint, sb.opts) === 'no') {
            out.push({
              nodeId: rb.facetId,
              message: `${where(rb)} of "${b.spec.name}" conflicts with "${a.spec.name}", which selects the same elements`,
            });
            return;
          }
        }
      }
    }
  });
  return out;
}

function makePackXml(n: number): string {
  const types = ['IFCWALL', 'IFCSLAB', 'IFCDOOR', 'IFCWINDOW', 'IFCBEAM'];
  const specs: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = types[i % types.length];
    specs.push(`<specification name="Spec_${i}" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>${t}</simpleValue></name></entity>
        <property><propertySet><simpleValue>Pset_CodeList</simpleValue></propertySet><baseName><simpleValue>Code</simpleValue></baseName><value><simpleValue>CODE_${i}</simpleValue></value></property>
      </applicability>
      <requirements>
        <property cardinality="required"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>Reference</simpleValue></baseName><value><simpleValue>REF_${i}</simpleValue></value></property>
      </requirements>
    </specification>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?><ids xmlns="http://standards.buildingsmart.org/IDS"><info><title>Pack ${n}</title></info><specifications>${specs.join('\n')}</specifications></ids>`;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('work-count regressions (fail on O(N^2) main, pass on linear branch)', () => {
  it('lintDocument does not rebuild full NodeIndex across untouched specs during quick-fix gating', () => {
    const doc = studioDocumentFromIds(parseIDS(makePackXml(40)));
    // Warm the initial document lookup once.
    expect(locateNode(doc, doc.nodes.specs[0].id)).toBeDefined();

    // Observe reads of an untouched spec's node id during linting.
    // On main, every quick-fix simulation rebuilds the whole NodeIndex map (O(N^2) reads).
    const probeSpec = doc.nodes.specs[17];
    const probeId = probeSpec.id;
    let idReads = 0;
    Object.defineProperty(probeSpec, 'id', {
      configurable: true,
      enumerable: true,
      get() {
        idReads++;
        return probeId;
      },
    });
    const res = lintDocument(doc, lintCtx);
    expect(res.diagnostics.length).toBeGreaterThan(40);
    // Only the spec itself (specView + its own quick-fix check) may touch probeSpec.id, not all 40 specs.
    expect(idReads).toBeLessThan(15);
  });

  it('SPEC-006 does not scan earlier specs quadratically when applicabilities match on disjoint properties', () => {
    const specs: string[] = [];
    for (let i = 0; i < 40; i++) {
      specs.push(`<specification name="S${i}" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
        <requirements><property cardinality="required"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>Prop_${i}</simpleValue></baseName><value><simpleValue>V${i}</simpleValue></value></property></requirements>
      </specification>`);
    }
    const doc = studioDocumentFromIds(
      parseIDS(`<?xml version="1.0" encoding="UTF-8"?><ids xmlns="http://standards.buildingsmart.org/IDS"><info><title>SameApp</title></info><specifications>${specs.join('')}</specifications></ids>`),
    );
    const views = doc.ids.specifications.map((s, i) => specView(s, doc.nodes.specs[i], i));
    let baseNameReads = 0;
    for (const s of doc.ids.specifications) {
      const facet = s.requirements[0].facet;
      if (facet.type !== 'property') continue;
      const orig = facet.baseName;
      Object.defineProperty(facet, 'baseName', {
        configurable: true,
        enumerable: true,
        get() {
          baseNameReads++;
          return orig;
        },
      });
    }
    const spec006 = LINT_RULES.find((r) => r.code === 'IDSL-SPEC-006') as DocumentRule;
    expect(spec006.check(views, { ctx: lintCtx, doc })).toEqual([]);
    // Linear: 40 specs read once each (<= 80). Quadratic main reads ~820+ times.
    expect(baseNameReads).toBeLessThan(120);
  });

  it('repeated PSET-002 ranking over the same custom pset reuses prepared schema pool work', () => {
    const doc = studioDocumentFromIds(parseIDS(makePackXml(40)));
    const spy = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      const res = lintDocument(doc, lintCtx, { rules: ['IDSL-PSET-002'] });
      expect(res.diagnostics).toHaveLength(40);
      // On main, 40 specs x ~450 pset names x multiple toLowerCase calls > 50,000 calls.
      expect(spy.mock.calls.length).toBeLessThan(10_000);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('NodeIndex random edit sequences + undo/redo vs independent full rebuild', () => {
  function assertLookupMatchesRef(doc: StudioDocument, knownIds: ReadonlySet<Uuid>, label: string): void {
    const ref = refBuildLookup(doc.nodes);
    expect(allNodeIds(doc), `${label}: allNodeIds`).toEqual([...ref.keys()]);
    for (const id of ref.keys()) {
      expect(locateNode(doc, id), `${label}: present ${id}`).toEqual(ref.get(id));
    }
    for (const id of knownIds) {
      expect(locateNode(doc, id), `${label}: known ${id}`).toEqual(ref.get(id));
    }
    expect(locateNode(doc, deriveId('never-exists', label)), `${label}: unknown`).toBeUndefined();
    expect(verifyNodeIndex(doc), `${label}: verifyNodeIndex`).toEqual([]);
  }

  it('matches an independent full rebuild across 200 random edits, moves, duplicates, removes, undo and redo', () => {
    const rng = mulberry32(20261225);
    let state = createStudioState(studioDocumentFromIds(parseIDS(makePackXml(6))));
    const knownIds = new Set<Uuid>(allNodeIds(state.doc));
    let opSeq = 0;
    const nextId = (tag: string) => deriveId('fuzz-edit', `${tag}:${opSeq++}`);

    assertLookupMatchesRef(state.doc, knownIds, 'initial');

    for (let step = 0; step < 200; step++) {
      const doc = state.doc;
      const specCount = doc.ids.specifications.length;
      const roll = rng();

      if (roll < 0.12 && state.history.past.length > 0) {
        state = undo(state);
        for (const id of allNodeIds(state.doc)) knownIds.add(id);
        assertLookupMatchesRef(state.doc, knownIds, `step ${step} undo`);
        continue;
      }
      if (roll < 0.2 && state.history.future.length > 0) {
        state = redo(state);
        for (const id of allNodeIds(state.doc)) knownIds.add(id);
        assertLookupMatchesRef(state.doc, knownIds, `step ${step} redo`);
        continue;
      }

      let op: StudioOp | undefined;
      if (specCount === 0 || roll < 0.3) {
        const specId = nextId('spec');
        const index = Math.floor(rng() * (specCount + 1));
        op = { kind: 'spec.add', opId: nextId('op'), payload: { specId, name: `Added_${step}`, ifcVersions: ['IFC4'], index } };
      } else if (roll < 0.38 && specCount > 1) {
        const idx = Math.floor(rng() * specCount);
        op = { kind: 'spec.remove', opId: nextId('op'), payload: { specId: doc.nodes.specs[idx].id } };
      } else if (roll < 0.46 && specCount > 1) {
        const from = Math.floor(rng() * specCount);
        const to = Math.floor(rng() * specCount);
        op = { kind: 'spec.move', opId: nextId('op'), payload: { specId: doc.nodes.specs[from].id, toIndex: to } };
      } else if (roll < 0.54 && specCount < 14) {
        const idx = Math.floor(rng() * specCount);
        op = { kind: 'spec.duplicate', opId: nextId('op'), payload: { specId: doc.nodes.specs[idx].id, newSpecId: nextId('dup') } };
      } else if (roll < 0.62) {
        const idx = Math.floor(rng() * specCount);
        op = { kind: 'spec.set', opId: nextId('op'), payload: { specId: doc.nodes.specs[idx].id, field: 'name', value: `Renamed_${step}` } };
      } else if (roll < 0.72) {
        const idx = Math.floor(rng() * specCount);
        const section: Section = rng() < 0.5 ? 'applicability' : 'requirements';
        op = {
          kind: 'facet.add',
          opId: nextId('op'),
          payload: {
            specId: doc.nodes.specs[idx].id,
            section,
            facetId: nextId('facet'),
            facet: { type: 'property', propertySet: { kind: 'equals', value: 'Pset_WallCommon' }, baseName: { kind: 'equals', value: 'Reference' } },
          },
        };
      } else {
        const idx = Math.floor(rng() * specCount);
        const sn = doc.nodes.specs[idx];
        const allFacets = [
          ...sn.applicability.map((f, i) => ({ f, section: 'applicability' as const, i })),
          ...sn.requirements.map((f, i) => ({ f, section: 'requirements' as const, i })),
        ];
        if (allFacets.length === 0) continue;
        const pick = allFacets[Math.floor(rng() * allFacets.length)];
        const facet =
          pick.section === 'applicability'
            ? doc.ids.specifications[idx].applicability.facets[pick.i]
            : doc.ids.specifications[idx].requirements[pick.i].facet;
        if (roll < 0.8 && facet.type === 'property') {
          // Toggle adding/updating/removing a constraint field (tests both node-reuse and delta paths).
          const hasValue = facet.value !== undefined;
          op = {
            kind: 'facet.setField',
            opId: nextId('op'),
            payload: {
              facetId: pick.f.id,
              field: 'property.value',
              value: hasValue && rng() < 0.5 ? null : { kind: 'equals', value: `VAL_${step}` },
            },
          };
        } else if (roll < 0.88) {
          // Move within same spec (same or opposite section) or across specs.
          const toSpecIdx = rng() < 0.5 ? idx : Math.floor(rng() * specCount);
          const toSection: Section = rng() < 0.5 ? 'applicability' : 'requirements';
          const targetLen = doc.nodes.specs[toSpecIdx][toSection].length;
          const sameBucket = toSpecIdx === idx && toSection === pick.section;
          const maxIdx = sameBucket ? Math.max(0, targetLen - 1) : targetLen;
          op = {
            kind: 'facet.move',
            opId: nextId('op'),
            payload: { facetId: pick.f.id, toSpecId: doc.nodes.specs[toSpecIdx].id, toSection, toIndex: Math.floor(rng() * (maxIdx + 1)) },
          };
        } else if (roll < 0.94) {
          op = {
            kind: 'facet.replace',
            opId: nextId('op'),
            payload: {
              facetId: pick.f.id,
              facet: { type: 'attribute', name: { kind: 'equals', value: 'Tag' }, value: { kind: 'equals', value: `T_${step}` } },
            },
          };
        } else {
          op = { kind: 'facet.remove', opId: nextId('op'), payload: { facetId: pick.f.id } };
        }
      }

      if (!op) continue;
      state = commit(state, [op]).state;
      // Query BEFORE checking allNodeIds so locateNode exercises the SpecDelta path directly (not materialized).
      const probeIds = [...knownIds].slice(0, 12);
      const ref = refBuildLookup(state.doc.nodes);
      for (const pid of probeIds) {
        expect(locateNode(state.doc, pid), `step ${step} delta probe ${pid}`).toEqual(ref.get(pid));
      }
      for (const id of ref.keys()) {
        expect(locateNode(state.doc, id), `step ${step} delta present ${id}`).toEqual(ref.get(id));
        knownIds.add(id);
      }
      // Every 10th step also verify full allNodeIds & verifyNodeIndex.
      if (step % 10 === 0) assertLookupMatchesRef(state.doc, knownIds, `step ${step}`);
    }
  });

  it('rewrites non-canonical constraint key order to standard FACET_FIELDS order on facet.setField and value.set', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ids xmlns="http://standards.buildingsmart.org/IDS"><info><title>KeyOrder</title></info><specifications>
        <specification name="Walls" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
          <requirements>
            <property dataType="IFCLABEL" cardinality="required">
              <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
              <baseName><simpleValue>Reference</simpleValue></baseName>
              <value><simpleValue>R1</simpleValue></value>
            </property>
          </requirements>
        </specification>
      </specifications></ids>`;
    const canonical = studioDocumentFromIds(parseIDS(xml));
    const reqNode = canonical.nodes.specs[0].requirements[0];
    // Sort constraint keys alphabetically — differs from FACET_FIELDS.property
    // (['property.propertySet', 'property.baseName', 'property.dataType', 'property.value']).
    const sortedConstraints: Partial<Record<FacetFieldName, Uuid>> = {};
    for (const k of (Object.keys(reqNode.constraints) as FacetFieldName[]).sort()) {
      sortedConstraints[k] = reqNode.constraints[k];
    }
    expect(Object.keys(sortedConstraints)).not.toEqual([...FACET_FIELDS.property]);

    const withSortedKeys: StudioDocument = {
      ...canonical,
      nodes: {
        ...canonical.nodes,
        specs: [{ ...canonical.nodes.specs[0], requirements: [{ ...reqNode, constraints: sortedConstraints }] }],
      },
    };

    const setFieldOp: StudioOp = {
      kind: 'facet.setField',
      opId: deriveId('key-order', 'op-setField'),
      payload: { facetId: reqNode.id, field: 'property.value', value: { kind: 'equals', value: 'R2' } },
    };
    const expectedAfterSetField = apply(canonical, [setFieldOp]).doc;
    const actualAfterSetField = apply(withSortedKeys, [setFieldOp]).doc;
    expect(Object.keys(actualAfterSetField.nodes.specs[0].requirements[0].constraints)).toEqual([...FACET_FIELDS.property]);
    expect(JSON.stringify(actualAfterSetField)).toBe(JSON.stringify(expectedAfterSetField));
    expect(allNodeIds(actualAfterSetField)).toEqual(allNodeIds(expectedAfterSetField));

    const valueSetOp: StudioOp = {
      kind: 'value.set',
      opId: deriveId('key-order', 'op-valueSet'),
      payload: { facetId: reqNode.id, field: 'property.propertySet', value: { kind: 'equals', value: 'Pset_DoorCommon' } },
    };
    const expectedAfterValueSet = apply(canonical, [valueSetOp]).doc;
    const actualAfterValueSet = apply(withSortedKeys, [valueSetOp]).doc;
    expect(Object.keys(actualAfterValueSet.nodes.specs[0].requirements[0].constraints)).toEqual([...FACET_FIELDS.property]);
    expect(JSON.stringify(actualAfterValueSet)).toBe(JSON.stringify(expectedAfterValueSet));
    expect(allNodeIds(actualAfterValueSet)).toEqual(allNodeIds(expectedAfterValueSet));
  });

  it('handles damaged duplicate UUIDs and in-place NodeIndex mutations identically to full rebuild', () => {
    const base = studioDocumentFromIds(parseIDS(makePackXml(3)));
    const dupId = base.nodes.specs[2].id;
    // Damaged doc: spec 0 shares spec 2's id.
    const damaged: StudioDocument = {
      ...base,
      nodes: {
        ...base.nodes,
        specs: [{ ...base.nodes.specs[0], id: dupId }, base.nodes.specs[1], base.nodes.specs[2]],
      },
    };
    const damagedRef = refBuildLookup(damaged.nodes);
    expect(locateNode(damaged, dupId)).toEqual(damagedRef.get(dupId));

    // Edit spec 2 (changing a facet) on the damaged doc: must still match full rebuild.
    const editedDamaged = apply(damaged, [
      {
        kind: 'facet.add',
        opId: deriveId('dup-test', 'op1'),
        payload: {
          specId: dupId,
          section: 'requirements',
          facetId: deriveId('dup-test', 'f1'),
          facet: { type: 'attribute', name: { kind: 'equals', value: 'Name' } },
        },
      },
    ]).doc;
    const editedRef = refBuildLookup(editedDamaged.nodes);
    for (const id of editedRef.keys()) expect(locateNode(editedDamaged, id)).toEqual(editedRef.get(id));

    // Clean base -> 1-spec delta on spec 0 -> mutate next.nodes.specs[0] in place -> must not return stale delta!
    const clean = studioDocumentFromIds(parseIDS(makePackXml(3)));
    expect(locateNode(clean, clean.nodes.specs[0].id)).toBeDefined();
    const addedId = deriveId('mutate-test', 'f1');
    const next = apply(clean, [
      {
        kind: 'facet.add',
        opId: deriveId('mutate-test', 'op1'),
        payload: {
          specId: clean.nodes.specs[0].id,
          section: 'requirements',
          facetId: addedId,
          facet: { type: 'attribute', name: { kind: 'equals', value: 'Name' } },
        },
      },
    ]).doc;
    const replacementSpecId = deriveId('mutate-test', 'replaced-spec');
    (next.nodes.specs as unknown[])[0] = { id: replacementSpecId, applicability: [], requirements: [] };
    expect(locateNode(next, addedId)).toBeUndefined();
    expect(locateNode(next, replacementSpecId)).toEqual({ kind: 'spec', specIndex: 0, specId: replacementSpecId });
  });
});

describe('rankCandidates and similarity equivalence & edge cases', () => {
  it('matches the independent slow reference across diverse names, Unicode, punctuation, and minScore boundaries', () => {
    const queries = [
      '',
      'a',
      'FireRating',
      'FireRatng',
      'Pset_CodeList',
      'WallCommon',
      'CommonWall',
      '---',
      '___',
      'İfcWall',
      'PSET_DOORCOMMON',
      'Qto_WallBaseQuantities',
      'x'.repeat(5000),
    ];
    const pool = [
      '',
      'a',
      'FireRating',
      'FireExit',
      'Pset_WallCommon',
      'Pset_DoorCommon',
      'Pset_SlabCommon',
      'Qto_WallBaseQuantities',
      'IfcWall',
      'ifcwall',
      '___',
      '---',
      'Pset_WallCommon', // duplicate entry in pool
    ];

    for (const q of queries) {
      for (const c of pool) {
        if (q.length > 100 && c.length > 100) continue;
        expect(osaDistance(q, c), `osa(${q.slice(0, 12)}, ${c})`).toBe(refOsa(q, c));
        expect(similarity(q, c), `sim(${q.slice(0, 12)}, ${c})`).toBe(refSimilarity(q, c));
      }
      for (const minScore of [0, 0.3, 0.6, 1, Number.NaN, -1]) {
        expect(rankCandidates(q, pool, { minScore }), `rank(${q.slice(0, 12)}, ${minScore})`).toEqual(refRank(q, pool, { minScore }));
      }
    }

    // Exact boundary tie: minScore === exact similarity(q, c).
    const exactScore = refSimilarity('Pset_WalCommon', 'Pset_WallCommon');
    expect(rankCandidates('Pset_WalCommon', pool, { minScore: exactScore })).toEqual(refRank('Pset_WalCommon', pool, { minScore: exactScore }));
  });

  it('matches static schema pools, isolates returned objects, respects mutable pools and throwing iterables/boosts', () => {
    const psets = gateCtx.tables.IFC4.psetNames;
    const boost = (c: string) => (c.includes('Wall') ? { boost: 0.25, reason: 'wall' } : undefined);
    const first = rankCandidates('Pset_WalCommon', psets, { minScore: 0.3, limit: 5, boost });
    expect(first).toEqual(refRank('Pset_WalCommon', psets, { minScore: 0.3, limit: 5, boost }));

    // Mutating returned array/objects must not poison subsequent calls.
    first[0].value = 'CORRUPTED';
    first.push({ value: 'EXTRA', score: 1 });
    const second = rankCandidates('Pset_WalCommon', psets, { minScore: 0.3, limit: 5, boost });
    expect(second).toEqual(refRank('Pset_WalCommon', psets, { minScore: 0.3, limit: 5, boost }));

    // Mutable caller array modified in place (push, overwrite, truncate) must reflect edits immediately.
    const mutable = ['Pset_WallCommon', 'Pset_DoorCommon'];
    expect(rankCandidates('Pset_RoofCommon', mutable, { minScore: 0.5 }).map((c) => c.value)).not.toContain('Pset_RoofCommon');
    mutable.push('Pset_RoofCommon');
    expect(rankCandidates('Pset_RoofCommon', mutable, { minScore: 0.5 })[0].value).toBe('Pset_RoofCommon');
    mutable[0] = 'Pset_SlabCommon';
    expect(rankCandidates('Pset_SlabCommon', mutable, { minScore: 0.8 })[0].value).toBe('Pset_SlabCommon');
    mutable.length = 0;
    expect(rankCandidates('Pset_SlabCommon', mutable, { minScore: 0 })).toEqual([]);

    // Throwing boost must be invoked in exact pool order and propagate the error.
    const seenFast: string[] = [];
    const seenRef: string[] = [];
    const throwingBoost = (log: string[]) => (c: string) => {
      log.push(c);
      if (log.length === 2) throw new Error(`boom on ${c}`);
      return undefined;
    };
    expect(() => rankCandidates('Pset_WallCommon', psets, { minScore: 0.4, boost: throwingBoost(seenFast) })).toThrow(/boom on/);
    expect(() => refRank('Pset_WallCommon', psets, { minScore: 0.4, boost: throwingBoost(seenRef) })).toThrow(/boom on/);
    expect(seenFast).toEqual(seenRef);

    // Empty pool and throwing custom iterable.
    expect(rankCandidates('anything', [])).toEqual([]);
    const badIterable: Iterable<string> = {
      [Symbol.iterator]() {
        let i = 0;
        return {
          next() {
            if (i++ === 0) return { value: 'IfcWall', done: false };
            throw new Error('iterable failed');
          },
        };
      },
    };
    expect(() => rankCandidates('IfcWall', badIterable)).toThrow('iterable failed');
  });
});

describe('SPEC-006 equivalence against independent O(N^2) reference', () => {
  const spec006 = LINT_RULES.find((r) => r.code === 'IDSL-SPEC-006') as DocumentRule;

  it('preserves exact tie-breaking order when multiple earlier specs and multiple requirements conflict', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ids xmlns="http://standards.buildingsmart.org/IDS"><info><title>Ties</title></info><specifications>
        <specification name="Spec0" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
          <requirements>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropA</simpleValue></baseName><value><simpleValue>A1</simpleValue></value></property>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropB</simpleValue></baseName><value><simpleValue>B1</simpleValue></value></property>
          </requirements>
        </specification>
        <specification name="Spec1" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
          <requirements>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropA</simpleValue></baseName><value><simpleValue>A2</simpleValue></value></property>
          </requirements>
        </specification>
        <specification name="Spec2" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
          <requirements>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropA</simpleValue></baseName><value><simpleValue>A1</simpleValue></value></property>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropB</simpleValue></baseName><value><simpleValue>B2</simpleValue></value></property>
          </requirements>
        </specification>
        <specification name="Spec3" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
          <requirements>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropA</simpleValue></baseName><value><simpleValue>A9</simpleValue></value></property>
            <property cardinality="required"><propertySet><simpleValue>Foo_Set</simpleValue></propertySet><baseName><simpleValue>PropB</simpleValue></baseName><value><simpleValue>B9</simpleValue></value></property>
          </requirements>
        </specification>
      </specifications></ids>`;
    const doc = studioDocumentFromIds(parseIDS(xml));
    const views = doc.ids.specifications.map((s, i) => specView(s, doc.nodes.specs[i], i));
    expect(spec006.check(views, { ctx: lintCtx, doc })).toEqual(refSpec006(views));
    // Spec2 must report requirement 2 (PropB) conflicting with Spec0 (not requirement 1/PropA with Spec1);
    // Spec3 must report requirement 1 (PropA) with Spec0.
    const actual = spec006.check(views, { ctx: lintCtx, doc });
    expect(actual.map((f) => f.message)).toEqual([
      'requirement 1 of "Spec1" conflicts with "Spec0", which selects the same elements',
      'requirement 2 of "Spec2" conflicts with "Spec0", which selects the same elements',
      'requirement 1 of "Spec3" conflicts with "Spec0", which selects the same elements',
    ]);
    expect(actual[1].nodeId).toBe(doc.nodes.specs[2].requirements[1].id);
    expect(actual[2].nodeId).toBe(doc.nodes.specs[3].requirements[0].id);
  });

  it('matches O(N^2) reference over mixed applicabilities, optionalities, dataTypes, duplicates, enums, bounds and patterns', () => {
    const rng = mulberry32(991122);
    const entities = ['IFCWALL', 'IFCDOOR', 'IFCSLAB'];
    const props = ['FireRating', 'LoadBearing', 'Width'];
    const dataTypes = [undefined, 'IFCLABEL', 'IFCTEXT', 'IFCREAL'];
    const optionalities = ['required', 'optional', 'prohibited'] as const;

    const makeConstraint = (): IDSConstraint | undefined => {
      const r = rng();
      if (r < 0.1) return undefined;
      if (r < 0.45) return { type: 'simpleValue', value: ['EI30', 'EI60', '10', '20'][Math.floor(rng() * 4)] };
      if (r < 0.65) {
        const vals = ['EI30', 'EI60', 'EI90'];
        const a = vals[Math.floor(rng() * vals.length)];
        const b = vals[Math.floor(rng() * vals.length)];
        return { type: 'enumeration', values: a === b ? [a] : [a, b] };
      }
      if (r < 0.85) {
        const lo = Math.floor(rng() * 4);
        const hi = lo + Math.floor(rng() * 3);
        return rng() < 0.5 ? { type: 'bounds', minInclusive: lo, maxInclusive: hi } : { type: 'bounds', minExclusive: lo, maxExclusive: hi + 1 };
      }
      return { type: 'pattern', pattern: 'EI.*' };
    };

    for (let trial = 0; trial < 20; trial++) {
      const specs: IDSSpecification[] = [];
      const specCount = 25;
      for (let i = 0; i < specCount; i++) {
        const specId = deriveId(`spec006-${trial}`, `s${i}`);
        const ent = entities[Math.floor(rng() * entities.length)];
        const reqCount = Math.floor(rng() * 4);
        const requirements: IDSSpecification['requirements'] = [];
        for (let r = 0; r < reqCount; r++) {
          const reqId = deriveId(`spec006-${trial}`, `s${i}:r${r}`);
          const opt = optionalities[Math.floor(rng() * optionalities.length)];
          const dt = dataTypes[Math.floor(rng() * dataTypes.length)];
          const prop = props[Math.floor(rng() * props.length)];
          const value = makeConstraint();
          requirements.push({
            id: reqId,
            optionality: opt,
            facet: {
              type: 'property',
              propertySet: { type: 'simpleValue', value: 'Foo_Set' },
              baseName: { type: 'simpleValue', value: prop },
              ...(value ? { value } : {}),
              ...(dt ? { dataType: { type: 'simpleValue', value: dt } } : {}),
            },
          });
        }
        specs.push({
          id: specId,
          name: `Spec_${trial}_${i}`,
          ifcVersions: rng() < 0.8 ? ['IFC4'] : ['IFC2X3'],
          applicability: { facets: [{ type: 'entity', name: { type: 'simpleValue', value: ent } }] },
          requirements,
        });
      }
      const doc = studioDocumentFromIds({ info: { title: `Trial ${trial}` }, specifications: specs });
      const views = doc.ids.specifications.map((s, i) => specView(s, doc.nodes.specs[i], i));
      const actual = spec006.check(views, { ctx: lintCtx, doc });
      const expected = refSpec006(views);
      expect(actual, `trial ${trial}`).toEqual(expected);
      // Also verify end-to-end lintDocument owner attribution matches.
      const full = lintDocument(doc, lintCtx, { rules: ['IDSL-SPEC-006'] });
      expect(full.diagnostics.map((d) => ({ nodeId: d.nodeId, message: d.message }))).toEqual(expected);
    }
  });
});
