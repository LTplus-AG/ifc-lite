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

interface VerifyRelSlot {
  b?: VerifyUnindexedRelRecord;
  o?: VerifyUnindexedRelRecord;
  t?: VerifyUnindexedRelRecord;
  ambiguous?: boolean;
  ambiguousOurs?: VerifyUnindexedRelRecord[];
}

function matchVerifyRelSlots(
  bList: readonly VerifyUnindexedRelRecord[],
  oList: readonly VerifyUnindexedRelRecord[],
  tList: readonly VerifyUnindexedRelRecord[],
): VerifyRelSlot[] {
  const slots: VerifyRelSlot[] = [];
  const [usedB, usedO, usedT] = [new Set<number>(), new Set<number>(), new Set<number>()];
  const grp = (list: readonly VerifyUnindexedRelRecord[], used: ReadonlySet<number>, fn: (e: VerifyUnindexedRelRecord) => string | null) => {
    const m = new Map<string, number[]>();
    for (let i = 0; i < list.length; i++) {
      if (used.has(i)) continue;
      const k = fn(list[i]);
      if (k === null) continue;
      const arr = m.get(k);
      if (arr) arr.push(i);
      else m.set(k, [i]);
    }
    return m;
  };

  // Pass 1: unique GlobalId across sides.
  const [bG, oG, tG] = [grp(bList, usedB, (e) => e.guid), grp(oList, usedO, (e) => e.guid), grp(tList, usedT, (e) => e.guid)];
  for (const g of new Set([...bG.keys(), ...oG.keys(), ...tG.keys()])) {
    const [bi, oi, ti] = [bG.get(g) ?? [], oG.get(g) ?? [], tG.get(g) ?? []];
    if (bi.length <= 1 && oi.length <= 1 && ti.length <= 1 && bi.length + oi.length + ti.length >= 2) {
      const slot: VerifyRelSlot = {};
      if (bi[0] !== undefined) { slot.b = bList[bi[0]]; usedB.add(bi[0]); }
      if (oi[0] !== undefined) { slot.o = oList[oi[0]]; usedO.add(oi[0]); }
      if (ti[0] !== undefined) { slot.t = tList[ti[0]]; usedT.add(ti[0]); }
      slots.push(slot);
    }
  }

  const attach = (fn: (e: VerifyUnindexedRelRecord) => string | null, uniqueOnly: boolean) => {
    const openO = new Map<string, number[]>();
    const openT = new Map<string, number[]>();
    for (let i = 0; i < slots.length; i++) {
      const b = slots[i].b;
      if (!b) continue;
      const k = fn(b);
      if (k === null) continue;
      if (!slots[i].o) { const a = openO.get(k); if (a) a.push(i); else openO.set(k, [i]); }
      if (!slots[i].t) { const a = openT.get(k); if (a) a.push(i); else openT.set(k, [i]); }
    }
    const run = (list: readonly VerifyUnindexedRelRecord[], used: Set<number>, open: Map<string, number[]>, side: 'o' | 't') => {
      for (const [k, indices] of grp(list, used, fn)) {
        const targets = open.get(k);
        if (!targets || targets.length === 0) continue;
        if (uniqueOnly && (indices.length !== 1 || targets.length !== 1)) continue;
        for (let i = 0; i < Math.min(indices.length, targets.length); i++) {
          slots[targets[i]][side] = list[indices[i]];
          used.add(indices[i]);
        }
      }
    };
    run(oList, usedO, openO, 'o');
    run(tList, usedT, openT, 't');
  };

  // Pass 2: exact content signature without GlobalId.
  attach((e) => e.sig, false);
  const [bS, oS, tS] = [grp(bList, usedB, (e) => e.sig), grp(oList, usedO, (e) => e.sig), grp(tList, usedT, (e) => e.sig)];
  for (const sig of new Set([...bS.keys(), ...oS.keys(), ...tS.keys()])) {
    const [bi, oi, ti] = [bS.get(sig) ?? [], oS.get(sig) ?? [], tS.get(sig) ?? []];
    for (let i = 0; ; i++) {
      if ((i < bi.length ? 1 : 0) + (i < oi.length ? 1 : 0) + (i < ti.length ? 1 : 0) < 2) break;
      const slot: VerifyRelSlot = {};
      if (i < bi.length) { slot.b = bList[bi[i]]; usedB.add(bi[i]); }
      if (i < oi.length) { slot.o = oList[oi[i]]; usedO.add(oi[i]); }
      if (i < ti.length) { slot.t = tList[ti[i]]; usedT.add(ti[i]); }
      slots.push(slot);
    }
  }

  // Pass 3: unique semantic anchor without GlobalId.
  attach((e) => e.identityKey, true);
  const [bI, oI, tI] = [grp(bList, usedB, (e) => e.identityKey), grp(oList, usedO, (e) => e.identityKey), grp(tList, usedT, (e) => e.identityKey)];
  for (const ik of new Set([...bI.keys(), ...oI.keys(), ...tI.keys()])) {
    const [bi, oi, ti] = [bI.get(ik) ?? [], oI.get(ik) ?? [], tI.get(ik) ?? []];
    if ((bi.length > 0 ? 1 : 0) + (oi.length > 0 ? 1 : 0) + (ti.length > 0 ? 1 : 0) < 2) continue;
    if (bi.length <= 1 && oi.length <= 1 && ti.length <= 1) {
      const slot: VerifyRelSlot = {};
      if (bi[0] !== undefined) { slot.b = bList[bi[0]]; usedB.add(bi[0]); }
      if (oi[0] !== undefined) { slot.o = oList[oi[0]]; usedO.add(oi[0]); }
      if (ti[0] !== undefined) { slot.t = tList[ti[0]]; usedT.add(ti[0]); }
      slots.push(slot);
    } else {
      for (const idx of bi) usedB.add(idx);
      for (const idx of oi) usedO.add(idx);
      for (const idx of ti) usedT.add(idx);
      slots.push({ ambiguous: true, ambiguousOurs: oi.map((idx) => oList[idx]) });
    }
  }

  for (let i = 0; i < bList.length; i++) if (!usedB.has(i)) slots.push({ b: bList[i] });
  for (let i = 0; i < oList.length; i++) if (!usedO.has(i)) slots.push({ o: oList[i] });
  for (let i = 0; i < tList.length; i++) if (!usedT.has(i)) slots.push({ t: tList[i] });
  return slots;
}

