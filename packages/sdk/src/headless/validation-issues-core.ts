/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityNode } from '@ifc-lite/query';
import {
  expandTypes,
  getInheritanceChainAcrossSchemas,
  structuralConsistencyReport,
  type IfcDataStore,
  type StructuralLine,
  type StructuralSkipReason,
  type StructuralSkippedMember,
} from '@ifc-lite/parser';
import { resolvedTypeName } from '@ifc-lite/data';
import { collectDanglingReferences } from './validate-references.js';

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'info';
  rule: string;
  message: string;
  /** The entity the issue is about: the referencing entity for reference-integrity. */
  entityId?: number;
  /** GlobalId of `entityId`, set by the structural-consistency rules. */
  globalId?: string;
  /** Zero-based top-level attribute slot of the offending value within the referencing entity. */
  attributeIndex?: number;
  /** The other entity: the missing referenced id for reference-integrity, the linked physical element for structural-class-mismatch. */
  target?: number;
  /** GlobalId of `target`, when it exists. */
  targetGlobalId?: string;
}

/**
 * The building-element types the `named-elements` and `quantity-completeness`
 * rules scan, as base types only.
 */
export const NAMED_ELEMENT_BASE_TYPES: readonly string[] = ['IFCWALL', 'IFCSLAB', 'IFCCOLUMN', 'IFCBEAM',
  'IFCDOOR', 'IFCWINDOW', 'IFCSTAIR', 'IFCROOF', 'IFCSPACE', 'IFCRAILING', 'IFCMEMBER', 'IFCPLATE', 'IFCFOOTING'];

/** @see NAMED_ELEMENT_BASE_TYPES */
export const QUANTIFIABLE_BASE_TYPES: readonly string[] = ['IFCWALL', 'IFCSLAB', 'IFCCOLUMN', 'IFCBEAM',
  'IFCDOOR', 'IFCWINDOW', 'IFCSTAIR', 'IFCROOF', 'IFCSPACE', 'IFCMEMBER', 'IFCPLATE', 'IFCFOOTING'];

/** `NAMED_ELEMENT_BASE_TYPES` plus every subtype this store's schema declares under one. */
export const namedElementTypes = (schemaVersion: string | undefined): readonly string[] =>
  expandTypes([...NAMED_ELEMENT_BASE_TYPES], schemaVersion);

/** `QUANTIFIABLE_BASE_TYPES` plus every subtype this store's schema declares under one. */
export const quantifiableTypes = (schemaVersion: string | undefined): readonly string[] =>
  expandTypes([...QUANTIFIABLE_BASE_TYPES], schemaVersion);

/** Why a geometry rule passed over a member, as the end of a sentence. */
const SKIP_REASON: Record<StructuralSkipReason, string> = {
  'axis-unusable': 'the available axis data could not produce a usable measurement',
  'derivation-record-unreadable': 'its derivation record could not be read',
  'linked-element-identity-unreadable': 'a linked element has no readable GlobalId to match against its derivation record',
  'edge-unreadable': 'its edge could not be read',
  'no-derivation-record': 'it has no derivation record',
  'element-without-axis': 'no axis was read for its physical element',
  'recorded-element-unlinked': 'the element its derivation record names is no longer linked to it',
};

const onlyRecordMissing = ({ axisDrift, stale }: StructuralSkippedMember) => !axisDrift && stale === 'no-derivation-record';

function uncheckedMember(member: StructuralSkippedMember): ValidationIssue {
  const { memberId, globalId, type, axisDrift, stale } = member;
  const parts = axisDrift === 'element-without-axis'
    ? [`movement and axis drift not checked: ${SKIP_REASON[axisDrift]}`]
    : [axisDrift && `axis drift not checked: ${SKIP_REASON[axisDrift]}`, stale && `movement not checked: ${SKIP_REASON[stale]}`].filter((part): part is string => !!part);
  return {
    severity: onlyRecordMissing(member) ? 'info' : 'warning',
    rule: 'structural-unchecked-member', entityId: memberId, globalId,
    message: `#${memberId} ${type}${globalId ? ` (${globalId})` : ''}: ${parts.join('; ')}`,
  };
}

