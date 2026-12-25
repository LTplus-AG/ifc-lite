/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structural-integrity checks and exact conflict-coverage indexing for
 * post-merge verification (`step-merge-verify.ts`).
 */

import { parseStepRecordSlots, refsInStepText, slotRefId, slotRefList } from './step-graph.js';
import type { MergeResolveStrategy } from './step-merge-copy.js';
import type { GitMergeConflictReport } from './step-merge-report.js';
import { scrubUnindexedRelSignature } from './step-merge-verify-hash.js';
import type { IndependentModelView, VerifyUnindexedRelRecord } from './step-merge-verify-model.js';

export interface MergeVerificationViolation {
  readonly code:
    | 'parse-error'
    | 'dangling-ref'
    | 'duplicate-guid'
    | 'invalid-relation'
    | 'orphan-feature'
    | 'orphan-element'
    | 'missing-entity-change'
    | 'missing-attribute-change'
    | 'missing-set-change'
    | 'missing-relation-change'
    | 'missing-list-order'
    | 'missing-rel-attr-change';
  readonly entityKey: string;
  readonly detail: string;
}

export interface ConflictCoverageIndex {
  readonly entities: Set<string>;
  readonly exactPairs: Set<string>;
  readonly classEntities: Set<string>;
  readonly exactModelKeys: Set<string>;
}

const FEATURE_TYPES = new Set(['IFCOPENINGELEMENT', 'IFCPROJECTIONELEMENT']);

/** Build exact conflict-coverage sets (no prefix matching that could hide unrelated attributes). */
export function buildConflictCoverage(list: readonly GitMergeConflictReport[]): ConflictCoverageIndex {
  const entities = new Set<string>();
  const exactPairs = new Set<string>();
  const classEntities = new Set<string>();
  const exactModelKeys = new Set<string>();
  for (const c of list) {
    if (!c.componentKey || c.kind === 'modify-vs-delete' || c.kind === 'delete-vs-modify') {
      entities.add(c.globalId);
      for (const sub of c.subtree ?? []) entities.add(sub);
    }
    if (c.componentKey) {
      exactPairs.add(`${c.globalId}\0${c.componentKey}`);
      exactModelKeys.add(c.componentKey);
      if (c.componentKey.startsWith('classification:')) classEntities.add(c.globalId);
    }
  }
  return { entities, exactPairs, classEntities, exactModelKeys };
}

/** Check exact conflict coverage for an entity component or model-level key. */
export function matchesConflictCoverage(
  cov: ConflictCoverageIndex,
  entityKey: string,
  hints: readonly string[],
  modelKeys: readonly string[] = [],
  matchClass = false,
): boolean {
  if (cov.entities.has(entityKey)) return true;
  if (matchClass && cov.classEntities.has(entityKey)) return true;
  for (const h of hints) if (cov.exactPairs.has(`${entityKey}\0${h}`)) return true;
  for (const mk of modelKeys) if (cov.exactModelKeys.has(mk)) return true;
  return false;
}

