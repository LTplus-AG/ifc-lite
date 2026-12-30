/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, PropertyValue } from './property-table.js';
import type { QuantitySet } from './quantity-table.js';
import type { Edge } from './relationship-graph.js';
import type { SpatialHierarchy, IfcEntity, IfcTypeEnum, RelationshipType } from './types.js';
import type { SpatialIndex } from './spatial-types.js';

interface ReadonlyMapLike<K, V> {
  get(key: K): V | undefined;
  has(key: K): boolean;
  [Symbol.iterator](): IterableIterator<[K, V]>;
}

interface EntityTable {
  readonly count: number;
  readonly expressId: ArrayLike<number>;
  getGlobalId(expressId: number): string;
  getName(expressId: number): string;
  getDescription(expressId: number): string;
  getObjectType(expressId: number): string;
  getTypeName(expressId: number): string;
  getByType(type: IfcTypeEnum): number[];
}

interface RelationshipEdges {
  getEdges(entityId: number, type?: RelationshipType): Edge[];
}

interface RelationshipGraph {
  forward: RelationshipEdges;
  inverse: RelationshipEdges;
  getRelated(entityId: number, relType: RelationshipType, direction: 'forward' | 'inverse'): number[];
}

/**
 * The structural minimum a store's property table must satisfy — deliberately
 * narrower than the columnar `PropertyTable` in `property-table.ts` so that
 * duck-typed stores (server-converted, cache-restored, synthetic) can satisfy
 * `IfcStoreBase` without owning TypedArray columns.
 *
 * `count` is the number of materialised rows, and it is optional because a
 * duck-typed table need not track one. Consumers may therefore only read an
 * **explicit `count === 0`** as "this table has no rows and so cannot answer
 * `findByProperty`" — a STEP parse leaves the table empty on purpose and reads
 * through `IfcStoreBase.getProperties` instead (issue #577). An absent `count`
 * says nothing and must be treated as "ask `findByProperty`", because every
 * store written before `count` existed on this interface implements
 * `findByProperty` for real.
 */
interface PropertyTable {
  readonly count?: number;
  getForEntity(expressId: number): PropertySet[];
  getPropertyValue(expressId: number, psetName: string, propName: string): PropertyValue | null;
  findByProperty(
    propName: string,
    operator: string,
    value: PropertyValue,
    psetName?: string,
  ): number[];
}

/** Structural minimum for a store's quantity table; see {@link PropertyTable}. */
interface QuantityTable {
  readonly count?: number;
  getForEntity(expressId: number): QuantitySet[];
  /**
   * Indexed quantity filter, mirroring `PropertyTable.findByProperty`. Optional:
   * a table that omits it is resolved per candidate through
   * `IfcStoreBase.getQuantities` instead — the same answer, more work. See the
   * columnar implementation in `quantity-table.ts`.
   */
  findByQuantity?(
    quantityName: string,
    operator: string,
    value: PropertyValue,
    qsetName?: string,
  ): number[];
}

/**
 * Verbatim HEADER fields captured from a parsed IFC file so a round-trip
 * export can reproduce them instead of regenerating a fresh ifc-lite header.
 *
 * `FILE_DESCRIPTION` is informational metadata under ISO 10303-21 (no schema
 * or validation semantics), but rewriting it on every round-trip silently
 * drops the source's `ViewDefinition [...]` label and vendor identifier
 * strings. Capturing these lets the exporter preserve them while still being
 * honest that ifc-lite processed the file (see the STEP exporter's provenance
 * handling). Values are STEP-decoded strings; the exporter re-escapes them.
 */
export interface IfcSourceHeader {
  /** Raw description items from `FILE_DESCRIPTION`, in order. */
  description: string[];
  /** implementation_level token, e.g. `'2;1'`. */
  implementationLevel: string;
  /** FILE_NAME `name` field (informational; not re-emitted verbatim). */
  name?: string;
  /** FILE_NAME `time_stamp` field (informational; not re-emitted verbatim). */
  timeStamp?: string;
  /**
   * FILE_NAME `author` list. Absent when the source wrote `$` or had no
   * FILE_NAME record; `[]` only for a literal `()` (#5470).
   */
  author?: string[];
  /**
   * FILE_NAME `organization` list. Absent when the source wrote `$` or had no
   * FILE_NAME record; `[]` only for a literal `()` (#5470).
   */
  organization?: string[];
  /** FILE_NAME `preprocessor_version` field. */
  preprocessorVersion?: string;
  /** FILE_NAME `originating_system` field. */
  originatingSystem?: string;
  /** FILE_NAME `authorization` field. */
  authorization?: string;
  /** Exact `FILE_SCHEMA` token(s) as written, e.g. `['IFC4X3_ADD2']`. */
  schemaIdentifiers: string[];
}

