/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Backend namespace contracts, `BimBackend`, transport interfaces, and
 * prototype-safe wire dispatch for `@ifc-lite/sdk`.
 */

import type {
  ProfiledBeamInStoreParams,
  ProfiledColumnInStoreParams,
  ProfiledMemberInStoreParams,
} from '@ifc-lite/create';
import type { SectionPlane } from './section-plane.js';
import type { StructuralBackendMethods } from './structural-types.js';
import type { ScheduleBackendMethods } from './schedule-types.js';
import type { CostBackendMethods } from './cost-types.js';
import type { SpacesBackendMethods, StyleBackendMethods } from './backend-extension-types.js';
import type { StoreAuthoringBackendMethods } from './store-authoring-types.js';
import type {
  AddColumnInStoreParams,
  AddWallInStoreParams,
  AddSlabInStoreParams,
  AddBeamInStoreParams,
  AddDoorInStoreParams,
  AddWindowInStoreParams,
  AddSpaceInStoreParams,
  AddRoofInStoreParams,
  AddPlateInStoreParams,
  AddMemberInStoreParams,
} from './store-element-params.js';
import type {
  AABB,
  BimEventType,
  CameraState,
  ClassificationData,
  DocumentData,
  EntityAttributeData,
  EntityData,
  EntityRef,
  EntityRelationshipsData,
  FileAttachmentInfo,
  MaterialData,
  ModelInfo,
  ProjectUnitsData,
  PropertySetData,
  QuantitySetData,
  QueryDescriptor,
  RGBAColor,
  SdkEvent,
  SdkRequest,
  SdkResponse,
  SpatialFrustum,
  TypePropertiesData,
} from './types.js';

// ============================================================================
// Backend Namespace Interfaces (typed method contracts per adapter)
// ============================================================================

export interface ModelBackendMethods {
  list(): ModelInfo[];
  activeId(): string | null;
  units?(modelId?: string): ProjectUnitsData | null;
  bounds?(ref: EntityRef): Promise<AABB | null>;
  loadIfc(content: string, filename: string): void;
}
export interface QueryBackendMethods {
  entities(descriptor: QueryDescriptor): EntityData[];
  /** Host-specific: entities matching the active advanced filter, or `null` when none is active (not the same as zero matches). */
  entitiesMatchingActiveFilter(): EntityData[] | null;
  entityData(ref: EntityRef): EntityData | null;
  attributes(ref: EntityRef): EntityAttributeData[];
  properties(ref: EntityRef): PropertySetData[];
  quantities(ref: EntityRef): QuantitySetData[];
  /** Optional owning-project length/area/volume units for `ref`; falls back to `model.units(ref.modelId)` when absent. */
  entityUnits?(ref: EntityRef): ProjectUnitsData | null;
  classifications(ref: EntityRef): ClassificationData[];
  materials(ref: EntityRef): MaterialData | null;
  typeProperties(ref: EntityRef): TypePropertiesData | null;
  documents(ref: EntityRef): DocumentData[];
  relationships(ref: EntityRef): EntityRelationshipsData;
  related(ref: EntityRef, relType: string, direction: 'forward' | 'inverse'): EntityRef[];
  /**
   * Optional single-walk decomposition traversal over `IfcRelAggregates` and
   * `IfcRelNests`. Used by `bim.decomposes(ref, { transitive: true })` so
   * backends resolve unsaved relationship edits once for the whole walk.
   * Always returns the descendants of every level, nearest first, each once,
   * without `ref` itself. A backend that can only give direct parts must leave
   * this out: the SDK then walks level by level through `related`.
   */
  decomposes?(ref: EntityRef, options: { transitive: true }): EntityRef[];
}

export interface SelectionBackendMethods {
  get(): EntityRef[];
  set(refs: EntityRef[]): void;
}

export interface VisibilityBackendMethods {
  hide(refs: EntityRef[]): void;
  show(refs: EntityRef[]): void;
  isolate(refs: EntityRef[]): void;
  reset(): void;
}
export interface ViewerBackendMethods {
  colorize(refs: EntityRef[], color: RGBAColor): void;
  colorizeAll(batches: Array<{ refs: EntityRef[]; color: RGBAColor }>): void;
  /** Omitted refs reset all overrides; an explicit empty list is a no-op. */
  resetColors(refs?: EntityRef[]): void;
  flyTo(refs: EntityRef[]): void;
  setSection(section: SectionPlane | null): void;
  getSection(): SectionPlane | null;
  /** Several cutting planes; optional, `bim.viewer` falls back to `setSection` / `getSection`. */
  setSections?(sections: SectionPlane[]): void;
  getSections?(): SectionPlane[];
  addSection?(section: SectionPlane): string | null;
  removeSection?(id: string): boolean;
  setCamera(state: Partial<CameraState>): void;
  getCamera(): CameraState;
  /**
   * Translation from the frame `getCamera()`/`setCamera()` work in to the
   * IFC world coordinates of the loaded model(s), `[x, y, z]` in IFC Z-up
   * metres. A viewer shifts large-coordinate (georeferenced) models towards
   * the origin before drawing them, so its camera is not in world
   * coordinates; `bim.bcf.createViewpoint()` adds this offset and
   * `bim.bcf.extractViewpointState()` subtracts it, so BCF viewpoints are in
   * world coordinates as the BCF standard requires (#4879). Optional: a
   * backend without a shifted frame omits it, which means no offset.
   */
  getRenderFrameOffset?(): [number, number, number];
}

