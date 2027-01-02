/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core types for @ifc-lite/sdk
 *
 * These types define the public API surface of the SDK.
 * External tools (ifc-scripts, ifc-flow) depend on these types.
 */

// ============================================================================
// Entity References
// ============================================================================

/** Reference to a specific entity within a federated model set */
export interface EntityRef {
  modelId: string;
  expressId: number;
}

/** Serialized entity ref for transport (e.g., "arch:42") */
export type EntityRefString = string;

/** NOTE: `apps/viewer/src/store/types.ts` carries a second implementation of
 *  `entityRefToString`/`stringToEntityRef` with a SENTINEL contract
 *  (`{ modelId: '', expressId: -1 }`) and a FIRST-colon split. Deliberate,
 *  not drift: the viewer decodes untrusted DOM/state strings on hot paths
 *  and must not throw, whereas this is a published API where failing at the
 *  corruption site is correct. Keep the two in step on *bugs*, not on
 *  contract. */
export function entityRefToString(ref: EntityRef): EntityRefString {
  return `${ref.modelId}:${ref.expressId}`;
}

export function stringToEntityRef(s: EntityRefString): EntityRef {
  // Split on the LAST colon: expressId is always purely numeric, so it
  // never contains a colon itself, while modelId may (e.g. "proj:arch:5").
  // Splitting on the first colon would misparse such modelIds.
  const idx = s.lastIndexOf(':');
  if (idx < 1) {
    throw new Error(`Invalid EntityRefString: "${s}" — expected "modelId:expressId"`);
  }
  const idPart = s.slice(idx + 1);
  // Reject empty/non-numeric expressId explicitly — Number('') is 0, which
  // would otherwise silently decode a truncated ref like "arch:" to expressId 0.
  if (!/^\d+$/.test(idPart)) {
    throw new Error(`Invalid expressId in EntityRefString: "${s}"`);
  }
  const expressId = Number(idPart);
  if (!Number.isFinite(expressId) || expressId < 0) {
    throw new Error(`Invalid expressId in EntityRefString: "${s}"`);
  }
  return { modelId: s.slice(0, idx), expressId };
}

// ============================================================================
// Model Types
// ============================================================================

export type SchemaVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

export interface ModelInfo {
  id: string;
  name: string;
  /** Alias for schemaVersion — convenient for scripts and eval expressions. */
  schema: SchemaVersion;
  schemaVersion: SchemaVersion;
  entityCount: number;
  fileSize: number;
  loadedAt: number;
}

/** Resolved project unit for one dimension, or `{ unresolved: true }` when the file's declaration cannot be read. */
export type ProjectUnitData =
  | { symbol: string; siScale: number; unresolved?: false }
  | { symbol?: undefined; siScale?: undefined; unresolved: true };

/** Project length, area and volume units derived from `IfcProject.UnitsInContext`. */
export interface ProjectUnitsData {
  length: ProjectUnitData;
  area: ProjectUnitData;
  volume: ProjectUnitData;
}

export interface FileAttachmentInfo {
  name: string;
  type: string;
  size: number;
  rowCount?: number;
  columns?: string[];
  hasTextContent: boolean;
}

// ============================================================================
// Entity Data (serializable — crosses sandbox/transport boundary)
// ============================================================================

export interface EntityData {
  ref: EntityRef;
  globalId: string;
  name: string;
  type: string;
  description: string;
  objectType: string;
}

export interface PropertySetData {
  name: string;
  globalId?: string;
  properties: PropertyData[];
}

export interface PropertyData {
  name: string;
  type: number;
  value: string | number | boolean | null;
}

export interface QuantitySetData {
  name: string;
  quantities: QuantityData[];
}

export interface QuantityData {
  name: string; type: number; value: number; // value as written, in its own Unit or else the project's
  explicitUnit?: string; explicitUnitSiScale?: number; explicitUnitUnresolved?: true; // own `Unit`: symbol and SI factor, or present but unreadable
}

export interface EntityAttributeData {
  name: string;
  value: string | number | boolean;
}

export interface ClassificationData {
  system?: string;
  identification?: string;
  name?: string;
  location?: string;
  description?: string;
  path?: string[];
  unresolved?: boolean; // classified, attributes unreadable — other fields `undefined` (#3948)
}

export interface MaterialLayerData {
  materialName?: string;
  thickness?: number;
  isVentilated?: boolean;
  name?: string;
  category?: string;
}

export interface MaterialProfileData {
  materialName?: string;
  name?: string;
  category?: string;
}

export interface MaterialConstituentData {
  materialName?: string;
  name?: string;
  fraction?: number;
  category?: string;
}

export interface MaterialData {
  type: 'Material' | 'MaterialLayerSet' | 'MaterialProfileSet' | 'MaterialConstituentSet' | 'MaterialList';
  name?: string;
  description?: string;
  category?: string;
  layers?: MaterialLayerData[];
  profiles?: MaterialProfileData[];
  constituents?: MaterialConstituentData[];
  materials?: Array<{ name: string; category?: string }>;
}

export interface TypePropertiesData {
  typeName: string;
  typeId: number;
  properties: PropertySetData[];
  /** The type's quantity sets (`IfcElementQuantity`); absent when it has none or the backend does not read them. */
  quantities?: QuantitySetData[];
}

export interface DocumentData {
  name?: string;
  description?: string;
  location?: string;
  identification?: string;
  purpose?: string;
  intendedUse?: string;
  revision?: string;
  confidentiality?: string;
}

