/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC schema cross-checks for an IDS document.
 *
 * Backed by the full per-IFC-version schema tables in `@ifc-lite/data`
 * (generated from buildingSMART/IDS-Audit-tool's `SchemaInfo.*.g.cs`):
 *
 *  - 771 entities for IFC2X3, 932 for IFC4, 1008 for IFC4X3
 *  - 1485 property sets covering 7624 properties total
 *  - 18 partOf relation rows (6 per version)
 *
 * Verifies that entity names, predefined types, property sets, properties,
 * attributes and partOf relations referenced in facets actually exist in
 * the IFC version declared on each specification.
 */

import {
  findAttribute,
  getInheritanceChain,
  isEntitySubtypeOf,
  type IfcEntityInfo,
  type IfcSchemaVersion,
} from '@ifc-lite/data';

import type {
  IDSDocument,
  IDSEntityFacet,
  IDSFacet,
  IDSSpecification,
  IFCVersion,
} from '../../types.js';
import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue, IDSAuditOptions } from '../types.js';
import { auditAttributeValueType } from './attribute-value.js';
import { auditEntityRequirement } from './entity-requirement.js';
import { auditEntityFacet, resolveEntityCandidates } from './entity-audit.js';
import { auditPropertyFacet } from './property-audit.js';
import { auditPartOfFacet } from './partof-audit.js';

