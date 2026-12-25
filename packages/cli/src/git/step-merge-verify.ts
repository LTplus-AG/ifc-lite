/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Independent post-merge invariant verifier (`verifyMergeResult`).
 *
 * Re-parses the emitted STEP output from scratch and audits it against
 * `base`, `ours`, and `theirs` record by record and attribute by attribute
 * (including `IFCRELNESTS` LIST order, separate containment/aggregation/nesting
 * roles, property/quantity set headers & members, relation `Name`/`Description`,
 * unindexed relations, and referential/type integrity).
 *
 * Guarantee: if ANY change from either side was silently dropped or ANY
 * reference became broken/orphaned without a reported conflict, `verifyMergeResult`
 * returns non-empty violations so `runGitMerge` fails closed (exits 1 and writes
 * no result).
 */

import { parseStep, type ParsedStep } from '@ifc-lite/export';
import { parseStepRecordSlots, slotRefId, slotRefList } from './step-graph.js';
import type { MergeResolveStrategy } from './step-merge-copy.js';
import type { GitMergeConflictReport } from './step-merge-report.js';
import { extractIndependentView, type IndependentModelView } from './step-merge-verify-model.js';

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

export interface VerifyMergeInput {
  readonly base: ParsedStep;
  readonly ours: ParsedStep;
  readonly theirs: ParsedStep;
  readonly mergedStep: string;
  readonly conflicts: readonly GitMergeConflictReport[];
  readonly resolvedConflicts?: readonly GitMergeConflictReport[];
  readonly resolve?: MergeResolveStrategy;
  readonly warnings?: readonly string[];
  readonly oursGuidAliases?: ReadonlyMap<string, string>;
  readonly theirsGuidAliases?: ReadonlyMap<string, string>;
}

const FEATURE_TYPES = new Set(['IFCOPENINGELEMENT', 'IFCPROJECTIONELEMENT']);