/**
 * Independent GlobalId-free content-multiset audit of unindexed `IFCREL*`
 * records per type (`I1`, `I2`, `I4`, `V4`, `V6`, `x1–x10`).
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
  const bump = (map: Map<string, number>, sig: string | undefined) => {
    if (sig !== undefined) map.set(sig, (map.get(sig) ?? 0) + 1);
  };

  for (const relType of allTypes) {
    const slots = matchVerifyRelSlots(
      base.unindexedRelsByType.get(relType) ?? [],
      ours.unindexedRelsByType.get(relType) ?? [],
      theirs.unindexedRelsByType.get(relType) ?? [],
    );
    const expectedSigs = new Map<string, number>();

    for (const slot of slots) {
      const guidKeys = [...new Set([slot.o?.guid, slot.t?.guid, slot.b?.guid].filter((g): g is string => Boolean(g)))].map((g) => `rel:${relType}:${g}`);
      const modelKeys = guidKeys.length > 0 ? guidKeys : [`rel:${relType}`];
      if (slot.ambiguous) {
        if (!matchesConflictCoverage(unresolved, relType, [], [`rel:${relType}`])) {
          violations.push({ code: 'missing-relation-change', entityKey: relType, detail: `unreported ambiguous ${relType} conflict` });
        } else {
          for (const rec of slot.ambiguousOurs ?? []) bump(expectedSigs, rec.sig);
        }
        continue;
      }
      if (matchesConflictCoverage(unresolved, relType, [], modelKeys)) {
        bump(expectedSigs, slot.o?.sig);
        continue;
      }
      if (matchesConflictCoverage(resolved, relType, [], modelKeys)) {
        if (resolve === 'theirs') {
          if (!slot.t && slot.o) bump(expectedSigs, scrubUnindexedRelSignature(slot.o.record, ours.hashCtx, survivingEntityKeys));
          else bump(expectedSigs, slot.t?.sig);
        } else {
          bump(expectedSigs, slot.o?.sig);
        }
        continue;
      }
      const [bS, oS, tS] = [slot.b?.sig, slot.o?.sig, slot.t?.sig];
      if (oS === bS && tS === bS) bump(expectedSigs, bS);
      else if (oS !== bS && tS === bS) bump(expectedSigs, oS);
      else if (tS !== bS && oS === bS) bump(expectedSigs, tS);
      else if (oS !== bS && oS === tS) bump(expectedSigs, oS);
      else if (resolve === 'ours') bump(expectedSigs, oS);
      else if (resolve === 'theirs') bump(expectedSigs, tS);
      else {
        violations.push({
          code: 'missing-relation-change',
          entityKey: relType,
          detail: `unreported concurrent edit on ${modelKeys[1] ?? relType}`,
        });
      }
    }

    const actualSigs = new Map<string, number>();
    for (const rec of merged.unindexedRelsByType.get(relType) ?? []) bump(actualSigs, rec.sig);

    for (const sig of new Set([...expectedSigs.keys(), ...actualSigs.keys()])) {
      const exp = expectedSigs.get(sig) ?? 0;
      const act = actualSigs.get(sig) ?? 0;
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