/** Verify referential, relation-slot, cardinality, and feature/element containment integrity. */
export function checkStructuralIntegrity(
  merged: IndependentModelView,
  ours: IndependentModelView,
  theirs: IndependentModelView,
  violations: MergeVerificationViolation[],
): void {
  if (merged.parsed.instances.size === 0) {
    violations.push({ code: 'parse-error', entityKey: 'IfcProject', detail: 'merged STEP contains zero entity records' });
    return;
  }
  const allowedDangling = ours.danglingRefs.size + theirs.danglingRefs.size;
  if (merged.danglingRefs.size > allowedDangling) {
    violations.push({
      code: 'dangling-ref',
      entityKey: 'IfcProject',
      detail: `merged STEP introduces dangling reference(s): ${[...merged.danglingRefs].slice(0, 5).map((r) => `#${r}`).join(', ')}`,
    });
  }
  for (const g of merged.duplicateGuids) {
    violations.push({ code: 'duplicate-guid', entityKey: g, detail: `duplicate entity GlobalId ${g} in merged STEP` });
  }

  for (const rec of merged.parsed.instances.values()) {
    if (!rec.type.startsWith('IFCREL')) continue;
    const slots = parseStepRecordSlots(rec);
    if (slots.length < 6) continue;
    const checkTarget = (slotIdx: number): void => {
      const id = slotRefId(slots[slotIdx]);
      const target = id !== null ? merged.parsed.instances.get(id) : undefined;
      if (id === null || !target || target.type.startsWith('IFCREL')) {
        violations.push({ code: 'invalid-relation', entityKey: `#${rec.id}`, detail: `${rec.type} #${rec.id} invalid target in slot ${slotIdx}` });
      }
    };
    const checkNonEmptyList = (slotIdx: number): void => {
      const ids = slotRefList(slots[slotIdx]);
      if (!ids || ids.length === 0 || ids.some((id) => !merged.parsed.instances.has(id))) {
        violations.push({ code: 'invalid-relation', entityKey: `#${rec.id}`, detail: `${rec.type} #${rec.id} invalid list in slot ${slotIdx}` });
      }
    };
    if (rec.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') { checkNonEmptyList(4); checkTarget(5); }
    else if (rec.type === 'IFCRELAGGREGATES' || rec.type === 'IFCRELNESTS') { checkTarget(4); checkNonEmptyList(5); }
    else if (rec.type === 'IFCRELDEFINESBYTYPE' || rec.type === 'IFCRELASSOCIATESMATERIAL' || rec.type === 'IFCRELASSOCIATESCLASSIFICATION') {
      checkNonEmptyList(4); checkTarget(5);
    } else if (rec.type === 'IFCRELVOIDSELEMENT' || rec.type === 'IFCRELPROJECTSELEMENT' || rec.type === 'IFCRELFILLSELEMENT') {
      checkTarget(4); checkTarget(5);
    }
  }

  const checkUniqueParent = (
    key: string,
    entType: string,
    roleLabel: string,
    mMap: ReadonlyMap<string, string[]>,
    oMap: ReadonlyMap<string, string[]>,
    tMap: ReadonlyMap<string, string[]>,
  ): void => {
    const mergedParents = new Set(mMap.get(key) ?? []);
    if (mergedParents.size <= 1) return;
    const oursMax = new Set(oMap.get(key) ?? []).size;
    const theirsMax = new Set(tMap.get(key) ?? []).size;
    if (oursMax <= 1 && theirsMax <= 1) {
      violations.push({
        code: 'invalid-relation',
        entityKey: key,
        detail: `${entType} ${key} has ${mergedParents.size} ${roleLabel} (${[...mergedParents].join(', ')})`,
      });
    }
  };

  for (const [key, ent] of merged.entities) {
    checkUniqueParent(key, ent.type, 'spatial containers', merged.containedInAll, ours.containedInAll, theirs.containedInAll);
    checkUniqueParent(key, ent.type, 'type assignments', merged.typeOfAll, ours.typeOfAll, theirs.typeOfAll);
    checkUniqueParent(key, ent.type, 'aggregating parents', merged.aggregatedByAll, ours.aggregatedByAll, theirs.aggregatedByAll);
    checkUniqueParent(key, ent.type, 'nesting parents', merged.nestedInAll, ours.nestedInAll, theirs.nestedInAll);
    if (FEATURE_TYPES.has(ent.type)) {
      const hadHostInOurs = ours.voidsHost.has(key) || ours.projectsHost.has(key);
      const hasHostNow = merged.voidsHost.has(key) || merged.projectsHost.has(key);
      if (!hasHostNow && (hadHostInOurs || !ours.entities.has(key))) {
        violations.push({ code: 'orphan-feature', entityKey: key, detail: `${ent.type} ${key} has no host relation in merged STEP` });
      }
    }
    if (!ours.entities.has(key) && theirs.entities.has(key)) {
      const hadParentInTheirs = theirs.containedIn.has(key) || theirs.aggregatedBy.has(key) || theirs.nestedIn.has(key);
      const hasParentNow = merged.containedIn.has(key) || merged.aggregatedBy.has(key) || merged.nestedIn.has(key);
      if (hadParentInTheirs && !hasParentNow) {
        violations.push({ code: 'orphan-element', entityKey: key, detail: `added ${ent.type} ${key} lost its spatial parent in merged STEP` });
      }
    }
  }
}

function sigMultiset(recs: readonly VerifyUnindexedRelRecord[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of recs) m.set(r.sig, (m.get(r.sig) ?? 0) + 1);
  return m;
}

function multisetsEqual(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

function groupMembersOf(recs: readonly VerifyUnindexedRelRecord[], view: IndependentModelView): Set<string> {
  const out = new Set<string>();
  for (const r of recs) {
    const slots = parseStepRecordSlots(r.record);
    for (const id of slotRefList(slots[4] ?? '') ?? []) {
      const k = view.keyById.get(id);
      if (k !== undefined) out.add(k);
    }
  }
  return out;
}

function referencedEntityKeysIn(recs: readonly VerifyUnindexedRelRecord[], view: IndependentModelView): Set<string> {
  const out = new Set<string>();
  for (const r of recs) {
    const slots = parseStepRecordSlots(r.record);
    for (let i = 2; i < slots.length; i++) {
      for (const id of refsInStepText(slots[i])) {
        const k = view.keyById.get(id);
        if (k !== undefined) out.add(k);
      }
    }
  }
  return out;
}

/**
 * Independent per-anchor multiset audit of unindexed `IFCREL*` records (`I1`,
 * `I2`, `I4`, `I5`, `I6`, `V4`, `V6`, `x1–x10`, `y1–y8`, `z1–z4`).
 * Compares each `(relType, anchor)` unit directly (or per content signature for
 * unanchored records) without relying on relation `GlobalId` matching.
 */
export function verifyUnindexedRelTypes(
  base: IndependentModelView,
  ours: IndependentModelView,
  theirs: IndependentModelView,
  merged: IndependentModelView,
  unresolved: ConflictCoverageIndex,
  resolved: ConflictCoverageIndex,
  resolve: MergeResolveStrategy | undefined,
  violations: MergeVerificationViolation[],
): void {
  const survivingEntityKeys = new Set<string>(merged.entities.keys());
  const allTypes = new Set([
    ...base.unindexedRelsByType.keys(),
    ...ours.unindexedRelsByType.keys(),
    ...theirs.unindexedRelsByType.keys(),
    ...merged.unindexedRelsByType.keys(),
  ]);
  const groupByUnit = (list: readonly VerifyUnindexedRelRecord[]) => {
    const map = new Map<string, VerifyUnindexedRelRecord[]>();
    for (const r of list) {
      const uk = r.identityKey !== null ? `a:${r.identityKey}` : `s:${r.sig}`;
      const arr = map.get(uk);
      if (arr) arr.push(r);
      else map.set(uk, [r]);
    }
    return map;
  };
  const bump = (map: Map<string, number>, sig: string | undefined) => {
    if (sig !== undefined) map.set(sig, (map.get(sig) ?? 0) + 1);
  };

  for (const relType of allTypes) {
    const bByU = groupByUnit(base.unindexedRelsByType.get(relType) ?? []);
    const oByU = groupByUnit(ours.unindexedRelsByType.get(relType) ?? []);
    const tByU = groupByUnit(theirs.unindexedRelsByType.get(relType) ?? []);
    const mByU = groupByUnit(merged.unindexedRelsByType.get(relType) ?? []);

    for (const uk of new Set([...bByU.keys(), ...oByU.keys(), ...tByU.keys(), ...mByU.keys()])) {
      const [bRecs, oRecs, tRecs, mRecs] = [bByU.get(uk) ?? [], oByU.get(uk) ?? [], tByU.get(uk) ?? [], mByU.get(uk) ?? []];
      const [bS, oS, tS, mS] = [sigMultiset(bRecs), sigMultiset(oRecs), sigMultiset(tRecs), sigMultiset(mRecs)];
      const [oEqB, tEqB, oEqT] = [multisetsEqual(oS, bS), multisetsEqual(tS, bS), multisetsEqual(oS, tS)];

      const guids = [...new Set([...bRecs, ...oRecs, ...tRecs].map((r) => r.guid).filter((g): g is string => Boolean(g)))];
      const hasNullGuid = [...bRecs, ...oRecs, ...tRecs].some((r) => !r.guid);
      const anchorKeys = [...guids.map((g) => `rel:${relType}:${g}`), ...(hasNullGuid ? [`rel:${relType}`] : [])];
      const hasUnresolved = matchesConflictCoverage(unresolved, relType, [], anchorKeys);
      const hasResolved = matchesConflictCoverage(resolved, relType, [], anchorKeys);

      // Guard for resolved `--resolve ours` group conflicts (`I5`/`I6`).
      if (relType === 'IFCRELASSIGNSTOGROUP' && resolve === 'ours' && hasResolved) {
        const bMem = groupMembersOf(bRecs, base);
        const oMem = groupMembersOf(oRecs, ours);
        const mMem = groupMembersOf(mRecs, merged);
        for (const mem of bMem) {
          if (!oMem.has(mem) && mMem.has(mem)) {
            violations.push({
              code: 'missing-relation-change',
              entityKey: mem,
              detail: `--resolve ours resurrected group member ${mem} removed by ours`,
            });
          }
        }
      }

      const oursRefs = referencedEntityKeysIn(oRecs, ours);
      const oursHitsTheirsDelete = [...oursRefs].some((k) => base.entities.has(k) && !theirs.entities.has(k));
      const theirsRefs = referencedEntityKeysIn(tRecs, theirs);
      const theirsRefsUnavailable = [...theirsRefs].some(
        (k) => (base.entities.has(k) && (!ours.entities.has(k) || !theirs.entities.has(k))) || (!ours.entities.has(k) && !survivingEntityKeys.has(k)),
      );

      let expected: Map<string, number>;
      if (oEqB && tEqB) {
        expected = bS;
      } else if (!oEqB && tEqB && !oursHitsTheirsDelete) {
        expected = oS;
      } else if (oEqB && !tEqB && !theirsRefsUnavailable) {
        expected = tS;
      } else if (!oEqB && oEqT && !oursHitsTheirsDelete) {
        expected = oS;
      } else if (hasUnresolved) {
        expected = oS;
      } else if (hasResolved) {
        if (resolve === 'theirs') {
          if (tRecs.length === 0 && oRecs.length > 0 && oursHitsTheirsDelete) {
            expected = new Map<string, number>();
            for (const r of oRecs) bump(expected, scrubUnindexedRelSignature(r.record, ours.hashCtx, survivingEntityKeys));
          } else {
            expected = tS;
          }
        } else {
          expected = oS;
        }
      } else {
        violations.push({
          code: 'missing-relation-change',
          entityKey: relType,
          detail: `unreported concurrent edit on ${relType} (${uk.slice(0, 48)})`,
        });
        continue;
      }

      if (!multisetsEqual(mS, expected)) {
        for (const sig of new Set([...expected.keys(), ...mS.keys()])) {
          const exp = expected.get(sig) ?? 0;
          const act = mS.get(sig) ?? 0;
          if (act !== exp) {
            violations.push({
              code: 'missing-relation-change',
              entityKey: relType,
              detail: `${relType} content count mismatch for ${sig.slice(0, 96)} (expected ${exp}, got ${act})`,
            });
          }
        }
      }
    }
  }
}
