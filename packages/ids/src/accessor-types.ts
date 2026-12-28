/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** IFC data access interfaces for IDS validation, split out of `types.ts`. */

import type { PartOfRelation } from './document-types.js';

// ============================================================================
// IFC Data Access Interface
// ============================================================================

/** Interface for accessing IFC data during validation */
export interface IFCDataAccessor {
  /** Get entity type name by express ID */
  getEntityType(expressId: number): string | undefined;
  /** Get entity name by express ID */
  getEntityName(expressId: number): string | undefined;
  /** Get entity GlobalId by express ID */
  getGlobalId(expressId: number): string | undefined;
  /** Get entity description by express ID */
  getDescription(expressId: number): string | undefined;
  /**
   * The entity's predefined type as the IDS entity facet reads it - NOT the
   * IFC `ObjectType` attribute (the attribute facet uses `getAttribute`).
   * Per IDS 1.0 a `USERDEFINED` PredefinedType shifts the comparison to the
   * user-defined name in `ObjectType` / `ElementType`; implementations MAY
   * substitute that name here but MUST surface the raw enum via
   * `getPredefinedTypeRaw`. Returns `undefined` when there is no predefined
   * type: an unset or `NOTDEFINED` PredefinedType never falls back to `ObjectType`.
   */
  getObjectType(expressId: number): string | undefined;
  /**
   * Get the raw `PredefinedType` enum token (e.g. `USERDEFINED`,
   * `NOTDEFINED`, `BEAM`) without substitution to the user-defined
   * name. Returns `undefined` when the entity has no predefined type.
   */
  getPredefinedTypeRaw?(expressId: number): string | undefined;
  /**
   * Get the names of every attribute defined on the entity (its IFC
   * schema-defined attribute names, including inherited ones). Used by
   * the attribute-facet checker when the IDS uses a pattern or
   * enumeration on `<name>` so the check can iterate every matching
   * candidate, not just the small list of standard attribute names.
   */
  getAttributeNames?(expressId: number): string[];
  /** Whether the attribute is declared as a reference to an IFC entity. */
  isEntityReferenceAttribute?(expressId: number, attrName: string): boolean;
  /**
   * Get the XSD primitive types (`xs:integer`, `xs:double`, `xs:string`,
   * `xs:boolean`, `xs:date`, `xs:dateTime`, `xs:duration`) that the IFC
   * schema declares for the named attribute on the entity. The IDS
   * validator uses this to enforce strict-cast semantics — an
   * `xs:integer`-only slot rejects literals like `42.0`, `xs:double`
   * accepts both `42` and `42.0`, etc. Returns `undefined` when the
   * type is unknown so callers fall back to permissive comparison.
   */
  getAttributeXsdTypes?(expressId: number, attrName: string): readonly string[] | undefined;
  /**
   * The model's raw IFC schema version string (e.g. `IFC2X3`, `IFC4`),
   * when the accessor's backing store carries one. Used only for
   * schema-scoped facet semantics — currently the IFC2X3
   * occurrence/type mapping table (`facets/ifc2x3-type-mapping.ts`).
   */
  getSchemaVersion?(): string | undefined;
  /**
   * The IFC entity class of the type object (`IfcXxxType`) this
   * instance is related to via `IfcRelDefinesByType`, if any. Distinct
   * from `getPredefinedTypeRaw`, which reads the type's
   * `PredefinedType` *value*, not the type object's own entity class
   * name — needed to resolve the IFC2X3 occurrence/type mapping table,
   * where the alias is picked out by the TYPE's class, not its value.
   */
  getTypeEntityType?(expressId: number): string | undefined;
  /** Get all entity IDs of a specific type */
  getEntitiesByType(typeName: string): number[];
  /** Get all entity IDs */
  getAllEntityIds(): number[];
  /**
   * Optional broadphase superset for property applicability facets: every
   * entity ID in `getAllEntityIds()` order for which `getPropertySets(id)`
   * may be non-empty. Returns `undefined` when a superset cannot be
   * guaranteed (the validator then falls back to `getAllEntityIds()`).
   */
  getEntitiesWithProperties?(): number[] | undefined;
  /**
   * Optional broadphase superset for classification applicability facets:
   * every entity ID in `getAllEntityIds()` order for which
   * `getClassifications(id)` may match a classification facet. Returns
   * `undefined` when a superset cannot be guaranteed.
   */
  getEntitiesWithClassifications?(): number[] | undefined;
  /**
   * Optional broadphase superset for material applicability facets: every
   * entity ID in `getAllEntityIds()` order for which `getMaterials(id)`
   * may be non-empty. Returns `undefined` when a superset cannot be
   * guaranteed.
   */
  getEntitiesWithMaterials?(): number[] | undefined;
  /**
   * Optional broadphase superset for partOf applicability facets: every
   * entity ID in `getAllEntityIds()` order that may have at least one
   * ancestor reachable through `relation` (or any partOf relation when
   * `anyRelation` is true). Returns `undefined` when a superset cannot be
   * guaranteed.
   */
  getEntitiesWithPartOf?(
    relation: PartOfRelation,
    anyRelation?: boolean
  ): number[] | undefined;
  /** Get property value */
  getPropertyValue(
    expressId: number,
    propertySetName: string,
    propertyName: string
  ): PropertyValueResult | undefined;
  /** Get all property sets for an entity */
  getPropertySets(expressId: number): PropertySetInfo[];
  /** Get classifications for an entity */
  getClassifications(expressId: number): ClassificationInfo[];
  /** Get materials for an entity */
  getMaterials(expressId: number): MaterialInfo[];
  /** Get parent via relationship */
  getParent(
    expressId: number,
    relationType: PartOfRelation
  ): ParentInfo | undefined;
  /**
   * Walk every ancestor reachable via `relationType` (the IDS spec
   * treats partOf as transitive — a wall in a storey in a building
   * IS partOf the building). Optional: when not provided, the
   * partOf facet falls back to single-step `getParent` traversal.
   */
  getAncestors?(
    expressId: number,
    relationType: PartOfRelation
  ): ParentInfo[];
  /** Get attribute value by name */
  getAttribute(expressId: number, attributeName: string): string | number | boolean | undefined;
}