export async function runIfcSchemaAudit(
  doc: IDSDocument,
  options: Pick<IDSAuditOptions, 'ifcVersion'>
): Promise<IDSAuditIssue[]> {
  const issues: IDSAuditIssue[] = [];
  for (let i = 0; i < doc.specifications.length; i++) {
    const spec = doc.specifications[i];
    const versions = pickVersions(spec, options.ifcVersion);
    if (versions.length === 0) continue; // XSD audit will already have flagged this
    // IDS specs apply to *every* listed `@ifcVersion`. A constraint
    // valid in IFC2X3 but not in IFC4 must surface even when IFC2X3
    // appears first. Walk each version and dedupe issues that fire
    // identically across them (same code + path) — only carry the
    // first version's `detail` so reports stay readable.
    const seen = new Set<string>();
    for (const version of versions) {
      const perVersion: IDSAuditIssue[] = [];
      await auditSpec(spec, version, `specifications[${i}]`, perVersion);
      for (const iss of perVersion) {
        const key = `${iss.code}|${iss.path}|${iss.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push(iss);
      }
    }
  }
  return issues;
}

function pickVersions(
  spec: IDSSpecification,
  override?: IFCVersion
): IfcSchemaVersion[] {
  if (override) {
    const n = normaliseSchemaVersion(override);
    return n ? [n] : [];
  }
  const out: IfcSchemaVersion[] = [];
  const seen = new Set<IfcSchemaVersion>();
  for (const v of spec.ifcVersions) {
    const n = normaliseSchemaVersion(v);
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function normaliseSchemaVersion(v: IFCVersion): IfcSchemaVersion | undefined {
  switch (v) {
    case 'IFC2X3':
    case 'IFC4':
    case 'IFC4X3':
    case 'IFC4X3_ADD2':
      return v;
    default:
      return undefined;
  }
}

async function auditSpec(
  spec: IDSSpecification,
  version: IfcSchemaVersion,
  basePath: string,
  issues: IDSAuditIssue[]
): Promise<void> {
  // The applicability block can declare an entity facet that requirement
  // facets (attribute / property) need to cross-check against.
  const applicabilityEntity = spec.applicability.facets.find(
    (f): f is IDSEntityFacet => f.type === 'entity'
  );

  for (let fi = 0; fi < spec.applicability.facets.length; fi++) {
    const facet = spec.applicability.facets[fi];
    await auditFacet(
      facet,
      version,
      `${basePath}.applicability.facets[${fi}]`,
      applicabilityEntity,
      issues
    );
  }

  for (let ri = 0; ri < spec.requirements.length; ri++) {
    const req = spec.requirements[ri];
    await auditFacet(
      req.facet,
      version,
      `${basePath}.requirements[${ri}]`,
      applicabilityEntity,
      issues
    );
    if (req.facet.type === 'entity') {
      await auditEntityRequirement(req.facet, applicabilityEntity, version, resolveEntityCandidates, `${basePath}.requirements[${ri}]`, issues);
    }
  }
}

async function auditFacet(
  facet: IDSFacet,
  version: IfcSchemaVersion,
  path: string,
  applicabilityEntity: IDSEntityFacet | undefined,
  issues: IDSAuditIssue[]
): Promise<void> {
  switch (facet.type) {
    case 'entity':
      await auditEntityFacet(facet, version, path, issues);
      break;
    case 'property':
      await auditPropertyFacet(
        facet,
        version,
        path,
        applicabilityEntity,
        issues
      );
      break;
    case 'attribute':
      await auditAttributeFacet(
        facet,
        version,
        path,
        applicabilityEntity,
        issues
      );
      break;
    case 'partOf':
      await auditPartOfFacet(facet, version, path, applicabilityEntity, issues);
      break;
    case 'classification':
      await auditClassificationFacet(version, applicabilityEntity, path, issues);
      break;
    case 'material':
      await auditMaterialFacet(version, applicabilityEntity, path, issues);
      break;
  }
}

/** IFC4 `IfcResourceObjectSelect` members, plus `IfcPropertyDefinition` (the other half of `IfcDefinitionSelect`). */
const CLASSIFIABLE_RESOURCES = [
  'IfcPropertyDefinition', 'IfcActorRole', 'IfcAppliedValue', 'IfcApproval', 'IfcConstraint', 'IfcContextDependentUnit',
  'IfcConversionBasedUnit', 'IfcExternalInformation', 'IfcMaterialDefinition', 'IfcPhysicalQuantity', 'IfcProfileDef',
  'IfcPropertyAbstraction', 'IfcTimeSeries',
];

/**
 * Classification facets bind via `IfcRelAssociatesClassification`,
 * which only accepts subtypes of `IfcObjectDefinition` (IFC4+) or
 * `IfcRoot` (IFC2X3). Applicability entities outside that hierarchy —
 * e.g. `IfcCurve`, `IfcGeometricRepresentationItem` — can never be
 * classified. Mirrors upstream `schema.GetRelAsssignClassificationClasses`.
 */
async function auditClassificationFacet(
  version: IfcSchemaVersion,
  applicabilityEntity: IDSEntityFacet | undefined,
  path: string,
  issues: IDSAuditIssue[]
): Promise<void> {
  if (!applicabilityEntity) return;
  if (applicabilityEntity.name.type !== 'simpleValue') return;
  const entityName = applicabilityEntity.name.value;
  if (!entityName) return;
  // IFC4 / IFC4X3 use IfcObjectDefinition; IFC2X3 uses IfcRoot.
  const expected = version === 'IFC2X3' ? 'IfcRoot' : 'IfcObjectDefinition';
  // IFC4+ also classifies resources (e.g. an IfcMaterial) through
  // IfcExternalReferenceRelationship, whose RelatedResourceObjects is
  // IfcResourceObjectSelect (corpus: classification/pass-non_rooted_
  // resources_that_have_external_classification_references_should_also_pass).
  const roots = version === 'IFC2X3' ? [expected] : [expected, ...CLASSIFIABLE_RESOURCES];
  let ok = false;
  for (const root of roots) {
    if (await isEntitySubtypeOf(version, entityName, root)) { ok = true; break; }
  }
  if (!ok) {
    const detail = { key: 'entityCannotBeClassified', value: entityName, required: expected, version };
    issues.push({
      severity: 'error',
      code: 'E_IFC_PARTOF_ENTITY',
      message: formatAuditMessage('entityCannotBeClassified', detail),
      path,
      facetType: 'classification',
      detail,
    });
  }
}

async function auditMaterialFacet(
  version: IfcSchemaVersion,
  applicabilityEntity: IDSEntityFacet | undefined,
  path: string,
  issues: IDSAuditIssue[]
): Promise<void> {
  if (!applicabilityEntity) return;
  if (applicabilityEntity.name.type !== 'simpleValue') return;
  const entityName = applicabilityEntity.name.value;
  if (!entityName) return;
  // Same rule as classification — material associations require a
  // subtype of IfcObjectDefinition (IFC4+) / IfcRoot (IFC2X3).
  const expected = version === 'IFC2X3' ? 'IfcRoot' : 'IfcObjectDefinition';
  const ok = await isEntitySubtypeOf(version, entityName, expected);
  if (!ok) {
    const detail = { key: 'entityCannotHaveMaterial', value: entityName, required: expected, version };
    issues.push({
      severity: 'error',
      code: 'E_IFC_PARTOF_ENTITY',
      message: formatAuditMessage('entityCannotHaveMaterial', detail),
      path,
      facetType: 'material',
      detail,
    });
  }
}

async function auditAttributeFacet(
  facet: Extract<IDSFacet, { type: 'attribute' }>,
  version: IfcSchemaVersion,
  path: string,
  applicabilityEntity: IDSEntityFacet | undefined,
  issues: IDSAuditIssue[]
): Promise<void> {
  if (!applicabilityEntity) return; // Can't cross-check without an entity.
  if (applicabilityEntity.name.type !== 'simpleValue') return;
  const entityName = applicabilityEntity.name.value;
  if (!entityName) return;
  const chain = await getInheritanceChain(version, entityName);
  if (chain.length === 0) return; // Unknown entity already flagged.
  auditAttributeValueType(facet, version, chain, path, issues);

  if (facet.name.type !== 'simpleValue') return;
  const attrName = facet.name.value;
  if (!attrName) return;

  if (!chainHasAttribute(chain, attrName)) {
    const detail = { key: 'attributeUnknownForEntity', attribute: attrName, entity: chain[0].name, version };
    issues.push({
      severity: 'error',
      code: 'E_IFC_ATTR_UNKNOWN_FOR_ENTITY',
      message: formatAuditMessage('attributeUnknownForEntity', detail),
      path: `${path}.name`,
      facetType: 'attribute',
      detail,
    });
    return;
  }

  // Upstream Report 102: when a `<value>` constraint is supplied on an
  // attribute that doesn't admit a simple value (e.g. complex/entity-
  // typed attributes like `IfcTask.TaskTime`), surface as an error.
  if (facet.value === undefined) return;
  const meta = await findAttribute(version, attrName);
  if (!meta) return; // unknown to lookup → defer to schema fix
  // The applicability entity must appear in `simpleValueEntities` for
  // the value constraint to be meaningful.
  const entityUpper = chain[0].name.toUpperCase();
  const inheritedEntities = chain.map((e) => e.name.toUpperCase());
  const allowsSimpleValue = inheritedEntities.some((e) =>
    meta.simpleValueEntities.includes(e)
  );
  const isComplexHere = inheritedEntities.some((e) =>
    meta.complexEntities.includes(e)
  );
  if (!allowsSimpleValue && isComplexHere) {
    const detail = { key: 'attributeComplexValue', attribute: attrName, entity: entityUpper, version };
    issues.push({
      severity: 'error',
      code: 'E_IFC_ATTR_UNKNOWN_FOR_ENTITY',
      message: formatAuditMessage('attributeComplexValue', detail),
      path: `${path}.value`,
      facetType: 'attribute',
      detail,
    });
  }
}

function chainHasAttribute(
  chain: readonly IfcEntityInfo[],
  attrName: string
): boolean {
  const lower = attrName.toLowerCase();
  for (const entity of chain) {
    for (const a of entity.attributes) {
      if (a.toLowerCase() === lower) return true;
    }
  }
  return false;
}
