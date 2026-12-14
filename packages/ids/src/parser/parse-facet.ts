/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS Facet & Constraint Parsing Helpers
 * Split out of `xml-parser.ts` so both modules stay below the 400-line ceiling.
 */

import type {
  IDSFacet,
  IDSEntityFacet,
  IDSAttributeFacet,
  IDSPropertyFacet,
  IDSClassificationFacet,
  IDSMaterialFacet,
  IDSPartOfFacet,
  IDSConstraint,
  IDSSimpleValue,
  PartOfRelation,
} from '../types.js';
import { getChildElement, getChildElementNS } from './dom.js';
import { parseRestriction } from './parse-restriction.js';
import { IDSParseError } from './parse-error.js';

const XS_NAMESPACE = 'http://www.w3.org/2001/XMLSchema';

/**
 * Parse facets from an element (applicability or requirements)
 */
export function parseFacets(parent: Element): IDSFacet[] {
  const facets: IDSFacet[] = [];

  for (const child of Array.from(parent.children)) {
    const facet = parseFacet(child);
    if (facet) {
      facets.push(facet);
    }
  }

  return facets;
}

/** Parse a single facet element (also used by the IDS 1.1 preview pass). */
export function parseFacet(el: Element): IDSFacet | null {
  const localName = el.localName.toLowerCase();

  switch (localName) {
    case 'entity':
      return parseEntityFacet(el);
    case 'attribute':
      return parseAttributeFacet(el);
    case 'property':
      return parsePropertyFacet(el);
    case 'classification':
      return parseClassificationFacet(el);
    case 'material':
      return parseMaterialFacet(el);
    case 'partof':
      return parsePartOfFacet(el);
    default:
      return null;
  }
}

/**
 * Parse entity facet
 */
function parseEntityFacet(el: Element): IDSEntityFacet {
  const nameEl = getChildElement(el, 'name');
  const predefinedTypeEl = getChildElement(el, 'predefinedType');

  if (!nameEl) {
    throw new IDSParseError('Entity facet must have a name element');
  }

  return {
    type: 'entity',
    name: parseConstraintElement(nameEl),
    predefinedType: predefinedTypeEl
      ? parseConstraintElement(predefinedTypeEl)
      : undefined,
  };
}

/**
 * Parse attribute facet
 */
function parseAttributeFacet(el: Element): IDSAttributeFacet {
  const nameEl = getChildElement(el, 'name');
  const valueEl = getChildElement(el, 'value');

  if (!nameEl) {
    throw new IDSParseError('Attribute facet must have a name element');
  }

  return {
    type: 'attribute',
    name: parseConstraintElement(nameEl),
    value: valueEl ? parseConstraintElement(valueEl) : undefined,
  };
}

/** Parse property facet */
function parsePropertyFacet(el: Element): IDSPropertyFacet {
  const propertySetEl = getChildElement(el, 'propertySet');
  const baseNameEl = getChildElement(el, 'baseName');
  // IDS 1.0 puts dataType on the @dataType *attribute* (see upstream
  // IdsProperty.cs). Older 0.9.7 documents used a <dataType> *child*
  // element. Support both — attribute wins when present.
  const dataTypeAttr = el.getAttribute('dataType');
  const dataTypeEl = getChildElement(el, 'dataType');
  const valueEl = getChildElement(el, 'value');

  if (!propertySetEl) {
    throw new IDSParseError('Property facet must have a propertySet element');
  }
  if (!baseNameEl) {
    throw new IDSParseError('Property facet must have a baseName element');
  }

  let dataType: IDSConstraint | undefined;
  if (dataTypeAttr) {
    dataType = { type: 'simpleValue', value: dataTypeAttr };
  } else if (dataTypeEl) {
    dataType = parseConstraintElement(dataTypeEl);
  }

  return {
    type: 'property',
    propertySet: parseConstraintElement(propertySetEl),
    baseName: parseConstraintElement(baseNameEl),
    dataType,
    value: valueEl ? parseConstraintElement(valueEl) : undefined,
  };
}

/** Parse classification facet */
function parseClassificationFacet(el: Element): IDSClassificationFacet {
  const systemEl = getChildElement(el, 'system');
  const valueEl = getChildElement(el, 'value');

  return {
    type: 'classification',
    system: systemEl ? parseConstraintElement(systemEl) : undefined,
    value: valueEl ? parseConstraintElement(valueEl) : undefined,
  };
}