/**
 * The related **objects** of an entity's structural relationships — never the
 * `IfcRel*` entities themselves:
 *
 * - `voids` — the `IfcOpeningElement`s that void this element
 *   (`IfcRelVoidsElement`, host → opening).
 * - `fills` — the `IfcOpeningElement` this element fills
 *   (`IfcRelFillsElement`, filler → opening).
 * - `groups` — the `IfcZone` / `IfcGroup` / `IfcSystem` it is assigned to.
 * - `connections` — the elements it is joined to.
 *
 * The field names are deliberately not EXPRESS names, and #2422 resolved to
 * keep them. IFC's own names for these traversals (`HasOpenings`, `FillsVoids`,
 * `HasAssignments`, `ConnectedTo` / `ConnectedFrom`) are INVERSE attributes
 * holding the `IfcRel*` entity, which is not what these arrays contain — so
 * "use the exact EXPRESS name" has no name to offer here. Renaming `voids` to
 * `openings` is not a fix either: `voids` **and** `fills` both hold
 * `IfcOpeningElement`s, and only the voids/fills pair — buildingSMART's own
 * vocabulary for the two directions — tells them apart. Pinned by
 * `packages/parser/test/relationship-field-semantics-2422.test.ts`.
 */
export interface EntityRelationshipsData {
  voids: Array<{ id: number; name?: string; type: string }>;
  fills: Array<{ id: number; name?: string; type: string }>;
  groups: Array<{ id: number; name?: string; type?: string }>;
  connections: Array<{ id: number; name?: string; type: string }>;
  /** Every graph edge touching the entity, preserving its exact IfcRel* class.
   * Optional for third-party backends compiled against the pre-#4205 shape. */
  relations?: Array<{
    relationshipId: number;
    relationshipType: string;
    direction: 'forward' | 'inverse';
    entity: { id: number; name?: string; type: string };
  }>;
}

// ============================================================================
// Query Types
// ============================================================================

export type ComparisonOp = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'contains' | 'exists' | 'matches'; // kept in step with FilterComparisonOp in @ifc-lite/query/filter-predicate.ts

export interface QueryFilter {
  psetName: string;
  propName: string;
  operator: ComparisonOp;
  value?: string | number | boolean;
}

export interface QueryDescriptor {
  modelId?: string;
  types?: string[];
  filters?: QueryFilter[];
  limit?: number;
  offset?: number;
}

// ============================================================================
// Viewer Types
// ============================================================================

export type ProjectionMode = 'perspective' | 'orthographic';

export interface CameraState {
  mode: ProjectionMode;
  position?: [number, number, number];
  target?: [number, number, number];
  up?: [number, number, number];
}

// ============================================================================
// Spatial Types
// ============================================================================

export interface AABB {
  min: [number, number, number];
  max: [number, number, number];
}

export interface SpatialPlane {
  normal: [number, number, number];
  distance: number;
}

export interface SpatialFrustum {
  planes: SpatialPlane[];
}

// ============================================================================
// Lens Types (re-export core types for SDK consumers)
// ============================================================================

import type { RGBAColor } from '@ifc-lite/lens';
export type { RGBAColor };

// ============================================================================
// Mutation Types
// ============================================================================

export interface MutationRecord {
  entityRef: EntityRef;
  psetName: string;
  propName: string;
  oldValue: string | number | boolean | null;
  newValue: string | number | boolean | null;
  timestamp: number;
}

/** Options for `bim.store.removeWithParts`. */
export interface RemoveWithPartsOptions {
  /** When `true`, compute `removed` and `kept` without modifying the model, history, revision, or dirty state. */
  preview?: boolean;
}

/** Result of `bim.store.removeWithParts`. */
export interface RemoveWithPartsResult {
  /** Elements removed (or that would be removed when `preview` is `true`): the whole and its removed parts, not helper records. */
  removed: EntityRef[];
  /** Parts under the target that stay in the model, each with its ref and a plain reason. */
  kept: Array<{ ref: EntityRef; reason: string }>;
  /** `true` when the call only previewed the removal and changed nothing. */
  preview: boolean;
}

// ============================================================================
// Event Types
// ============================================================================

export type BimEventType =
  | 'selection:changed'
  | 'visibility:changed'
  | 'model:loaded'
  | 'model:removed'
  | 'mutation:changed'
  | 'lens:changed';

export type BimEventData = {
  'selection:changed': { refs: EntityRef[] };
  'visibility:changed': Record<string, never>;
  /**
   * Sent once per model, when its data can be read. A viewer may draw and list the model earlier; until this event,
   * calls that read or change model data can throw. Models without IFC data (GLB, terrain, point cloud) are announced too.
   */
  'model:loaded': { model: ModelInfo };
  'model:removed': { modelId: string };
  'mutation:changed': { modelId: string; count: number };
  'lens:changed': { lensId: string | null };
};

export type BimEventHandler<T extends BimEventType> = (data: BimEventData[T]) => void;

// ============================================================================
// Transport Protocol
// ============================================================================

export interface SdkRequest {
  id: string;
  namespace: string;
  method: string;
  args: unknown[];
}

export interface SdkResponse {
  id: string;
  result?: unknown;
  error?: { message: string; stack?: string };
}

export interface SdkEvent {
  type: BimEventType;
  data: unknown;
}

// ============================================================================
// Schedule (4D), Structural, Cost, Authoring & Backend Contracts
//
// Schedule and structural shapes mirror `@ifc-lite/parser` so the SDK layer
// stays serializable across the sandbox/transport boundary without pulling the
// parser into consumer bundles.
// ============================================================================

export * from './schedule-types.js';
/** Why one `Values` slot of a load configuration carries no nested load. */
export * from './structural-types.js';
export * from './cost-types.js';
export * from './backend-extension-types.js';
export * from './store-element-params.js';
export * from './backend-types.js';