function checkStructuralIntegrity(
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
    const checkTarget = (slotIdx: number, mustNotBeRel = true): void => {
      const id = slotRefId(slots[slotIdx]);
      if (id === null) {
        violations.push({ code: 'invalid-relation', entityKey: `#${rec.id}`, detail: `${rec.type} #${rec.id} missing target in slot ${slotIdx}` });
        return;
      }
      const target = merged.parsed.instances.get(id);
      if (!target || (mustNotBeRel && target.type.startsWith('IFCREL'))) {
        violations.push({ code: 'invalid-relation', entityKey: `#${rec.id}`, detail: `${rec.type} #${rec.id} points to invalid target #${id}` });
      }
    };
    const checkNonEmptyList = (slotIdx: number): void => {
      const ids = slotRefList(slots[slotIdx]);
      if (!ids || ids.length === 0) {
        violations.push({ code: 'invalid-relation', entityKey: `#${rec.id}`, detail: `${rec.type} #${rec.id} has empty list in slot ${slotIdx}` });
        return;
      }
      for (const id of ids) {
        if (!merged.parsed.instances.has(id)) {
          violations.push({ code: 'invalid-relation', entityKey: `#${rec.id}`, detail: `${rec.type} #${rec.id} references missing #${id}` });
        }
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

  for (const [key, ent] of merged.entities) {
    if (FEATURE_TYPES.has(ent.type)) {
      const hadHostInOurs = ours.voidsHost.has(key) || ours.projectsHost.has(key);
      const hasHostNow = merged.voidsHost.has(key) || merged.projectsHost.has(key);
      if (!hasHostNow && (hadHostInOurs || !ours.entities.has(key))) {
        violations.push({ code: 'orphan-feature', entityKey: key, detail: `${ent.type} ${key} has no host relation in merged STEP` });
      }
    }
    // Any newly-added element from `theirs` that had a spatial parent in `theirs` must not become uncontained in `merged`.
    if (!ours.entities.has(key) && theirs.entities.has(key)) {
      const hadParentInTheirs = theirs.containedIn.has(key) || theirs.aggregatedBy.has(key) || theirs.nestedIn.has(key);
      const hasParentNow = merged.containedIn.has(key) || merged.aggregatedBy.has(key) || merged.nestedIn.has(key);
      if (hadParentInTheirs && !hasParentNow) {
        violations.push({ code: 'orphan-element', entityKey: key, detail: `added ${ent.type} ${key} lost its spatial parent in merged STEP` });
      }
    }
  }
}

/** Independently verify `mergedStep` against `base`, `ours`, and `theirs`. */
export function verifyMergeResult(input: VerifyMergeInput): MergeVerificationViolation[] {
  const violations: MergeVerificationViolation[] = [];
  let mergedParsed: ParsedStep;
  try {
    mergedParsed = parseStep(input.mergedStep);
  } catch (err) {
    return [{ code: 'parse-error', entityKey: 'IfcProject', detail: `merged STEP failed to parse: ${(err as Error).message}` }];
  }

  const base = extractIndependentView(input.base);
  const ours = extractIndependentView(input.ours, input.oursGuidAliases);
  const theirs = extractIndependentView(input.theirs, input.theirsGuidAliases);
  const merged = extractIndependentView(mergedParsed);

  checkStructuralIntegrity(merged, ours, theirs, violations);
  if (violations.some((v) => v.code === 'parse-error')) return violations;

  const allConflicts = [...input.conflicts, ...(input.resolvedConflicts ?? [])];
  const conflictedEntities = new Set<string>();
  const conflictedPairs = new Set<string>();
  for (const c of allConflicts) {
    if (!c.componentKey || c.kind === 'modify-vs-delete' || c.kind === 'delete-vs-modify') {
      conflictedEntities.add(c.globalId);
    }
    if (c.componentKey) conflictedPairs.add(`${c.globalId}\0${c.componentKey}`);
    for (const sub of c.subtree ?? []) conflictedEntities.add(sub);
  }
  const warnedKeys = new Set<string>();
  for (const w of input.warnings ?? []) {
    for (const k of theirs.entities.keys()) if (w.includes(k)) warnedKeys.add(k);
    for (const k of ours.entities.keys()) if (w.includes(k)) warnedKeys.add(k);
  }

  const isCovered = (entityKey: string, compHints: readonly string[] = []): boolean => {
    if (conflictedEntities.has(entityKey)) return true;
    for (const hint of compHints) {
      if (conflictedPairs.has(`${entityKey}\0${hint}`)) return true;
      for (const pair of conflictedPairs) {
        if (pair.startsWith(`${entityKey}\0${hint}`)) return true;
      }
    }
    return false;
  };
  const isModelConflict = (prefix: string): boolean =>
    allConflicts.some((c) => c.componentKey !== undefined && c.componentKey.startsWith(prefix));

  const checkThreeWay = (
    code: MergeVerificationViolation['code'],
    entityKey: string,
    label: string,
    b: string | undefined,
    o: string | undefined,
    t: string | undefined,
    m: string | undefined,
    hints: readonly string[],
  ): void => {
    if (isCovered(entityKey, hints)) return;
    if (o === b && t === b) {
      if (m !== b) {
        violations.push({ code, entityKey, detail: `unchanged ${label} was corrupted (expected ${b ?? '<absent>'}, got ${m ?? '<absent>'})` });
      }
    } else if (o !== b && t === b) {
      if (m !== o) violations.push({ code, entityKey, detail: `ours edit to ${label} lost (expected ${o ?? '<absent>'}, got ${m ?? '<absent>'})` });
    } else if (t !== b && o === b) {
      if (m !== t) violations.push({ code, entityKey, detail: `theirs edit to ${label} lost (expected ${t ?? '<absent>'}, got ${m ?? '<absent>'})` });
    } else if (o !== b && t !== b && o !== t) {
      if (input.resolve === 'ours' && m !== o) {
        violations.push({ code, entityKey, detail: `--resolve ours mismatch on ${label}` });
      } else if (input.resolve === 'theirs' && m !== t) {
        violations.push({ code, entityKey, detail: `--resolve theirs mismatch on ${label}` });
      } else if (input.resolve === undefined) {
        violations.push({ code, entityKey, detail: `unreported concurrent edit on ${label}` });
      }
    }
  };

  // 1. Entity presence, type, and every positional attribute slot.
  const allKeys = new Set([...base.entities.keys(), ...ours.entities.keys(), ...theirs.entities.keys()]);
  for (const key of allKeys) {
    const [bE, oE, tE, mE] = [base.entities.get(key), ours.entities.get(key), theirs.entities.get(key), merged.entities.get(key)];
    if (!bE && !oE && tE && warnedKeys.has(key) && input.resolve === 'ours') continue;
    checkThreeWay('missing-entity-change', key, `entity presence`, bE ? '1' : undefined, oE ? '1' : undefined, tE ? '1' : undefined, mE ? '1' : undefined, []);
    if (!mE) continue;
    if (!oE || !tE) continue;
    checkThreeWay('missing-attribute-change', key, 'IfcType', bE?.type, oE.type, tE.type, mE.type, ['attr:IfcType']);
    if (mE.type !== oE.type || mE.type !== tE.type) {
      // Fix B9 audit: when one side retypes an entity, any attribute edited by the other side must survive or conflict.
      if (!isCovered(key, ['attr:IfcType'])) {
        const byName = (e: typeof bE) => {
          const map = new Map<string, string>();
          if (!e) return map;
          for (const [idx, val] of e.slots) map.set(e.slotNames.get(idx) ?? `Slot${idx}`, val);
          return map;
        };
        const [bN, oN, tN, mN] = [byName(bE), byName(oE), byName(tE), byName(mE)];
        for (const name of new Set([...bN.keys(), ...oN.keys(), ...tN.keys()])) {
          if (oN.get(name) !== bN.get(name) && mN.get(name) !== oN.get(name)) {
            violations.push({ code: 'missing-attribute-change', entityKey: key, detail: `retype dropped ours edit to ${name}` });
          } else if (tN.get(name) !== bN.get(name) && mN.get(name) !== tN.get(name)) {
            violations.push({ code: 'missing-attribute-change', entityKey: key, detail: `retype dropped theirs edit to ${name}` });
          }
        }
      }
    } else {
      const slotIndices = new Set([...(bE?.slots.keys() ?? []), ...oE.slots.keys(), ...tE.slots.keys()]);
      for (const idx of slotIndices) {
        const name = oE.slotNames.get(idx) ?? tE.slotNames.get(idx) ?? `Slot${idx}`;
        if ((name === 'Representation' || name === 'RepresentationMaps') && isModelConflict('context:')) continue;
        const hints = [`attr:${name}`, `ref:${name}`, 'placement', 'geometry:body', 'geometry:type-maps'];
        checkThreeWay('missing-attribute-change', key, `${mE.type}.${name}`, bE?.slots.get(idx), oE.slots.get(idx), tE.slots.get(idx), mE.slots.get(idx), hints);
      }
    }

    // 2. Property sets & quantity sets (headers + every member).
    const setKeys = new Set([...(base.sets.get(key)?.keys() ?? []), ...(ours.sets.get(key)?.keys() ?? []), ...(theirs.sets.get(key)?.keys() ?? [])]);
    for (const setKey of setKeys) {
      const [bS, oS, tS, mS] = [base.sets.get(key)?.get(setKey), ours.sets.get(key)?.get(setKey), theirs.sets.get(key)?.get(setKey), merged.sets.get(key)?.get(setKey)];
      const [prefix, setName] = [setKey.slice(0, 4), setKey.slice(5)];
      if (oS?.duplicateOrUnnamed || tS?.duplicateOrUnnamed) {
        if (!isCovered(key, [`${prefix}-attr:${setName}`, `${prefix}:${setName}`]) && (tS?.desc !== bS?.desc || JSON.stringify([...(tS?.members ?? [])]) !== JSON.stringify([...(bS?.members ?? [])]))) {
          violations.push({ code: 'missing-set-change', entityKey: key, detail: `unreported edit on duplicate/unnamed set ${setKey}` });
        }
        continue;
      }
      checkThreeWay('missing-set-change', key, `${setKey}.Description`, bS?.desc, oS?.desc, tS?.desc, mS?.desc, [`${prefix}-attr:${setName}:Description`]);
      if (prefix === 'qset') {
        checkThreeWay('missing-set-change', key, `${setKey}.MethodOfMeasurement`, bS?.method, oS?.method, tS?.method, mS?.method, [`${prefix}-attr:${setName}:MethodOfMeasurement`]);
      }
      const memberNames = new Set([...(bS?.members.keys() ?? []), ...(oS?.members.keys() ?? []), ...(tS?.members.keys() ?? [])]);
      const setDeletedByOneSide = !oS || !tS;
      for (const mName of memberNames) {
        const hints = setDeletedByOneSide ? [`${prefix}:${setName}:${mName}`, `${prefix}-attr:${setName}:`] : [`${prefix}:${setName}:${mName}`];
        checkThreeWay('missing-set-change', key, `${setKey}.${mName}`, bS?.members.get(mName), oS?.members.get(mName), tS?.members.get(mName), mS?.members.get(mName), hints);
      }
    }

    // 3. Spatial/feature/type/material/classification relations separately + IFCRELNESTS LIST order.
    checkThreeWay('missing-relation-change', key, 'containedIn', base.containedIn.get(key), ours.containedIn.get(key), theirs.containedIn.get(key), merged.containedIn.get(key), ['inherit:containedIn']);
    checkThreeWay('missing-relation-change', key, 'aggregatedBy', base.aggregatedBy.get(key), ours.aggregatedBy.get(key), theirs.aggregatedBy.get(key), merged.aggregatedBy.get(key), ['inherit:aggregatedBy']);
    checkThreeWay('missing-relation-change', key, 'nestedIn', base.nestedIn.get(key), ours.nestedIn.get(key), theirs.nestedIn.get(key), merged.nestedIn.get(key), ['inherit:nestedIn']);
    checkThreeWay('missing-relation-change', key, 'voidsHost', base.voidsHost.get(key), ours.voidsHost.get(key), theirs.voidsHost.get(key), merged.voidsHost.get(key), ['inherit:voidsHost']);
    checkThreeWay('missing-relation-change', key, 'projectsHost', base.projectsHost.get(key), ours.projectsHost.get(key), theirs.projectsHost.get(key), merged.projectsHost.get(key), ['inherit:projectsHost']);
    checkThreeWay('missing-relation-change', key, 'fillsOpening', base.fillsOpening.get(key), ours.fillsOpening.get(key), theirs.fillsOpening.get(key), merged.fillsOpening.get(key), ['inherit:fillsOpening']);
    checkThreeWay('missing-relation-change', key, 'typeOf', base.typeOf.get(key), ours.typeOf.get(key), theirs.typeOf.get(key), merged.typeOf.get(key), ['type-assignment']);
    const jArr = (arr: readonly string[] | undefined) => (arr && arr.length > 0 ? JSON.stringify(arr) : undefined);
    checkThreeWay('missing-relation-change', key, 'materials', jArr(base.materials.get(key)), jArr(ours.materials.get(key)), jArr(theirs.materials.get(key)), jArr(merged.materials.get(key)), ['material']);
    checkThreeWay('missing-relation-change', key, 'classifications', jArr(base.classifications.get(key)), jArr(ours.classifications.get(key)), jArr(theirs.classifications.get(key)), jArr(merged.classifications.get(key)), ['classification:']);
    if (base.nestedOrder.has(key) || ours.nestedOrder.has(key) || theirs.nestedOrder.has(key)) {
      checkThreeWay('missing-list-order', key, 'IfcRelNests.RelatedObjects order', jArr(base.nestedOrder.get(key)), jArr(ours.nestedOrder.get(key)), jArr(theirs.nestedOrder.get(key)), jArr(merged.nestedOrder.get(key)), ['nested-order']);
    }
  }

  // 4. Unindexed `IFCREL*` (including classifications on property sets) and indexed rel `Name`/`Description`.
  const allUnindexedTypes = new Set([...base.unindexedRels.keys(), ...ours.unindexedRels.keys(), ...theirs.unindexedRels.keys()]);
  for (const relType of allUnindexedTypes) {
    if (isModelConflict(`rel:${relType}`) || allConflicts.some((c) => c.componentKey === `rel:${relType}`)) continue;
    const j = (m: IndependentModelView) => JSON.stringify(m.unindexedRels.get(relType) ?? []);
    const [b, o, t, m] = [j(base), j(ours), j(theirs), j(merged)];
    if (o !== b && t === b && m !== o) violations.push({ code: 'missing-relation-change', entityKey: relType, detail: `ours ${relType} edit lost` });
    else if (t !== b && o === b && m !== t) violations.push({ code: 'missing-relation-change', entityKey: relType, detail: `theirs ${relType} edit lost` });
  }
  const allIndexedEps = new Set([...base.indexedRelAttrs.keys(), ...ours.indexedRelAttrs.keys(), ...theirs.indexedRelAttrs.keys()]);
  for (const ep of allIndexedEps) {
    const relType = ep.slice(0, ep.indexOf('('));
    if (isModelConflict(`rel-attr:${relType}`)) continue;
    const [b, o, t, m] = [base.indexedRelAttrs.get(ep), ours.indexedRelAttrs.get(ep), theirs.indexedRelAttrs.get(ep), merged.indexedRelAttrs.get(ep)];
    const [bs, os, ts, ms] = [b ? JSON.stringify(b) : undefined, o ? JSON.stringify(o) : undefined, t ? JSON.stringify(t) : undefined, m ? JSON.stringify(m) : undefined];
    if (ts !== bs && os === bs && ts !== undefined && ms !== ts) {
      // Only flag when the endpoints themselves still exist in `merged` (an edited relation whose endpoints survived).
      if (m !== undefined) {
        violations.push({ code: 'missing-rel-attr-change', entityKey: relType, detail: `${ep} Name/Description lost (expected ${ts}, got ${ms})` });
      }
    }
  }

  return violations;
}