/** Cap on individually-reported dangling references and unlinked load-bearing elements; the remainder is rolled into one summary issue. */
const ISSUE_LIST_CAP = 50;

/** True when the parsed file declares any `IfcStructuralCurveMember*` record. */
export function hasStructuralCurveMember(store: IfcDataStore): boolean {
  // @raw-entity-enumeration-ok class census of the parsed file; no attribute decoding
  return [...(store.entityIndex?.byType.keys() ?? [])].some((type) => /^ifcstructuralcurvemember/i.test(type));
}

/**
 * Shared structural checks for a parsed store, parameterized on the
 * physical-axis resolver so async callers can defer loading `@ifc-lite/create`
 * until the model actually carries a structural curve member.
 */
export function computeValidationIssuesCore(
  store: IfcDataStore,
  resolvePhysicalAxes?: (store: IfcDataStore) => Map<number, StructuralLine>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // 1. Check required spatial entities
  const requiredTypes = ['IFCPROJECT', 'IFCSITE', 'IFCBUILDING'];
  for (const reqType of requiredTypes) {
    // @raw-entity-enumeration-ok CLI validation reads a freshly loaded file without a mutation view
    const ids = store.entityIndex.byType.get(reqType) ?? [];
    if (ids.length === 0) {
      issues.push({ severity: 'error', rule: 'required-entity', message: `Missing required entity: ${reqType}` });
    } else if (ids.length > 1 && reqType === 'IFCPROJECT') {
      issues.push({ severity: 'error', rule: 'single-project', message: `Multiple IfcProject entities found (${ids.length})` });
    }
  }

  // 2. Check storeys
  // @raw-entity-enumeration-ok structural validation reports the parsed file snapshot
  const storeyIds = store.entityIndex.byType.get('IFCBUILDINGSTOREY') ?? [];
  if (storeyIds.length === 0) {
    issues.push({ severity: 'warning', rule: 'has-storeys', message: 'No IfcBuildingStorey entities found' });
  }

  // 3. Check GlobalId uniqueness (only for entity types that inherit from IfcRoot)
  const globalIds = new Map<string, number[]>();
  // @raw-entity-enumeration-ok GlobalId uniqueness is checked on the parsed file being validated
  const byType = store.entityIndex.byType;
  for (const typeName of byType.keys()) {
    const chain = getInheritanceChainAcrossSchemas(typeName);
    if (!chain.includes('IfcRoot')) continue;
    for (const id of byType.get(typeName) ?? []) {
      const node = new EntityNode(store, id);
      const gid = node.globalId;
      if (gid) {
        const existing = globalIds.get(gid);
        if (existing) {
          existing.push(id);
        } else {
          globalIds.set(gid, [id]);
        }
      }
    }
  }
  const duplicateGlobalIds = [...globalIds.entries()].filter(([, ids]) => ids.length > 1);
  if (duplicateGlobalIds.length > 0) {
    issues.push({
      severity: 'error',
      rule: 'unique-globalid',
      message: `${duplicateGlobalIds.length} duplicate GlobalId(s) found`,
    });
  }

  // 4. Check for unnamed elements
  let unnamedCount = 0;
  for (const pt of namedElementTypes(store.schemaVersion)) {
    // @raw-entity-enumeration-ok naming validation scans the parsed file with no overlay
    const ids = store.entityIndex.byType.get(pt) ?? [];
    for (const id of ids) {
      const node = new EntityNode(store, id);
      if (!node.name || node.name === '' || node.name === '$') unnamedCount++;
    }
  }
  if (unnamedCount > 0) {
    issues.push({ severity: 'info', rule: 'named-elements', message: `${unnamedCount} building elements have no Name` });
  }

  // 5. Schema version
  if (!store.schemaVersion) {
    issues.push({ severity: 'warning', rule: 'schema-version', message: 'Could not determine IFC schema version' });
  }

  // 6. Quantity completeness — check if product entities have quantity sets
  let withQuantities = 0;
  let withoutQuantities = 0;
  for (const qt of quantifiableTypes(store.schemaVersion)) {
    // @raw-entity-enumeration-ok quantity completeness scans the parsed source file
    const ids = store.entityIndex.byType.get(qt) ?? [];
    for (const id of ids) {
      const node = new EntityNode(store, id);
      const qsets = node.quantities();
      if (qsets.length > 0) {
        withQuantities++;
      } else {
        withoutQuantities++;
      }
    }
  }
  const totalQuantifiable = withQuantities + withoutQuantities;
  if (totalQuantifiable > 0 && withoutQuantities > 0) {
    const pct = Math.round((withoutQuantities / totalQuantifiable) * 100);
    issues.push({
      severity: pct > 50 ? 'warning' : 'info',
      rule: 'quantity-completeness',
      message: `${withoutQuantities}/${totalQuantifiable} building elements (${pct}%) have no quantity sets — quantity-based analysis may be incomplete`,
    });
  }

  // 7. Reference integrity
  const dangling = collectDanglingReferences(store);
  for (const d of dangling.slice(0, ISSUE_LIST_CAP)) {
    const typeName = resolvedTypeName(store.entities, d.entityId) ?? d.entityType;
    issues.push({
      severity: 'error',
      rule: 'reference-integrity',
      message: `#${d.entityId} ${typeName} attribute ${d.attributeIndex} references missing entity #${d.target}`,
      entityId: d.entityId,
      attributeIndex: d.attributeIndex,
      target: d.target,
    });
  }
  if (dangling.length > ISSUE_LIST_CAP) {
    issues.push({
      severity: 'error',
      rule: 'reference-integrity',
      message: `${dangling.length - ISSUE_LIST_CAP} more dangling reference(s) not listed (${dangling.length} total)`,
    });
  }

  // 8. Where the physical and the structural analysis model disagree (#9668).
  try {
    const hasCurveMember = hasStructuralCurveMember(store);
    const physicalAxes = hasCurveMember && store.schemaVersion !== 'IFC5' && resolvePhysicalAxes
      ? resolvePhysicalAxes(store)
      : undefined;
    const { issues: structural, coverage } = structuralConsistencyReport(store, { physicalAxes });
    const capped = new Map([
      ['structural-unlinked-element', 'load-bearing element(s) with no structural item'],
      ['structural-unconnected-member', 'structural member(s) with no connection'],
    ]);
    for (const [rule, what] of capped) {
      const ofRule = structural.filter((issue) => issue.rule === rule);
      for (const issue of ofRule.slice(0, ISSUE_LIST_CAP)) issues.push(issue);
      if (ofRule.length > ISSUE_LIST_CAP) {
        issues.push({ severity: 'warning', rule, message: `${ofRule.length - ISSUE_LIST_CAP} more ${what} not listed (${ofRule.length} total)` });
      }
    }
    for (const issue of structural) if (!capped.has(issue.rule)) issues.push(issue);
    const { linked, skipped } = coverage;
    if (skipped.length > 0) {
      issues.push({
        severity: 'info', rule: 'structural-unchecked-member',
        message: `Movement or axis drift was not checked on ${skipped.length} of ${linked} linked curve member(s)`,
      });
      issues.push(...skipped.slice(0, ISSUE_LIST_CAP).map(uncheckedMember));
      if (skipped.length > ISSUE_LIST_CAP) {
        issues.push({ severity: skipped.slice(ISSUE_LIST_CAP).every(onlyRecordMissing) ? 'info' : 'warning', rule: 'structural-unchecked-member', message: `${skipped.length - ISSUE_LIST_CAP} more unchecked curve member(s) not listed (${skipped.length} total)` });
      }
    }
  } catch (err) {
    issues.push({ severity: 'warning', rule: 'structural-consistency', message: `Structural consistency checks could not run: ${err instanceof Error ? err.message : String(err)}` });
  }

  return issues;
}