/**
 * The part of a shared STEP file that everyone in the room has as records (#14903). A model rebuilt from a room is a
 * table of elements (`sourceKind: 'tabular'`, `schemaVersion: 'IFC5'`); a new element is written in the schema of the
 * file, and refers to records of it.
 */
export interface SharedFileRecords {
  /** The schema of the file. */
  readonly schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  /**
   * By the model's own express id, with references as `#id`: representation contexts, placements and whatever else the
   * room holds in full, an owner history, and each storey whose placement is known (the rest of a storey may be `null`).
   */
  readonly records: ReadonlyMap<number, Pick<IfcEntity, 'type' | 'attributes'>>;
  /** Room storey expressIds whose source file records could not be shared (unreadable or over limit). */
  readonly unavailableStoreys?: ReadonlySet<number>;
  /** True when the source file's contexts or record share failed (re-sharing the same file will not fix it). */
  readonly fileUnavailable?: boolean;
}

/** The schema that says which attribute stands where in a record of this model. */
export function recordSchemaOf(store: Partial<Pick<IfcStoreBase, 'schemaVersion' | 'sharedFile'>>): IfcStoreBase['schemaVersion'] | undefined {
  return store.sharedFile?.schemaVersion ?? store.schemaVersion;
}

export interface IfcStoreBase {
  schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';
  entityCount: number;
  fileSize: number;
  /** Parser-worker coverage for bounded current type reads, retained by worker/cache transport. */
  selectionRelationshipIndex?: {
    missing: number[];
    typeRows: number;
    typeReferences: number;
    unverifiedTypeRows: number[];
    typeDefinitions: Map<number, number[]>;
    /** Canonical fallback facts for rows the numeric byte scanner could not index. */
    typeExceptionalReferences: Map<number, number>;
    typeRefusals: Map<number, string>;
    exceptionalSubjects: Map<number, number[]>;
    exceptionalDefinitionTargets: Map<number, number[]>;
    retryTypeRows: number[];
  };

  /**
   * What backs this store's rows, which `schemaVersion` does not say.
   *
   * - `'step'`: STEP records. `source` holds them and `entityIndex` addresses them.
   * - `'tabular'`: a reader handed over finished tables (IFCX is one). `source`
   *   holds the file's bytes, but they are not STEP, and `entityIndex` is empty:
   *   the entity table is the only list of rows.
   *
   * Absent on a store that states neither (synthetic, cache-restored).
   * Ask `sourceKind === 'tabular'`; do not infer it from the schema label.
   *
   * Absent therefore reads as "not tabular", so the STEP-only gates keep their
   * `schemaVersion === 'IFC5'` and empty-`source` clauses alongside this one:
   * those still carry every store built before the marker existed (the
   * synthetic builder sets no marker and no bytes). Dropping either clause
   * would admit such a store, which is the defect #9890 set out to remove.
   */
  sourceKind?: 'step' | 'tabular';

  /** What a model rebuilt from a shared room knows of the STEP file that was shared. Absent for any other model. */
  sharedFile?: SharedFileRecords;

  /**
   * Verbatim HEADER fields from the source file, when this store was built by
   * parsing a STEP/IFC file. Absent for created-from-scratch models. Lets a
   * round-trip export preserve the original `FILE_DESCRIPTION` items and the
   * exact `FILE_SCHEMA` token (e.g. `IFC4X3_ADD2`).
   */
  sourceHeader?: IfcSourceHeader;

  entities: EntityTable;
  relationships: RelationshipGraph;
  properties: PropertyTable;
  quantities: QuantityTable;

  entityIndex: {
    byId: ReadonlyMapLike<number, unknown>;
    byType: ReadonlyMapLike<string, number[]>;
  };

  spatialHierarchy?: SpatialHierarchy;
  spatialIndex?: SpatialIndex;

  getEntity(expressId: number): IfcEntity | null;
  getEntitiesByType(typeName: string): IfcEntity[];
  getProperties(expressId: number): PropertySet[];
  getQuantities(expressId: number): QuantitySet[];
}
