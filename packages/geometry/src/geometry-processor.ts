/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public `GeometryProcessor` facade: adds overlay queries, analytic geometry
 * extractors, diagnostics, door topology, and domain exporters on top of
 * `GeometryProcessorStreaming` and `GeometryProcessorCore`.
 */

import { safeUtf8Decode } from '@ifc-lite/data';
import type { ExtrusionDefinitions, SweptDiskDescriptions } from './analytic-descriptions.js';
import { GeometryProcessorStreaming } from './geometry-processor-streaming.js';
import { parseGridAxesViaBridge } from './geometry-wasm-streaming.js';
import { packGlbMeshBuffers } from './glb-mesh-buffers.js';
import type { HbjsonStats } from './hbjson-stats.js';
import type { LandXmlTerrainExport, LandXmlTerrainExportOptions } from './landxml-terrain-export.js';
import { exportMerged, planMapConversionNormalization, planSectionExport } from './map-normalization-capability.js';
import { exportKmzFromMeshesViaBridge, simplifyMeshesViaBridge } from './mesh-simplify-kmz.js';
import type { RtcFrame } from './rtc-frame.js';
import type { GridAxis, KmzAltitudeMode, MeshData, SimplifyMeshesResult } from './types.js';

export class GeometryProcessor extends GeometryProcessorStreaming {
  /**
   * Parse symbolic representations (Plan, Annotation, FootPrint) from IFC content
   * These are pre-authored 2D curves for architectural drawings (door swings, window cuts, etc.)
   * @param buffer IFC file buffer
   * @returns Collection of symbolic polylines and circles
   */
  parseSymbolicRepresentations(
    buffer: Uint8Array,
    frame?: RtcFrame,
  ): import('@ifc-lite/wasm').SymbolicRepresentationCollection | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    // SAB-safe: caller may pass a SharedArrayBuffer-backed view, which
    // both Firefox and Chromium reject in raw `TextDecoder.decode`.
    const content = safeUtf8Decode(buffer);
    return this.bridge.parseSymbolicRepresentations(content, frame);
  }

  /**
   * Parse IfcAlignment directrix curves into a flat Float32Array of 3D
   * line-list vertices `[x0,y0,z0, x1,y1,z1, …]` in renderer Y-up world space
   * (RTC-subtracted, metres). Rendered as thin lines (not a ribbon mesh) to
   * match IfcGrid / IfcAnnotation. Feed straight to `renderer.setLineOverlay('alignment', …)`.
   * @param buffer IFC file buffer
   * @returns Flat line-list vertices, or null if not initialized
   */
  parseAlignmentLines(buffer: Uint8Array, frame?: RtcFrame): Float32Array | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    // SAB-safe: caller may pass a SharedArrayBuffer-backed view, which
    // both Firefox and Chromium reject in raw `TextDecoder.decode`.
    const content = safeUtf8Decode(buffer);
    return this.bridge.parseAlignmentLines(content, frame);
  }

  /**
   * Parse `IfcGrid` / `IfcGridAxis` into a flat Float32Array of 3D line-list
   * vertices `[x0,y0,z0, x1,y1,z1, …]` (one segment per straight axis, several
   * for a curved one) in renderer Y-up world space (RTC-subtracted, metres) —
   * the same frame the streamed meshes render in, so grids overlay the model by
   * construction (issue #945). Feed to `setLineOverlay('grid', …)`, NOT
   * `'annotation'` (it expands bounds, #967).
   * @param buffer IFC file buffer
   * @returns Flat line-list vertices, or null if not initialized
   */
  parseGridLines(buffer: Uint8Array, frame?: RtcFrame): Float32Array | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    const content = safeUtf8Decode(buffer);
    return this.bridge.parseGridLines(content, frame);
  }

  /**
   * Parse `IfcGrid` / `IfcGridAxis` into structured per-axis data (tag +
   * points) in renderer Y-up world space (RTC-subtracted, metres). Use when
   * you also need the axis tags to render grid bubbles / labels (issue #945).
   *
   * Returns plain {@link GridAxis} objects (the underlying zero-copy WASM
   * collection is consumed internally), or null if not initialized.
   * @param buffer IFC file buffer
   */
  parseGridAxes(buffer: Uint8Array, frame?: RtcFrame): GridAxis[] | null {
    return parseGridAxesViaBridge(this.bridge, buffer, frame);
  }

  /** IFC Z-up swept-disk curves in metres; omitted IDs select all, empty IDs none; null until init. */
  extractSweptDiskDescriptions(buffer: Uint8Array, ids?: Uint32Array): SweptDiskDescriptions | null {
    return this.bridge?.isInitialized() ? this.bridge.extractSweptDiskDescriptions(buffer, ids) : null;
  }

  /** Exact extrusion sources in file units and world-metre uses; omitted IDs select all, empty IDs none; null until init. */
  extractExtrusionDefinitions(buffer: Uint8Array, ids?: Uint32Array): ExtrusionDefinitions | null {
    return this.bridge?.isInitialized() ? this.bridge.extractExtrusionDefinitions(buffer, ids) : null;
  }

  /** Extract IfcExtrudedAreaSolid profiles and transforms for 2D projection.
   * `modelIndex` is the federation index; null until initialized. */
  extractProfiles(buffer: Uint8Array, modelIndex: number = 0): import('@ifc-lite/wasm').ProfileCollection | null {
    if (!this.bridge?.isInitialized()) return null;
    // SAB-safe: caller may pass a SharedArrayBuffer-backed view, which
    // both Firefox and Chromium reject in raw `TextDecoder.decode`.
    const content = safeUtf8Decode(buffer);
    return this.bridge.extractProfiles(content, modelIndex);
  }

  /** Rust domain exporters return bytes to avoid V8 string-size limits; decode
   * text with TextDecoder. They return null before init(). `isolated`:
   * undefined selects all; an empty array hides every mesh. Keep distinct.
   * No written mesh throws `NO_RENDER_GEOMETRY`, as `exportGlb` does. */
  exportObj(
    buffer: Uint8Array,
    includeNormals = true,
    hidden: Uint32Array = new Uint32Array(),
    isolated: Uint32Array | undefined = undefined,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportObj(buffer, includeNormals, hidden, isolated);
  }

  /**
   * Export render geometry as a binary GLB. Fails closed: a model whose visible
   * mesh set is empty throws the typed `NO_RENDER_GEOMETRY` error (match with
   * `isNoRenderGeometryError`) instead of returning a valid but empty GLB.
   *
   * `nameByGlobalId` (default `false`) makes each element one top-level node
   * named by its IFC `GlobalId`, with its mesh parts as children, so tools
   * that identify objects by node name can map them back to the element
   * (#9011). Placement, geometry and materials are unchanged.
   */
  exportGlb(
    buffer: Uint8Array,
    includeMetadata = false,
    hidden: Uint32Array = new Uint32Array(),
    isolated: Uint32Array | undefined = undefined,
    hiddenTypesCsv = '',
    lit = true,
    emissive = false,
    nameByGlobalId = false,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportGlb(buffer, includeMetadata, hidden, isolated, hiddenTypesCsv, lit, emissive, nameByGlobalId);
  }

  diagnoseGeometry(buffer: Uint8Array): import('./diagnostics.js').GeometryDiagnostics | undefined {
    return this.bridge?.isInitialized() ? this.bridge.diagnoseGeometry(buffer) : undefined;
  }

  /** Read the hosted door graph or a route in its known connections as JSON. Requires the WASM bridge. */
  doorTopology(buffer: Uint8Array, from?: number, to?: number, spatial = false): string {
    if (this.isNative) throw new Error('Door topology requires the WASM bridge.');
    if (!this.bridge?.isInitialized()) throw new Error('IFC-Lite not initialized. Call init() first.');
    return this.bridge.doorTopology(buffer, from, to, spatial);
  }

  exportCsv(
    buffer: Uint8Array,
    mode: 'entities' | 'properties' | 'quantities' | 'spatial' = 'entities',
    delimiter = ',',
    includeProperties = false,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportCsv(buffer, mode, delimiter, includeProperties);
  }

  exportJson(
    buffer: Uint8Array,
    pretty = false,
    includeProperties = true,
    includeQuantities = true,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportJson(buffer, pretty, includeProperties, includeQuantities);
  }

  exportJsonld(
    buffer: Uint8Array,
    context = '',
    includeProperties = true,
    includeQuantities = false,
    pretty = false,
    included: Uint32Array | undefined = undefined,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportJsonld(buffer, context, includeProperties, includeQuantities, pretty, included);
  }
  /** Canonical Rust export plans; unsupported platforms refuse explicitly. */
  planSectionExport(buffer: Uint8Array, planes: string, trim: boolean): string { return planSectionExport(this.bridge, this.platformBridge, buffer, planes, trim); }
  planMapConversionNormalization(buffer: Uint8Array): string { return planMapConversionNormalization(this.bridge, this.platformBridge, buffer); }
  exportStep(
    buffer: Uint8Array,
    schema = '',
    included: Uint32Array | undefined = undefined,
    mutationsJson = '',
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportStep(buffer, schema, included, mutationsJson);
  }

  /** Like {@link exportStep}; also returns what the file holds otherwise than given, such as a rounded value. */
  exportStepWithWarnings(
    buffer: Uint8Array, schema = '', included: Uint32Array | undefined = undefined, mutationsJson = '',
  ): { content: Uint8Array; warnings: string[] } | null {
    return this.bridge?.isInitialized() ? this.bridge.exportStepWithWarnings(buffer, schema, included, mutationsJson) : null;
  }

  exportIfcx(buffer: Uint8Array, onlyKnownProperties = true, pretty = false): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportIfcx(buffer, onlyKnownProperties, pretty);
  }

  /** Export OpenUSD (`.usda` ASCII) — a real Z-up USD stage (geometry-backed).
   * No render geometry throws `NO_RENDER_GEOMETRY`, as `exportGlb` does. */
  exportUsd(buffer: Uint8Array): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportUsd(buffer);
  }

  /** Merge several IFC models (raw byte buffers) into one STEP/IFC UTF-8 byte buffer. */
  exportMerged(buffers: Uint8Array[], schema = ''): Uint8Array | null {
    return exportMerged(this.bridge, buffers, schema);
  }

  /**
   * Assemble a GLB from already-produced meshes (no re-meshing) — the viewer path.
   * Flattens `MeshData[]` into the wasm binding's parallel arrays. The caller passes
   * exactly the meshes it wants emitted (its own visibility filtering). `lit` emits
   * standard PBR materials that shade from normals; `false` ⇒ flat
   * `KHR_materials_unlit` (the historical look — #1321). `emissive` self-illuminates
   * each material at its base colour (core glTF `emissiveFactor`) so renderers with
   * no ambient/IBL — Google Earth — don't render it near-black (#1427). `worldMatrix` =
   * `renderFrameWorldMatrix(coordinateInfo)`: restored on the GLB root (#7734). */
  exportGlbFromMeshes(meshes: MeshData[], includeMetadata = false, lit = true, emissive = false, worldMatrix?: ArrayLike<number>): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    const { positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, finishes } = packGlbMeshBuffers(meshes);
    return this.bridge.exportGlbFromMeshes(
      positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, includeMetadata, lit, emissive, worldMatrix, finishes,
    );
  }

  /**
   * Demesher: simplify already-produced element meshes at per-element levels
   * (1-4 = cavity removal + clustering at 0.5/0.25/0.10/0.03 triangle ratio,
   * 5 = bounding box). Pass ALL of the target elements' MeshData records
   * (per-material submeshes included); non-occurrence records (type-library
   * shapes) are ignored. Returns replacement meshes (swap into the scene via
   * `removeMeshesForEntities` + `addMeshes`) plus each element's geometry in
   * its IFC object-placement frame in file units, for `applySimplifiedGeometry`.
   *
   * `originShift` is the FULL shift of the meshes in IFC Z-up metres, which is
   * `renderFrameWorldOffset(coordinateInfo)`, not `coordinateInfo.originShift`
   * (#16107); `unitScale` is metres per project length unit (defaults to 1 = metres).
   * Returns null if the wasm bridge is not initialized.
   */
  simplifyMeshes(
    meshes: MeshData[],
    levels: ReadonlyMap<number, number>,
    options: { originShift?: { x: number; y: number; z: number }; unitScale?: number } = {},
  ): SimplifyMeshesResult | null {
    if (!this.bridge?.isInitialized()) return null;
    return simplifyMeshesViaBridge(this.bridge, meshes, levels, options);
  }

  exportKmzFromMeshes(
    meshes: MeshData[],
    latitude: number,
    longitude: number,
    altitude: number,
    xAxisAbscissa: number | undefined,
    xAxisOrdinate: number | undefined,
    name = 'IFC Model',
    altitudeMode?: KmzAltitudeMode,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return exportKmzFromMeshesViaBridge(
      this.bridge, meshes, latitude, longitude, altitude, xAxisAbscissa, xAxisOrdinate, name, altitudeMode,
    );
  }

  /** Export the `IfcSpace` volumes in `buffer` as Honeybee HBJSON. Null if not initialized. */
  exportHbjson(buffer: Uint8Array, name: string): Uint8Array | null {
    return this.bridge?.isInitialized() ? this.bridge.exportHbjson(buffer, name) : null;
  }

  /** Export terrain products (express ids) as LandXML 1.2. Null if not initialized; a refusal throws `TERRAIN_REFUSED:`. */
  exportLandXmlTerrain(buffer: Uint8Array, productIds: Uint32Array, options: LandXmlTerrainExportOptions = {}): LandXmlTerrainExport | null {
    return this.bridge?.isInitialized() ? this.bridge.exportLandXmlTerrain(buffer, productIds, options) : null;
  }

  /** Like {@link exportHbjson}; also returns `HbjsonStats`. Null if not initialized. */
  exportHbjsonWithStats(buffer: Uint8Array, name: string): { content: Uint8Array; stats: HbjsonStats } | null {
    return this.bridge?.isInitialized() ? this.bridge.exportHbjsonWithStats(buffer, name) : null;
  }

  /**
   * Export the `IfcSpace` volumes in `buffer` as a Dragonfly DFJSON string
   * (Ladybug Tools energy model — extruded `Room2D` plates). Returns null if
   * not initialized.
   *
   * WASM path only, deliberately: like {@link exportHbjson} and the other
   * analytic readers here (`extractProfiles`, `parseGridLines`,
   * `parseSymbolicRepresentations`, …) this reads `this.bridge` and so returns
   * null under `isNative`. That is not an oversight specific to DFJSON —
   * `IPlatformBridge` declares no energy export at all, and the native path
   * needs a Tauri host (`isTauri()` requires `window.__TAURI_INTERNALS__`),
   * which no longer ships: the desktop app is decommissioned and the repo
   * carries no `src-tauri`. Giving DFJSON a native route alone would single out
   * one of eight methods for a constraint the whole family shares.
   *
   * @param buffer IFC file buffer
   * @param name Model identifier / display name
   */
  exportDfjson(buffer: Uint8Array, name: string): string | null {
    return this.bridge?.isInitialized() ? this.bridge.exportDfjson(buffer, name) : null;
  }
}