export interface MutateBackendMethods {
  setProperty(ref: EntityRef, psetName: string, propName: string, value: string | number | boolean, dataType?: string): void;
  /** Set a root IFC attribute; pass `'$'` to clear an optional attribute to STEP unset (`$`). */
  setAttribute(ref: EntityRef, attrName: string, value: string): void;
  deleteProperty(ref: EntityRef, psetName: string, propName: string): void;
  batchBegin(label: string): void;
  batchEnd(label: string): void;
  undo(modelId: string): boolean;
  redo(modelId: string): boolean;
}

/**
 * Document-level edits — adding, removing, and editing positional STEP
 * arguments on entities in a parsed `IfcDataStore`. Complements the
 * property/attribute-level edits exposed by `MutateBackendMethods`.
 *
 * Implementations route into a per-model `MutablePropertyView` overlay so
 * the underlying store buffer is never mutated; changes materialise on
 * the next `bim.export.ifc()`.
 */
export interface StoreBackendMethods extends StoreAuthoringBackendMethods {
  addEntity(modelId: string, def: { type: string; attributes: unknown[] }): EntityRef;
  removeEntity(ref: EntityRef): boolean;
  setPositionalAttribute(ref: EntityRef, index: number, value: unknown): void;
  /**
   * High-level builders: drop an element into an existing parsed model,
   * anchored to a target IfcBuildingStorey. Each emits the full STEP
   * sub-graph (placement → profile → solid → representation +
   * IfcRelContainedInSpatialStructure / IfcRelAggregates for spaces)
   * into the overlay so the element appears alongside the existing
   * model on export.
   */
  addColumn(modelId: string, storeyExpressId: number, params: AddColumnInStoreParams | ProfiledColumnInStoreParams): EntityRef;
  addWall(modelId: string, storeyExpressId: number, params: AddWallInStoreParams): EntityRef & { notices?: string[] };
  addSlab(modelId: string, storeyExpressId: number, params: AddSlabInStoreParams): EntityRef;
  addBeam(modelId: string, storeyExpressId: number, params: AddBeamInStoreParams | ProfiledBeamInStoreParams): EntityRef;
  addDoor(modelId: string, storeyExpressId: number, params: AddDoorInStoreParams): EntityRef;
  addWindow(modelId: string, storeyExpressId: number, params: AddWindowInStoreParams): EntityRef;
  addSpace(modelId: string, storeyExpressId: number, params: AddSpaceInStoreParams): EntityRef;
  addRoof(modelId: string, storeyExpressId: number, params: AddRoofInStoreParams): EntityRef;
  addPlate(modelId: string, storeyExpressId: number, params: AddPlateInStoreParams): EntityRef;
  addMember(modelId: string, storeyExpressId: number, params: AddMemberInStoreParams | ProfiledMemberInStoreParams): EntityRef;
}

export interface SpatialBackendMethods {
  queryBounds(modelId: string, bounds: AABB): EntityRef[];
  raycast(modelId: string, origin: [number, number, number], direction: [number, number, number]): EntityRef[];
  queryFrustum(modelId: string, frustum: SpatialFrustum): EntityRef[];
}