/** Property value result */
export interface PropertyValueResult {
  /** The value */
  value: string | number | boolean | null;
  /** The data type (e.g., "IFCLABEL", "IFCREAL"); `undefined` when unknown (#5224) */
  dataType: string | undefined;
  /** The property set name */
  propertySetName: string;
  /** The property name */
  propertyName: string;
}

/** Property set information */
export interface PropertySetInfo {
  /** Property set name */
  name: string;
  /** Properties in this set */
  properties: Array<{
    name: string;
    value: string | number | boolean | null;
    /** IFC dataType (e.g. `"IFCLABEL"`); `undefined` is UNKNOWN and fails a dataType facet (#5224). */
    dataType: string | undefined;
    /** `IfcPropertyTableValue`: columns differ in type by design; a dataType check defers to the value (#5224). */
    dataTypeMixed?: true;
    /**
     * Optional list of individual values for multi-valued IFC properties
     * (`IfcPropertyEnumeratedValue`, `IfcPropertyListValue`). When set,
     * the IDS validator iterates each candidate and passes the constraint
     * check if any one matches — mirroring upstream ifctester semantics.
     */
    values?: Array<string | number | boolean>;
  }>;
}

/** Classification information */
export interface ClassificationInfo {
  system: string; // Classification system name
  value: string; // Classification value/code
  name?: string; // Optional classification name
  unresolved?: boolean; // classified, but system/value/name ('') unreadable (#3948)
  presenceUnknown?: boolean; // unlike `unresolved`, does NOT prove presence (#3954); paired with `unresolved: true`
}

/** Material information */
export interface MaterialInfo {
  /** Material name ('' on an `unresolved` entry, like ClassificationInfo) */
  name: string;
  /** Material category (if available) */
  category?: string;
  /** A proven material association this data source cannot read (#5227). */
  unresolved?: boolean;
}

/** Parent entity information */
export interface ParentInfo {
  /** Parent express ID */
  expressId: number;
  /** Parent entity type */
  entityType: string;
  /** Parent's raw `PredefinedType` token (`BEAM`, `USERDEFINED`, …); mirrors `getPredefinedTypeRaw`. */
  predefinedType?: string;
  /**
   * Parent's user-defined name (`ObjectType`/`ElementType`/`ProcessType`), the
   * USERDEFINED fallback; mirrors `IFCDataAccessor.getObjectType`. Kept apart
   * from `predefinedType` for the raw-token-first match `entity-facet.ts` uses.
   */
  objectType?: string;
}
