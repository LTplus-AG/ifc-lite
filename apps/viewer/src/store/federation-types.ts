/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-model federation and model-lifecycle types for the viewer store.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type {
  CoordinateInfo,
  EntityWorldAabb,
  GeometryResult,
  ModelSpatialReference,
  PointCloudAsset,
} from '@ifc-lite/geometry';
import type { ModelLoadReportFields } from '../lib/loadReport'; // #3927 load report
import type { LandXmlSchema, LandXmlTinDocument } from '../hooks/ingest/landXmlSemantics.js';
import type { LandXmlGeorefAssumption } from '../hooks/ingest/landXmlGeorefAssumptions.js';
import type { GaussianSplatModel } from '../hooks/ingest/gaussianIngest.js';
import type { ModelSpatialPlacement } from '../hooks/ingest/federationAlign.js';
import type { ModelInstanceAlignment } from '../lib/geo/instance-alignment.js';

export type AuthoringOverlayChannel = 'command' | 'grids' | 'proposal' | 'scan'; // authoring ghost-mesh channels (#6232); 'proposal': reviewed AI authoring (P15A); 'scan': scan-to-BIM detections (#6894)

/**
 * Compound identifier for entities across multiple models.
 *
 * Structurally identical to `@ifc-lite/sdk`'s EntityRef, but
 * defined locally because the desktop app bundles viewer source
 * via tsconfig path aliases and does not declare `@ifc-lite/sdk`
 * as a workspace dep — re-exporting from the SDK breaks the
 * desktop Vite build with an unresolvable module. Keep the
 * shapes in sync manually; both packages exhaustively test
 * EntityRef-shaped values, so drift will surface at the
 * federation boundary.
 */
export interface EntityRef {
  modelId: string;
  expressId: number;
}

/** IFC schema version enum for type safety */
export type SchemaVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

export type GeometryLoadState =
  | 'pending'
  | 'opening'
  | 'streaming'
  | 'interactive'
  | 'complete'
  | 'error';

export type MetadataLoadState =
  | 'idle'
  | 'bootstrapping'
  | 'spatial-ready'
  | 'lazy'
  | 'querying'
  | 'complete'
  | 'error';

export type ModelSourceFile = File;

/**
 * A federated model's geometry as it stood before alignment re-baked it.
 * The whole set of channels `federationAlign.ts` overwrites — anything it
 * writes has to be in here or the restore is incomplete. Captured/restored
 * by the pair in `hooks/ingest/federationRealign.ts`. Invariant (#4970):
 * every array below is INDEX-ALIGNED with `geometryResult.meshes`; only
 * `growPreAlignment`/`prunePreAlignment` may change its length. */
export interface PreAlignmentSnapshot {
  /** Separate baseline so editing trusted meshes cannot shift display-only mesh slots. */
  displayOnly?: PreAlignmentSnapshot;
  /** One Float32Array per mesh, in `geometryResult.meshes` order. */
  positions: Float32Array[];
  /** Per mesh, sparse: `undefined` where the mesh carried no normals. Restored
   *  because alignment rotates normals in place, so repeated re-bakes would
   *  compound the rotation and drift the shading. */
  normals: (Float32Array | undefined)[];
  /**
   * Per mesh, sparse: the local-frame origin (`world = origin + position`),
   * `undefined` where the mesh carried none.
   *
   * Alignment folds each origin into the vertices and then ZEROES it — it does
   * not remove it — so there is no safe "leave the origin alone" reading of a
   * restore: leaving the zero misplaces the mesh by exactly the offset that was
   * folded in, which is the same damage as deleting it. Only putting the true
   * value back is correct. Measured at up to 54 m of displacement on the second
   * re-align of `Infra-Bridge.ifc`, and every model off the wasm local-frame
   * path carries origins.
   */
  origins: ([number, number, number] | undefined)[];
  /** Per inline point cloud, in `geometryResult.pointClouds` order: its origin
   *  and chunk (by reference; alignment replaces chunks, never mutates them).
   *  The RTC re-base and georeference alignment move clouds with the meshes
   *  (#10029), so a restore that put back only the meshes would split the model. */
  clouds?: { origin?: [number, number, number]; chunk: PointCloudAsset['chunk'] }[];
  /** The RTC/shift frame the positions are relative to, recovered before the
   *  new alignment is applied. */
  coordinateInfo: CoordinateInfo;
  /**
   * Per mesh, sparse: the per-entity world box (#1891), `undefined` where the
   * mesh carried none. Alignment REPLACES each box with one in the anchor's
   * frame, so a re-align run against already-aligned boxes would transform them
   * twice while the vertices started over from the snapshot — the box and its
   * mesh would part company again, silently.
   *
   * References, not copies: alignment never mutates a box in place, so the
   * snapshotted objects stay valid pre-alignment values.
   */
  geometryAabbs: (EntityWorldAabb | undefined)[];
  /**
   * `geometryResult.instancedGeometryAabbs`, where `undefined` is a VALUE — the
   * model had no instanced-only channel — and not a missing snapshot. Restoring
   * it unconditionally is what keeps capture and restore asking the same
   * question (#2005).
   */
  instancedGeometryAabbs: Map<number, EntityWorldAabb> | undefined;
}

