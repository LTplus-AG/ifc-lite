/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC-Lite bridge - initializes and manages IFC-Lite WASM for geometry processing
 * Replaces web-ifc-bridge.ts with native IFC-Lite implementation (1.9x faster)
 *
 * The handle lifecycle, trap recovery and engine switches live in
 * `IfcLiteBridgeEngine`; overlay queries live in `IfcLiteBridgeOverlays`.
 * This class adds profile extraction and export operations.
 */

import { createLogger } from '@ifc-lite/data';
import { runDomainExport } from './domain-export-call.js';
import type { KmzAltitudeMode } from './types.js';
import type { HbjsonStats } from './hbjson-stats.js';
import * as energyExport from './energy-export-bridge.js';
import { callExportLandXmlTerrain, type LandXmlTerrainExport, type LandXmlTerrainExportOptions } from './landxml-terrain-export.js';
import type { GeometryDiagnostics } from './diagnostics.js';
import type { ExtrusionDefinitions, SweptDiskDescriptions } from './analytic-descriptions.js';
import { IfcLiteBridgeOverlays } from './ifc-lite-bridge-overlays.js';
import type {
  IfcAPI,
  SymbolicRepresentationCollection,
  SymbolicPolyline,
  SymbolicCircle,
  ProfileCollection,
  ProfileEntryJs,
  GridAxisCollection,
} from '@ifc-lite/wasm';

export type {
  SymbolicRepresentationCollection,
  SymbolicPolyline,
  SymbolicCircle,
  ProfileCollection,
  ProfileEntryJs,
  GridAxisCollection,
};

const log = createLogger('Geometry');