export interface ExportBackendMethods {
  csv(refs: unknown, options: unknown): string;
  json(refs: unknown, columns: unknown): Record<string, unknown>[];
  ifc(refs: EntityRef[] | undefined, options: unknown): string | Uint8Array; // `undefined` = no isolation filter (whole model); `[]` never arrives (#4738)
  download(content: string | Uint8Array, filename: string, mimeType: string): void;
  /**
   * Export the model's `IfcSpace` volumes as a Honeybee HBJSON energy/daylight model.
   * Optional — present only on geometry-capable backends (CLI / browser, which carry the
   * wasm engine); the data-only SDK never meshes, so it delegates here.
   */
  hbjson?(name?: string): Promise<string>;
  /**
   * Export the model's `IfcSpace` volumes as a Dragonfly DFJSON energy model (extruded
   * `Room2D` plates). Optional — present only on geometry-capable backends.
   */
  dfjson?(name?: string): Promise<string>;
  /**
   * Export the model as a phone-ready, uncompressed 64-byte-aligned USDZ archive.
   * Optional — present only on geometry-capable backends.
   */
  usdz?(options?: import('@ifc-lite/export').UsdzExportOptions): Promise<Uint8Array>;
  /**
   * Export the model for daylight simulation as Radiance files (.rad, .sky, .pts, .rif).
   * Optional — present only on geometry-capable backends.
   */
  radiance?(options?: import('@ifc-lite/export').RadianceExportOptions): Promise<import('@ifc-lite/export').RadianceExportResult>;
}

export interface LensBackendMethods {
  presets(): unknown[];
  create(config: unknown): unknown;
  activate(lensId: string): void;
  deactivate(): void;
  getActive(): string | null;
}

export interface FilesBackendMethods {
  list(): FileAttachmentInfo[];
  text(name: string): string | null;
  csv(name: string): Record<string, string>[] | null;
  csvColumns(name: string): string[];
}

// ============================================================================
// Backend Interface (implemented by local store or remote proxy)
// ============================================================================

/**
 * Abstraction over the viewer's internal state — SDK namespaces use this.
 *
 * Each namespace is a typed property with methods matching the adapter contract.
 * SDK namespace classes call backend.query.entities(...) instead of dispatch().
 *
 * BimHost (wire protocol) uses dispatchToBackend() to route string-based
 * SdkRequests to the typed namespace methods.
 */
export interface BimBackend {
  readonly model: ModelBackendMethods;
  readonly query: QueryBackendMethods;
  readonly selection: SelectionBackendMethods;
  readonly visibility: VisibilityBackendMethods;
  readonly viewer: ViewerBackendMethods;
  readonly mutate: MutateBackendMethods;
  readonly store: StoreBackendMethods;
  readonly spatial: SpatialBackendMethods;
  readonly export: ExportBackendMethods;
  readonly lens: LensBackendMethods;
  readonly files: FilesBackendMethods;
  readonly schedule: ScheduleBackendMethods;
  /** IFC 5D cost reads, when the backend retains loaded source bytes. */
  readonly cost?: CostBackendMethods;
  /** Structural analysis reads, when supported by the backend. */
  readonly structural?: StructuralBackendMethods;
  /** Space derivation — present only on local backends with store access. */
  readonly spaces?: SpacesBackendMethods;
  /** Persistent colouring and georeferencing read/write — present only on local backends with store access. */
  readonly style?: StyleBackendMethods;
  /** Validate IDS XML against the active local model when supported. */
  validateModelIds?(xml: string, signal?: AbortSignal): Promise<import('@ifc-lite/ids').IDSValidationReport>;
  readonly georef?: import('./georef/types.js').GeoreferencingBackendMethods;
  /** Subscribe to viewer events */
  subscribe(event: BimEventType, handler: (data: unknown) => void): () => void;
}

/**
 * Route a string-based SdkRequest to the appropriate typed method on a BimBackend.
 * Used by BimHost for wire protocol compatibility.
 *
 * Security: namespace/method come straight off the wire. Use `Object.hasOwn`
 * lookups so an attacker can't reach prototype members (`__proto__`,
 * `constructor`, `toString`, …) or methods inherited from a host class.
 */
export function dispatchToBackend(backend: BimBackend, namespace: string, method: string, args: unknown[]): unknown {
  if (!Object.prototype.hasOwnProperty.call(backend, namespace)) {
    throw new Error(`Unknown namespace '${namespace}'`);
  }
  const ns: unknown = Reflect.get(backend, namespace);
  if (!ns || typeof ns !== 'object') {
    throw new Error(`Unknown namespace '${namespace}'`);
  }
  if (!Object.prototype.hasOwnProperty.call(ns, method)) {
    throw new Error(`Unknown method '${namespace}.${method}'`);
  }
  const fn: unknown = Reflect.get(ns, method);
  if (typeof fn !== 'function') {
    throw new Error(`Unknown method '${namespace}.${method}'`);
  }
  return Reflect.apply(fn, ns, args ?? []);
}

// ============================================================================
// SDK Context Options
// ============================================================================

export interface BimContextOptions {
  /** Direct backend for local (embedded) mode */
  backend?: BimBackend;
  /** Transport for remote (connected) mode */
  transport?: Transport;
}

export interface Transport {
  send(request: SdkRequest): Promise<SdkResponse>;
  subscribe(handler: (event: SdkEvent) => void): () => void;
  close(): void;
}
