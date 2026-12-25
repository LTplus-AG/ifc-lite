/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structural-integrity checks and exact conflict-coverage indexing for
 * post-merge verification (`step-merge-verify.ts`).
 */

import { parseStepRecordSlots, slotRefId, slotRefList } from './step-graph.js';
import type { GitMergeConflictReport } from './step-merge-report.js';
import type { IndependentModelView } from './step-merge-verify-model.js';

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