export class IfcLiteBridge extends IfcLiteBridgeOverlays {
  /**
   * Extract raw profile polygons from all IfcExtrudedAreaSolid building elements.
   *
   * Returns profile outlines + placement transforms for clean 2D projection
   * without the tessellation artifacts that EdgeExtractor produces.
   *
   * @param content    Raw IFC file text.
   * @param modelIndex Federation model index (use 0 for single-model files).
   */
  extractProfiles(content: string, modelIndex: number = 0): ProfileCollection {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      const collection = this.ifcApi.extractProfiles(content, modelIndex);
      log.debug(`Extracted ${collection.length} profiles`, { operation: 'extractProfiles' });
      return collection;
    } catch (error) {
      log.error('Failed to extract profiles', error, {
        operation: 'extractProfiles',
        data: { contentLength: content.length },
      });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /** Exact authored swept-disk definitions and measurements in IFC world metres. */
  extractSweptDiskDescriptions(content: Uint8Array, ids?: Uint32Array): SweptDiskDescriptions {
    return this.runExport('extractSweptDiskDescriptions', content, (api) => api.extractSweptDiskDescriptions(content, ids) as SweptDiskDescriptions);
  }

  /** Exact authored extrusion sources and their world-space product occurrences. */
  extractExtrusionDefinitions(content: Uint8Array, ids?: Uint32Array): ExtrusionDefinitions {
    return this.runExport('extractExtrusionDefinitions', content, (api) => api.extrusionDefinitions(content, ids));
  }

  /**
   * Export the render geometry in `content` as a Wavefront OBJ string.
   * `isolated`: `undefined` ⇒ no filter; empty `Uint32Array` ⇒ active but matching nothing.
   * Throws `NO_RENDER_GEOMETRY` when no mesh is written.
   */
  exportObj(
    content: Uint8Array,
    includeNormals = true,
    hidden: Uint32Array = new Uint32Array(),
    isolated: Uint32Array | undefined = undefined,
  ): Uint8Array {
    return this.runExport('exportObj', content, (api) =>
      api.exportObj(content, includeNormals, hidden, isolated),
    );
  }

  /** Run the Rust geometry pass and return its diagnostics. */
  diagnoseGeometry(content: Uint8Array): GeometryDiagnostics | undefined {
    return this.runExport('diagnoseGeometry', content,
      (api) => (api.diagnoseGeometry(content) as GeometryDiagnostics | undefined) ?? undefined);
  }

  doorTopology(content: Uint8Array, from?: number, to?: number, spatial = false): string {
    return this.runExport('doorTopology', content, (api) => api.doorTopology(content, from, to, spatial));
  }

  /**
   * Export render geometry as binary glTF (GLB). `emissive` self-illuminates each
   * material (#1427); `nameByGlobalId` names one node per element by GlobalId (#9011,
   * wasm `exportGlbNamedByGlobalId`).
   * `isolated`: `undefined` ⇒ no filter; empty `Uint32Array` ⇒ active but
   * matching nothing, i.e. hide every mesh — don't collapse the two (#4328).
   */
  exportGlb(
    content: Uint8Array,
    includeMetadata = false,
    hidden: Uint32Array = new Uint32Array(),
    isolated: Uint32Array | undefined = undefined,
    hiddenTypesCsv = '',
    lit = true, emissive = false, nameByGlobalId = false,
  ): Uint8Array {
    return this.runExport('exportGlb', content, (api) =>
      (nameByGlobalId ? api.exportGlbNamedByGlobalId : api.exportGlb).call(api, content, includeMetadata, hidden, isolated, hiddenTypesCsv, lit, emissive),
    );
  }

  /**
   * Export tabular CSV. `mode` ∈ {`'entities'`, `'properties'`, `'quantities'`};
   * empty `delimiter` ⇒ `,`; `includeProperties` adds flattened `Pset_Prop` columns.
   */
  exportCsv(
    content: Uint8Array,
    mode: 'entities' | 'properties' | 'quantities' | 'spatial' = 'entities',
    delimiter = ',',
    includeProperties = false,
  ): Uint8Array {
    return this.runExport('exportCsv', content, (api) =>
      api.exportCsv(content, mode, delimiter, includeProperties),
    );
  }

  /** Export structured JSON (array of entity objects with typed property values). */
  exportJson(
    content: Uint8Array,
    pretty = false,
    includeProperties = true,
    includeQuantities = true,
  ): Uint8Array {
    return this.runExport('exportJson', content, (api) =>
      api.exportJson(content, pretty, includeProperties, includeQuantities),
    );
  }

  planSectionExport(content: Uint8Array, planes: string, trim: boolean): string {
    return this.runExport('planSectionExport', content, api => api.planSectionExport(content, planes, trim));
  }
  /** Plan coordinate compatibility patches; all domain math remains in Rust. */
  planMapConversionNormalization(content: Uint8Array): string {
    return this.runExport('planMapConversionNormalization', content, api => api.planMapConversionNormalization(content));
  }

  /**
   * Re-serialize the model in `content` to a STEP/IFC string (P1: base
   * re-serialization + reference-closed subset). Empty `schema` preserves the source;
   * `included` distinguishes no filter (`undefined`) from an active empty filter (#4659).
   */
  exportStep(
    content: Uint8Array,
    schema = '',
    included: Uint32Array | undefined = undefined,
    mutationsJson = '',
  ): Uint8Array {
    return this.runExport('exportStep', content, (api) =>
      api.exportStep(content, schema, included, mutationsJson),
    );
  }

  /** Like {@link exportStep}; also returns what the file holds otherwise than given (#14870). */
  exportStepWithWarnings(
    content: Uint8Array, schema = '', included: Uint32Array | undefined = undefined, mutationsJson = '',
  ): { content: Uint8Array; warnings: string[] } {
    return this.runExport('exportStepWithWarnings', content, (api) =>
      api.exportStepWithWarnings(content, schema, included, mutationsJson),
    );
  }

  /** Merge several IFC models into one STEP/IFC string (flat bytes + per-model lengths). */
  exportMerged(concatenated: Uint8Array, lengths: Uint32Array, schema = ''): Uint8Array {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      return this.ifcApi.exportMerged(concatenated, lengths, schema);
    } catch (error) {
      log.error('Failed to exportMerged', error, { operation: 'exportMerged' });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /** Export IFC5/IFCX (USD-style node graph). */
  exportIfcx(content: Uint8Array, onlyKnownProperties = true, pretty = false): Uint8Array {
    return this.runExport('exportIfcx', content, (api) =>
      api.exportIfcx(content, onlyKnownProperties, pretty),
    );
  }

  /** Export OpenUSD (`.usda` ASCII) — a real Z-up USD stage (geometry-backed).
   * Throws `NO_RENDER_GEOMETRY` for a model with no render geometry. */
  exportUsd(content: Uint8Array): Uint8Array {
    return this.runExport('exportUsd', content, (api) => api.exportUsd(content));
  }

  /**
   * Export JSON-LD (`@graph` of `ifc:` nodes). Empty `context` ⇒ buildingSMART IFC4 OWL.
   * `included` distinguishes no filter (`undefined`) from an active empty filter and
   * otherwise applies an express-id allowlist like the OBJ/glTF/STEP exporters (#4659).
   */
  exportJsonld(
    content: Uint8Array,
    context = '',
    includeProperties = true,
    includeQuantities = false,
    pretty = false,
    included: Uint32Array | undefined = undefined,
  ): Uint8Array {
    return this.runExport('exportJsonld', content, (api) =>
      api.exportJsonld(content, context, includeProperties, includeQuantities, pretty, included),
    );
  }

  /**
   * Assemble a GLB from already-produced meshes (flattened parallel arrays) — no
   * re-meshing. Used by the viewer, which already holds the meshes on the GPU.
   *
   * `worldMatrix` is the frame the meshes were baked in (#7734): 16 finite
   * numbers, a column-major 4x4 in IFC Z-up metres with `world = M * baked`
   * (`renderFrameWorldMatrix` in `@ifc-lite/geometry/world-frame`). The GLB root
   * carries it so a georeferenced model exports where the from-bytes export
   * puts it. Omit it for a model that was not shifted.
   */
  exportGlbFromMeshes(
    positions: Float32Array,
    normals: Float32Array,
    indices: Uint32Array,
    vertexCounts: Uint32Array,
    indexCounts: Uint32Array,
    colors: Float32Array,
    origins: Float64Array,
    expressIds: Uint32Array,
    includeMetadata: boolean,
    lit = true,
    emissive = false,
    worldMatrix?: ArrayLike<number>,
    finishes?: Float32Array,
  ): Uint8Array {
    const api = this.getApi();
    try {
      return api.exportGlbFromMeshes(
        positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, includeMetadata, lit, emissive,
        worldMatrix ? Float64Array.from(worldMatrix) : undefined,
        finishes,
      );
    } catch (error) {
      log.error('Failed to exportGlbFromMeshes', error, { operation: 'exportGlbFromMeshes' });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /**
   * Demesher: simplify already-produced element meshes (flattened parallel
   * arrays, one record per MeshData entry) at per-element levels 1-5. Returns
   * the wasm `SimplifiedMeshes` result object (render meshes in the boundary
   * Y-up convention + IFC-local file-unit geometry per element).
   */
  simplifyMeshes(
    expressIds: Uint32Array,
    levels: Uint8Array,
    positions: Float32Array,
    normals: Float32Array,
    indices: Uint32Array,
    vertexCounts: Uint32Array,
    indexCounts: Uint32Array,
    origins: Float64Array,
    localToWorld: Float64Array,
    localToWorldPresent: Uint8Array,
    rtcX: number,
    rtcY: number,
    rtcZ: number,
    unitScale: number,
    yUp: boolean,
  ) {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      return this.ifcApi.simplifyMeshes(
        expressIds, levels, positions, normals, indices, vertexCounts, indexCounts,
        origins, localToWorld, localToWorldPresent, rtcX, rtcY, rtcZ, unitScale, yUp,
      );
    } catch (error) {
      log.error('Failed to simplifyMeshes', error, { operation: 'simplifyMeshes' });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /**
   * Build a Google-Earth-ready KMZ directly from already-produced meshes (flattened
   * parallel arrays). The model is embedded as COLLADA (`model.dae`) — the only
   * `<Model>` format Google Earth loads — with emission-lit, double-sided materials
   * (#1427). `xAxisAbscissa`/`xAxisOrdinate` are the `IfcMapConversion` grid-north
   * components (pass `undefined` for heading 0). `altitudeMode` selects the KML
   * vertical placement (`'clampToGround'` default rests on the terrain and ignores
   * `altitude`; `'absolute'` places the origin at `altitude` metres MSL).
   */
  exportKmzFromMeshes(
    positions: Float32Array,
    normals: Float32Array,
    indices: Uint32Array,
    vertexCounts: Uint32Array,
    indexCounts: Uint32Array,
    colors: Float32Array,
    origins: Float64Array,
    latitude: number,
    longitude: number,
    altitude: number,
    xAxisAbscissa: number | undefined,
    xAxisOrdinate: number | undefined,
    name: string,
    altitudeMode?: KmzAltitudeMode,
  ): Uint8Array {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      return this.ifcApi.exportKmzFromMeshes(
        positions, normals, indices, vertexCounts, indexCounts, colors, origins,
        latitude, longitude, altitude, xAxisAbscissa, xAxisOrdinate, name, altitudeMode,
      );
    } catch (error) {
      log.error('Failed to exportKmzFromMeshes', error, { operation: 'exportKmzFromMeshes' });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /** HBJSON (Honeybee) export; see `energy-export-bridge.ts` for the contract. */
  exportHbjson(content: Uint8Array, name: string): Uint8Array {
    return this.runExport('exportHbjson', content, (api) => energyExport.callExportHbjson(api, content, name));
  }

  /** Like {@link exportHbjson}; also returns `HbjsonStats` coverage counts (see `energy-export-bridge.ts`). */
  exportHbjsonWithStats(content: Uint8Array, name: string): { content: Uint8Array; stats: HbjsonStats } {
    return this.runExport('exportHbjsonWithStats', content, (api) =>
      energyExport.callExportHbjsonWithStats(api, content, name),
    );
  }

  /** IFC terrain → LandXML 1.2; see `landxml-terrain-export.ts`. Refusals throw `TERRAIN_REFUSED:`. */
  exportLandXmlTerrain(content: Uint8Array, productIds: Uint32Array, options: LandXmlTerrainExportOptions): LandXmlTerrainExport {
    return this.runExport('exportLandXmlTerrain', content, (api) => callExportLandXmlTerrain(api, content, productIds, options));
  }

  /** DFJSON (Dragonfly) export; see `energy-export-bridge.ts` for the contract. */
  exportDfjson(content: Uint8Array, name: string): string {
    return this.runExport('exportDfjson', content, (api) => energyExport.callExportDfjson(api, content, name));
  }

  /**
   * Shared wrapper for the domain-format exporters: init guard + structured error
   * logging + fatal-wasm-error marking, mirroring the other bridge entry points.
   */
  private runExport<T>(op: string, content: Uint8Array, run: (api: IfcAPI) => T): T {
    return runDomainExport(this.ifcApi, op, content, run, error => {
      if (this.isWasmRuntimeError(error)) this.recordWasmRuntimeTrap();
    });
  }
}