/** Complete model container for federation */
export interface FederatedModel extends ModelLoadReportFields {
  hasOverlayCapacity?: boolean; // false when the overlay range is exhausted; unset counts as capacity.
  id: string; // UUID generated on load.
  name: string; // Display name (filename by default, user can rename)
  sourceFingerprint?: string; // Durable identity for persisted model filters.
  sourceContentHash?: string; // Full-content identity for workspace placements.
  sourceReadRefused?: boolean; // Explicit pre-acquisition refusal, distinct from a published load error (#10264).
  /** Parsed IFC data model */
  ifcDataStore: IfcDataStore | null;
  /** Non-IFC source semantics, kept outside the IFC data store by design; `terrainImagery` is imagery draped on it (#5942), provenance only. */
  landXmlDocument?: LandXmlTinDocument; terrainImagery?: import('../lib/terrain-imagery/drape-state.js').TerrainImageryDrape;
  /** How container rows hide/show their subtree (a Rhino layer, #10214); absent: rows act on all they stand for. */ containerVisibility?: import('../lib/container-visibility').ContainerVisibilityPlan;
  /** Truthful source schema; `schemaVersion` remains the compatibility store schema. */
  sourceSchema?: LandXmlSchema;
  /** Pre-tessellated geometry (with globalIds, not original expressIds) */
  geometryResult: GeometryResult | null;
  /** Format-neutral declared source frame for non-IFC geometry (LandXML/scans). */
  spatialReference?: ModelSpatialReference;
  /**
   * The LandXML georeferencing assumptions this model was ACTUALLY placed
   * under: each one was needed to align it and was chosen by the user (the
   * refusal's retry or the viewer settings). Absent when the placement rests
   * on declared CRSs alone, even if assumptions were enabled.
   */
  landXmlAssumptionsApplied?: readonly LandXmlGeorefAssumption[];
  /** IFC shared-height choice: true for omitted datums, unresolved for an unrecognized authored declaration. */
  ifcSharedVerticalDatumAssumed?: true | 'unresolved';
  /** Model-level visibility toggle */
  visible: boolean;
  /** UI collapse state in hierarchy panel */
  collapsed: boolean;
  schemaVersion: SchemaVersion; // IFC schema version
  loadedAt: number; // Load timestamp
  fileSize: number; // Original file size in bytes
  /** Original source handle used for explicit reload/reposition operations. */
  sourceFile?: ModelSourceFile;
  /**
   * Live File System Access handle captured when the model was opened on a
   * Chromium browser, via the picker (`showOpenFilePicker`) or by drag-drop
   * (`DataTransferItem.getAsFileSystemHandle`), through the toolbar, the
   * empty-state open, the command palette, or Add Model. Unlike `sourceFile`
   * (a frozen snapshot of the bytes at pick time), this can be re-read with
   * `getFile()` to pull the current on-disk contents, powering the "Refresh"
   * action (issue #1345). Absent for the `<input type="file">` fallback
   * (Firefox/Safari/insecure context), cache-restored models, and IFCX-composed
   * layers. Held in memory only; never serialized to cache.
   */
  sourceHandle?: FileSystemFileHandle;
  /** A model the processing server already processed: opened by reference, so there are no source bytes and no `sourceFile`. */
  processedModel?: import('@/lib/processed-model').ProcessedModelRecord;
  /** ID offset for this model (from FederationRegistry).
   * All mesh expressIds are globalIds = originalExpressId + idOffset
   * Use this to convert back to original IDs for property lookup
   */
  idOffset: number;
  /** Highest local expressId this model owns (reverse resolvers bound its global ids at `idOffset + maxExpressId`); after a later model's clamp, the published end, which can sit below the store's highest id. */
  maxExpressId: number;
  /** Unified ingest lifecycle state. */
  loadState?: 'pending' | 'streaming-geometry' | 'hydrating-metadata' | 'complete' | 'error';
  /** Present only on a retained-kernel load (#7955 M2): shape-only, with every unpublished product listed. */
  retainedGeometry?: import('./retainedGeometry.js').RetainedGeometrySummary;
  /** Of a streamed model: which objects can't be shown, wherever the camera goes (#14800). Absent until there are any. */
  streamingUnshown?: import('@/lib/unbounded/unbounded-unshown-objects').UnshownCounts;
  /** True when opened via read-only unbounded OPFS/WebGPU streaming (#13165). */
  isUnboundedStreaming?: boolean;
  /** Of a streamed model: parts of the picture stay out because there is no room for them on the GPU. */
  streamingPartsMissing?: boolean;
  /** Geometry-first readiness for large desktop loads. */
  geometryLoadState?: GeometryLoadState;
  /** Metadata availability state for lazy desktop loads. */
  metadataLoadState?: MetadataLoadState;
  /** True once the model is visibly interactive in the viewport. */
  interactiveReady?: boolean;
  /** Cache hit that published its metadata at the reopen mark; geometry restore not yet finished (lib/geometry-restore-gate.ts). */
  geometryRestorePending?: boolean;
  /** Cache state for the current load session. */
  cacheState?: 'none' | 'hit' | 'miss' | 'writing';
  /** Optional load error for this model. */
  loadError?: string | null;
  /**
   * Renderer handle for a streamed point cloud (LAS/LAZ) attached to
   * this model. Stored as a plain number so the field stays JSON-safe.
   * The viewport's removal effect calls `renderer.removePointCloudAsset`
   * when the model is dropped from the store.
   */
  pointCloudHandleId?: number;
  /** Resident Gaussian capture (#8565): the exact renderer-issued handle with its
   * uncalibrated placement and summary. Freed by `gaussianAssets` with the model. */
  gaussianSplat?: GaussianSplatModel;
  /**
   * This model's geometry as it stood before federation alignment re-baked it
   * into the anchor's viewer frame, or `undefined` when no alignment is applied
   * — a single-model load, the federation anchor itself, or a model that was
   * restored back into its own frame.
   *
   * ONE object rather than a field per channel, on purpose. Every channel here
   * is something the alignment overwrites, and a restore that puts back some of
   * them and not others is the defect this whole path keeps producing (#2005
   * lost the world boxes, #2007 the anchor, and the local-frame origins were
   * never captured at all). Grouping them makes "positions but no origins"
   * unrepresentable instead of merely unreachable: capture and restore cannot
   * drift apart, because there is one value to write and one to read.
   */
  preAlignment?: PreAlignmentSnapshot;
  /**
   * The model's original pre-rebase coordinate frame, recorded once when
   * `convergeFederationRtcFrame` first rebases the model or its `preAlignment`
   * onto a shared federation RTC anchor (#15099). Kept immutable across anchor
   * switches and subsequent realignments so overlay parsers stay in the model's
   * native small-coordinate frame instead of quantizing against a distant anchor.
   */
  nativeCoordinateInfo?: CoordinateInfo;
  /**
   * The anchor placement this model's geometry was re-baked into, set with a
   * `same-crs` or `reprojected` status and absent otherwise. Pinning another
   * anchor moves no mesh until a re-align, so anything placed next to the
   * meshes (the selected centreline, #9229) maps through this record, not
   * through the anchor the federation would pick now.
   */
  alignmentReference?: ModelSpatialPlacement;
  /**
   * The model's own georeference that alignment used; set and cleared together
   * with `alignmentReference`. A georeference edit moves no mesh until a
   * re-align either, so an element meshed again goes through this record, not
   * through the georeference as it is edited by then (#14950).
   */
  alignmentSource?: ModelSpatialReference;
  /**
   * Where the model's GPU-instanced parts are drawn after that alignment
   * (#14862). Their shard bytes stay as loaded, so this record is what moves
   * them; set and cleared together with `alignmentReference`.
   */
  instanceAlignment?: ModelInstanceAlignment;
  /**
   * How this model was placed in the current federation:
   *   - `'anchor'`       — this model drives the world frame, no alignment
   *   - `'same-crs'`     — vertex transform applied (shared projected CRS)
   *   - `'reprojected'`  — per-vertex proj4 hop into the anchor's CRS
   *   - `'identity'`     — same CRS and same MapConversion → no change needed
   *   - `'failed'`       — alignment could not be computed; model rendered in
   *                        its own local frame and likely at the wrong real
   *                        world position
   *   - `'none'`         — single-model load, first georeferenced model, or a
   *                        model that could not take part in the last
   *                        federation re-align (no geometry, or no georeference)
   */
  federationAlignmentStatus?: 'anchor' | 'same-crs' | 'reprojected' | 'identity' | 'failed' | 'none';
}
