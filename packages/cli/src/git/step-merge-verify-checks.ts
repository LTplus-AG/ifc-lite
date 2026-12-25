/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structural-integrity checks and exact conflict-coverage indexing for
 * post-merge verification (`step-merge-verify.ts`).
 */

import { parseStepRecordSlots, slotRefId, slotRefList } from './step-graph.js';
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

function uniqueByGuid(recs: readonly VerifyUnindexedRelRecord[]): Map<string, VerifyUnindexedRelRecord> | null {
  const map = new Map<string, VerifyUnindexedRelRecord>();
  for (const r of recs) {
    if (!r.guid || map.has(r.guid)) return null;
    map.set(r.guid, r);
  }
  return map;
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

/**
 * Independent per-anchor multiset audit of unindexed `IFCREL*` records (`I1`,
 * `I2`, `I4`, `I5`, `V4`, `V6`, `x1–x10`, `y1–y8`). Does not duplicate the
 * planner's matching passes: compares each anchor's content set directly
 * against ours, theirs, or a pure stable-GlobalId per-record merge.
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
  const groupByAnchor = (list: readonly VerifyUnindexedRelRecord[]) => {
    const map = new Map<string, VerifyUnindexedRelRecord[]>();
    for (const r of list) {
      const ak = r.identityKey ?? '__none__';
      const arr = map.get(ak);
      if (arr) arr.push(r);
      else map.set(ak, [r]);
    }
    return map;
  };
  const bump = (map: Map<string, number>, sig: string | undefined) => {
    if (sig !== undefined) map.set(sig, (map.get(sig) ?? 0) + 1);
  };

  for (const relType of allTypes) {
    const bByA = groupByAnchor(base.unindexedRelsByType.get(relType) ?? []);
    const oByA = groupByAnchor(ours.unindexedRelsByType.get(relType) ?? []);
    const tByA = groupByAnchor(theirs.unindexedRelsByType.get(relType) ?? []);
    const mByA = groupByAnchor(merged.unindexedRelsByType.get(relType) ?? []);

    for (const ak of new Set([...bByA.keys(), ...oByA.keys(), ...tByA.keys(), ...mByA.keys()])) {
      const [bRecs, oRecs, tRecs, mRecs] = [bByA.get(ak) ?? [], oByA.get(ak) ?? [], tByA.get(ak) ?? [], mByA.get(ak) ?? []];
      const [bS, oS, tS, mS] = [sigMultiset(bRecs), sigMultiset(oRecs), sigMultiset(tRecs), sigMultiset(mRecs)];

      // Explicit invariant (`I5`): if ours removed a group member and `--resolve ours` is used, it must not reappear.
      if (relType === 'IFCRELASSIGNSTOGROUP' && resolve === 'ours') {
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

      // Pure stable-GlobalId per-record merge (only when neither side replaced base GUIDs with new ones).
      const [bG, oG, tG] = [uniqueByGuid(bRecs), uniqueByGuid(oRecs), uniqueByGuid(tRecs)];
      const hasReplacement = (side: Map<string, VerifyUnindexedRelRecord> | null, bMap: Map<string, VerifyUnindexedRelRecord> | null): boolean => {
        if (!side || !bMap) return true;
        let hasNew = false;
        let hasDropped = false;
        for (const g of side.keys()) if (!bMap.has(g)) hasNew = true;
        for (const g of bMap.keys()) if (!side.has(g)) hasDropped = true;
        return hasNew && hasDropped;
      };
      const bothAddedNew = bG && oG && tG
        && [...oG.keys()].some((g) => !bG.has(g))
        && [...tG.keys()].some((g) => !bG.has(g));
      if (bG && oG && tG && !hasReplacement(oG, bG) && !hasReplacement(tG, bG) && !bothAddedNew) {
        const expected = new Map<string, number>();
        let validPerGuid = true;
        for (const g of new Set([...bG.keys(), ...oG.keys(), ...tG.keys()])) {
          const [br, or, tr] = [bG.get(g), oG.get(g), tG.get(g)];
          const mk = [`rel:${relType}:${g}`];
          if (matchesConflictCoverage(unresolved, relType, [], mk)) { bump(expected, or?.sig); continue; }
          if (matchesConflictCoverage(resolved, relType, [], mk)) {
            if (resolve === 'theirs') {
              bump(expected, tr ? tr.sig : (or ? scrubUnindexedRelSignature(or.record, ours.hashCtx, survivingEntityKeys) : undefined));
            } else bump(expected, or?.sig);
            continue;
          }
          const [bs, os, ts] = [br?.sig, or?.sig, tr?.sig];
          if (os === bs && ts === bs) bump(expected, bs);
          else if (os !== bs && ts === bs) bump(expected, os);
          else if (ts !== bs && os === bs) bump(expected, ts);
          else if (os !== bs && os === ts) bump(expected, os);
          else { validPerGuid = false; break; }
        }
        if (validPerGuid && multisetsEqual(mS, expected)) continue;
      }

      // Per-anchor set check: result must equal ours, theirs, or scrubbed ours on `--resolve theirs` deletion.
      const guids = [...new Set([...bRecs, ...oRecs, ...tRecs].map((r) => r.guid).filter((g): g is string => Boolean(g)))];
      const hasNullGuid = [...bRecs, ...oRecs, ...tRecs].some((r) => !r.guid);
      const anchorKeys = [...guids.map((g) => `rel:${relType}:${g}`), ...(hasNullGuid ? [`rel:${relType}`] : [])];
      const hasUnresolved = matchesConflictCoverage(unresolved, relType, [], anchorKeys);
      const hasResolved = matchesConflictCoverage(resolved, relType, [], anchorKeys);

      let expected: Map<string, number>;
      if (hasUnresolved) {
        expected = oS;
      } else if (hasResolved) {
        if (resolve === 'theirs') {
          if (tRecs.length === 0 && oRecs.length > 0) {
            expected = new Map<string, number>();
            for (const r of oRecs) bump(expected, scrubUnindexedRelSignature(r.record, ours.hashCtx, survivingEntityKeys));
          } else {
            expected = tS;
          }
        } else {
          expected = oS;
        }
      } else if (multisetsEqual(oS, bS) && multisetsEqual(tS, bS)) {
        expected = bS;
      } else if (!multisetsEqual(oS, bS) && multisetsEqual(tS, bS)) {
        expected = oS;
      } else if (multisetsEqual(oS, bS) && !multisetsEqual(tS, bS)) {
        expected = tS;
      } else if (multisetsEqual(oS, tS)) {
        expected = oS;
      } else {
        violations.push({
          code: 'missing-relation-change',
          entityKey: relType,
          detail: `unreported concurrent edit on ${relType} (${ak.slice(0, 48)})`,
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
