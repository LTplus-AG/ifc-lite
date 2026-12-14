/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** IDS document structure and facet types, split out of `types.ts`. */

import type { IDSConstraint } from './constraint-types.js';
import type { IDS11FacetInstructions, IDS11FacetUri } from './preview/types.js';

// ============================================================================
// IDS Document Structure
// ============================================================================

/** IDS Document - root container for the specification */
export interface IDSDocument {
  /** Document metadata */
  info: IDSInfo;
  /** List of specifications */
  specifications: IDSSpecification[];
  /**
   * Raw `xsi:schemaLocation` attribute on the root element, if present.
   * The audit module checks that this points at an IDS XSD URL —
   * upstream IDS-Audit-tool flags references to other XSDs (Report 107).
   */
  schemaLocation?: string;
}

/** IDS Document metadata */
export interface IDSInfo {
  /** Document title */
  title: string;
  /** Copyright notice */
  copyright?: string;
  /** Version string */
  version?: string;
  /** Author name */
  author?: string;
  /** Creation/modification date */
  date?: string;
  /** Purpose description */
  purpose?: string;
  /** Milestone (e.g., "Design", "Construction", "Handover") */
  milestone?: string;
  /** Description */
  description?: string;
}

/** Single specification within an IDS document */
export interface IDSSpecification {
  /** Unique identifier for this specification */
  id: string;
  /** Human-readable name */
  name: string;
  /** Optional description */
  description?: string;
  /** Instructions for compliance */
  instructions?: string;
  /** IFC schema versions this applies to */
  ifcVersions: IFCVersion[];
  /**
   * The raw `@ifcVersion` attribute string, before tokenisation and
   * normalisation. The audit module uses this to flag tokens that were
   * silently dropped because they didn't map to a recognised version.
   */
  ifcVersionRaw?: string;
  /** Identifier (optional external reference) */
  identifier?: string;
  /** Applicability - which entities this specification applies to */
  applicability: IDSApplicability;
  /** Requirements - what applicable entities must satisfy */
  requirements: IDSRequirement[];
  /** Minimum occurrences (default: 0 = no minimum) */
  minOccurs?: number;
  /** Maximum occurrences ("unbounded" or number, default: unbounded) */
  maxOccurs?: number | 'unbounded';
}

export type IFCVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3_ADD2' | 'IFC4X3';

/** Applicability definition - all facets must match (AND logic) */
export interface IDSApplicability {
  /** All facets must match for entity to be applicable */
  facets: IDSFacet[];
  /**
   * Raw `@cardinality` attribute string from the XML. The IDS 1.0 spec
   * does not allow `cardinality` on `<applicability>` (it is meaningless
   * there); upstream IDS-Audit-tool flags it as an authoring mistake.
   * Preserved here so the auditor can do the same check.
   */
  cardinality?: string;
}

/** Requirement definition */
export interface IDSRequirement {
  /** Unique identifier */
  id: string;
  /** The facet that defines what must be satisfied */
  facet: IDSFacet;
  /** Optionality of this requirement */
  optionality: RequirementOptionality;
  /**
   * The raw `@cardinality` attribute string from the XML, when present
   * but not equal to one of the canonical XSD enum values
   * (`required` / `optional` / `prohibited`). Preserved so the auditor
   * can flag values like `"Required"` or `"Invalid"` that the parser
   * silently mapped to the default. `undefined` when the attribute was
   * absent or already canonical.
   */
  cardinalityRaw?: string;
  /** Human-readable description */
  description?: string;
  /** Instructions for achieving compliance */
  instructions?: string;
}

export type RequirementOptionality = 'required' | 'optional' | 'prohibited';

// ============================================================================
// Facet Types
// ============================================================================

/** Union of all facet types */
export type IDSFacet =
  | IDSEntityFacet
  | IDSAttributeFacet
  | IDSPropertyFacet
  | IDSClassificationFacet
  | IDSMaterialFacet
  | IDSPartOfFacet;

export type FacetType = IDSFacet['type'];

/** Entity facet - match by IFC entity type */
export interface IDSEntityFacet extends IDS11FacetInstructions {
  type: 'entity';
  /** Entity type name constraint (e.g., "IFCWALL") */
  name: IDSConstraint;
  /** Optional predefined type constraint */
  predefinedType?: IDSConstraint;
}

/** Attribute facet - match by IFC attribute value */
export interface IDSAttributeFacet extends IDS11FacetInstructions {
  type: 'attribute';
  /** Attribute name constraint (e.g., "Name", "Description") */
  name: IDSConstraint;
  /** Optional value constraint */
  value?: IDSConstraint;
}

/** Property facet - match by property set and property value */
export interface IDSPropertyFacet extends IDS11FacetInstructions, IDS11FacetUri {
  type: 'property';
  /** Property set name constraint */
  propertySet: IDSConstraint;
  /** Property name constraint */
  baseName: IDSConstraint;
  /** Optional data type constraint (e.g., "IFCLABEL", "IFCREAL") */
  dataType?: IDSConstraint;
  /** Optional value constraint */
  value?: IDSConstraint;
}

/** Classification facet - match by classification reference */
export interface IDSClassificationFacet extends IDS11FacetInstructions, IDS11FacetUri {
  type: 'classification';
  /** Optional classification system name constraint */
  system?: IDSConstraint;
  /** Optional classification value/code constraint */
  value?: IDSConstraint;
}

/** Material facet - match by material assignment */
export interface IDSMaterialFacet extends IDS11FacetInstructions, IDS11FacetUri {
  type: 'material';
  /** Optional material value/name constraint */
  value?: IDSConstraint;
}

/** PartOf facet - match by spatial/compositional relationship */
export interface IDSPartOfFacet extends IDS11FacetInstructions {
  type: 'partOf';
  /** Relationship type (normalised; defaults to `IfcRelContainedInSpatialStructure` when unrecognised). */
  relation: PartOfRelation;
  /** The XML relation string when it is not a recognised {@link PartOfRelation}; the auditor flags it. */
  rawRelation?: string;
  /** No `relation` in the XML: any part-of relation counts, recursively (IDS 1.0, #7401); `relation` then holds the containment default. */
  anyRelation?: boolean;
  /** Optional entity constraint for the related parent */
  entity?: IDSEntityFacet;
  /** IDS 1.1 PREVIEW (#379, draft PR #380): further facets the related parent must satisfy. */
  facets?: Array<IDSAttributeFacet | IDSPropertyFacet | IDSClassificationFacet | IDSMaterialFacet>;
}

export type PartOfRelation =
  | 'IfcRelAggregates'
  | 'IfcRelAssignsToGroup'
  | 'IfcRelContainedInSpatialStructure'
  | 'IfcRelNests'
  | 'IfcRelVoidsElement'
  | 'IfcRelFillsElement'
  // The IDS XSD enumerates voids+fills as a SINGLE space-separated token
  // (`IFCRELVOIDSELEMENT IFCRELFILLSELEMENT`). It models the chained
  // relationship that links an element to its host building element
  // *through an opening* — e.g. a window fills an opening that voids a
  // wall. See https://github.com/buildingSMART/IDS/issues/278.
  | 'IfcRelVoidsElement IfcRelFillsElement';