/** Parse material facet */
function parseMaterialFacet(el: Element): IDSMaterialFacet {
  const valueEl = getChildElement(el, 'value');

  return {
    type: 'material',
    value: valueEl ? parseConstraintElement(valueEl) : undefined,
  };
}

/**
 * Parse partOf facet
 */
function parsePartOfFacet(el: Element): IDSPartOfFacet {
  const relationAttrRaw = el.getAttribute('relation');
  const relationAttr = relationAttrRaw || 'IfcRelContainedInSpatialStructure';
  const entityEl = getChildElement(el, 'entity');

  const relation = normalizePartOfRelation(relationAttr);
  const facet: IDSPartOfFacet = {
    type: 'partOf',
    relation,
    entity: entityEl ? parseEntityFacet(entityEl) : undefined,
  };
  // Only an ABSENT relation means any part-of relation (IDS 1.0, #7401);
  // an unrecognised one, empty included, keeps its source for the auditor.
  if (relationAttrRaw === null) facet.anyRelation = true;
  else if (!isRecognisedPartOfRelation(relationAttrRaw)) facet.rawRelation = relationAttrRaw;
  return facet;
}

/** The `ids.xsd` `relations` tokens (what IDS 1.0 files and `writeIdsXml` carry), then the lenient PascalCase spellings. */
const RECOGNISED_PARTOF_RELATIONS = new Set([
  'IFCRELAGGREGATES', 'IFCRELASSIGNSTOGROUP', 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELNESTS', 'IFCRELVOIDSELEMENT IFCRELFILLSELEMENT',
  'IfcRelAggregates', 'IfcRelContainedInSpatialStructure', 'IfcRelNests', 'IfcRelVoidsElement', 'IfcRelFillsElement',
  'IfcRelAssignsToGroup', 'IfcRelVoidsElement IfcRelFillsElement',
]);

function isRecognisedPartOfRelation(relation: string): boolean {
  return RECOGNISED_PARTOF_RELATIONS.has(relation);
}

/**
 * Normalize partOf relation string
 */
function normalizePartOfRelation(relation: string): PartOfRelation {
  const upper = relation.toUpperCase();
  if (upper.includes('ASSIGNSTOGROUP') || upper.includes('GROUP'))
    return 'IfcRelAssignsToGroup';
  if (upper.includes('AGGREGATE')) return 'IfcRelAggregates';
  if (upper.includes('CONTAINED') || upper.includes('SPATIAL'))
    return 'IfcRelContainedInSpatialStructure';
  if (upper.includes('NEST')) return 'IfcRelNests';
  // The IDS XSD merged voids + fills into a single enumeration value
  // (`IFCRELVOIDSELEMENT IFCRELFILLSELEMENT`). Detect that combined form
  // BEFORE the individual checks below so it isn't silently collapsed to
  // voids-only (which would both drop the fills traversal and trip the
  // schema auditor — see issue #1205).
  if (upper.includes('VOID') && upper.includes('FILL'))
    return 'IfcRelVoidsElement IfcRelFillsElement';
  if (upper.includes('VOID')) return 'IfcRelVoidsElement';
  if (upper.includes('FILL')) return 'IfcRelFillsElement';
  return 'IfcRelContainedInSpatialStructure';
}

/**
 * Parse a constraint element (can be simpleValue, restriction with pattern/enumeration/bounds)
 */
function parseConstraintElement(el: Element): IDSConstraint {
  // `<simpleValue>` is `xs:string`: keep verbatim, don't trim (#6117).
  const simpleValueEl = getChildElement(el, 'simpleValue');
  if (simpleValueEl) {
    return {
      type: 'simpleValue',
      value: simpleValueEl.textContent ?? '',
    } satisfies IDSSimpleValue;
  }

  // Check for restriction child (XSD-style)
  const restrictionEl =
    getChildElementNS(el, 'restriction', XS_NAMESPACE) ||
    getChildElement(el, 'restriction');
  if (restrictionEl) {
    return parseRestriction(restrictionEl);
  }

  // Direct text content (simple case) — same verbatim rule.
  const textContent = el.textContent ?? '';
  if (textContent) {
    return {
      type: 'simpleValue',
      value: textContent,
    } satisfies IDSSimpleValue;
  }

  // Default to empty simple value
  return {
    type: 'simpleValue',
    value: '',
  };
}
