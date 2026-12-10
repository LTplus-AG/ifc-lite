/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drawing2D Generator - High-level orchestrator for 2D drawing generation
 *
 * Combines all components:
 * - Section cutting (GPU or CPU)
 * - Edge extraction
 * - Hidden line removal
 * - Hatching
 * - SVG export
 */

import type { MeshData } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
import type {
  SectionConfig,
  SectionAxis,
  Drawing2D,
  DrawingLine,
  ProfileEntry,
  MeshOutline2D,
} from './types.js';
import { createSectionConfig } from './section-config.js';
import { HatchGenerator } from './hatch-generator.js';
import { SVGExporter } from './svg-exporter.js';
import type { SVGExportOptions } from './svg-exporter.js';
import { GPUSectionCutter } from './gpu-section-cutter.js';
import { meshArraySource, type DrawingMeshSource } from './drawing-mesh-source.js';
import { DrawingSession } from './drawing-session.js';
import type { LikeCutKey } from './cut-join.js';
import { storeyCutElevation, type StoreyCut } from './storey-cut.js';
import { generateWithPlanSymbols, type PlanSymbolOptions } from './symbols/opening-symbols.js';
import type { LevelStorey, LevelMarkerOptions } from './level-markers.js';

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

export interface GeneratorOptions {
  /** Use GPU acceleration if available */
  useGPU: boolean;
  /** Include hidden lines in output */
  includeHiddenLines: boolean;
  /** Include projection lines (visible geometry beyond cut) */
  includeProjection: boolean;
  /** Include silhouettes and feature edges */
  includeEdges: boolean;
  /** Merge collinear line segments */
  mergeLines: boolean;
  /**
   * Optional winding-robust outline provider (the Rust `meshOutline2d` WASM
   * binding, issue #979). When supplied, non-extruded geometry projects via
   * this footprint outline instead of the normal-based mesh silhouette (which
   * ifc-lite's unreliable winding can break). Return `null` to fall back to
   * silhouette extraction for that mesh.
   *
   * CARDINAL planes only: the callback receives just (axis, flipped) and its
   * output is in cardinal projection space, so on a custom (face-picked)
   * plane the generator bypasses it and uses the plane-aware silhouette path
   * instead (PR #2644 review).
   */
  outlineProvider?: (mesh: MeshData, axis: SectionAxis, flipped: boolean) => MeshOutline2D | null;
  /**
   * Pre-projected lines merged in BEFORE the hidden-line stage (issue #2042):
   * the section RIM of a CPU half-space clip. Build them with
   * `projectWorldLineSeeds`, never a hand-rolled projection — they must share
   * this config's plane basis and view-depth convention.
   *
   * They are classified alongside the projection lines even though they carry
   * `category: 'cut'`: cutter-produced cut lines sit in the plane at view
   * depth 0 and can never be occluded, but on an oblique 3D view a rim edge
   * can sit behind other geometry and must print dashed.
   */
  extraLines?: DrawingLine[];
  /**
   * Which cut polygons draw as one region where they touch (no mitre line at
   * an L corner, no line across a T): a key per polygon, alike when equal,
   * `null` never joined. Defaults to `sameMaterialCutKey` (walls, slabs, roofs
   * and columns, each with its own kind, of one `IfcMaterial` id). `false`
   * draws every polygon's own outline, as before. Polygons stay one per
   * element and layer; a joined one carries `DrawingPolygon.outline`.
   */
  likeCuts?: LikeCutKey | false;
  /** Optional opt-in bound on hidden-line depth-buffer pixel size in model units (`0`/omitted keeps 1024 px). */
  maxPixelSize?: number;
  /** Optional cap on total hidden-line depth-buffer pixels added by `maxPixelSize` (`0` disables the cap). */
  maxPixels?: number;
  /** Progress callback */
  onProgress?: (stage: string, progress: number) => void;
  /** Abandons the drawing between batches: the promise rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * Storeys to mark with level markers (#12707). Opt-in: unset, the drawing
   * carries none. Only a cardinal vertical section or elevation gets them; see
   * `withLevelMarkers`. Applied when the drawing is finished, on a batch session
   * (`beginDrawing`) as on `generateFromSource`.
   */
  levelStoreys?: readonly LevelStorey[];
  /** How the level markers are drawn and labelled (with `levelStoreys`). */
  levelMarkerOptions?: LevelMarkerOptions;
}

const DEFAULT_OPTIONS: GeneratorOptions = {
  useGPU: true,
  includeHiddenLines: true,
  includeProjection: true,
  includeEdges: true,
  mergeLines: true,
};

export interface GeneratorProgress {
  stage: 'cutting' | 'polygons' | 'edges' | 'hidden' | 'merging' | 'complete';
  progress: number;
  message: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// DRAWING GENERATOR CLASS
// ═══════════════════════════════════════════════════════════════════════════

export class Drawing2DGenerator {
  private gpuCutter: GPUSectionCutter | null = null;
  private hatchGenerator = new HatchGenerator();
  private svgExporter = new SVGExporter();

  private gpuDevice: GPUDevice | null = null;
  private initialized = false;

  /**
   * Initialize the generator with optional GPU device
   */
  async initialize(gpuDevice?: GPUDevice): Promise<void> {
    if (gpuDevice) {
      this.gpuDevice = gpuDevice;
      this.gpuCutter = new GPUSectionCutter(gpuDevice);
      await this.gpuCutter.initialize(100000); // Initial capacity
    }
    this.initialized = true;
  }

  /**
   * Generate a complete 2D drawing from a resident mesh array. Type-library
   * geometry (`geometryClass` 1/2) is left out, as in the viewer's Model view.
   */
  async generate(
    meshes: MeshData[],
    config: SectionConfig,
    options: Partial<GeneratorOptions> = {},
    profiles?: ProfileEntry[],
  ): Promise<Drawing2D> {
    return this.generateFromSource(meshArraySource(selectModelMeshes(meshes)), config, options, profiles);
  }

  /**
   * Generate a complete 2D drawing from a replayable source (#10264), in at
   * most two passes and without holding the source's meshes: see
   * `DrawingMeshSource`. The result equals `generate` over one pass's meshes.
   * An error thrown by the source (a stale or replaced generation) or an
   * aborted `options.signal` rejects the drawing; nothing partial is returned.
   */
  async generateFromSource(
    source: DrawingMeshSource,
    config: SectionConfig,
    options: Partial<GeneratorOptions> = {},
    profiles?: ProfileEntry[],
  ): Promise<Drawing2D> {
    const session = this.beginDrawing(config, options, profiles);
    try {
      for await (const batch of source.pass('geometry')) await session.addGeometry(batch);
      const needs = session.endGeometry();
      if (needs.depthRaster || needs.openSurfaceEntities.size > 0) {
        for await (const batch of source.pass('occlusion')) session.addOcclusion(batch);
      }
      return session.finish();
    } catch (error) {
      session.cancel();
      throw error;
    }
  }

  /**
   * Start one drawing fed batch by batch (see `DrawingSession`): for callers
   * that lease geometry chunk by chunk. `generateFromSource` drives the same.
   */
  beginDrawing(config: SectionConfig, options: Partial<GeneratorOptions> = {}, profiles?: readonly ProfileEntry[]): DrawingSession {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    // GPU path. Falls back to CPU when a custom (face-picked) plane is active
    // because GPUSectionCutter still assumes cardinal axes.
    const gpuCutter = opts.useGPU && this.gpuDevice && !config.plane.customPlane ? this.gpuCutter : null;
    return new DrawingSession(config, opts, profiles, gpuCutter);
  }

  /**
   * Export drawing to SVG string
   */
  exportSVG(drawing: Drawing2D, options?: SVGExportOptions): string {
    return this.svgExporter.export(drawing, options);
  }

  /**
   * Generate hatching lines for cut polygons
   */
  generateHatching(drawing: Drawing2D): DrawingLine[] {
    const hatchResults = this.hatchGenerator.generateHatches(
      drawing.cutPolygons,
      drawing.config.scale
    );

    const hatchLines: DrawingLine[] = [];
    for (const result of hatchResults) {
      for (const hatchLine of result.lines) {
        hatchLines.push({
          line: hatchLine.line,
          category: 'annotation',
          visibility: 'visible',
          entityId: hatchLine.entityId,
          ifcType: hatchLine.ifcType,
          modelIndex: hatchLine.modelIndex,
          depth: 0,
        });
      }
    }

    return hatchLines;
  }

  /**
   * Dispose GPU resources
   */
  dispose(): void {
    if (this.gpuCutter) {
      this.gpuCutter.destroy();
      this.gpuCutter = null;
    }
    this.gpuDevice = null;
    this.initialized = false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CONVENIENCE FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Quick helper to generate a floor plan. `elevation` is the render-frame Y of
 * the cut, or a {@link StoreyCut} height above a storey floor, which is moved
 * into that frame with {@link storeyCutElevation}. With `openingSymbols`, a
 * door swing uses the element's total height and a window frame requires a
 * mesh piece that spans the cut. With `stairArrows`, each drawn stair flight
 * that rises along one straight run gets a walking-line UP arrow over its drawn
 * treads; see {@link PlanSymbolOptions.stairArrows} (#12694).
 */
export async function generateFloorPlan(
  meshes: MeshData[],
  elevation: number | StoreyCut,
  options?: Partial<GeneratorOptions> & PlanSymbolOptions
): Promise<Drawing2D> {
  const cutY = typeof elevation === 'number'
    ? elevation
    : storeyCutElevation(elevation.storeyElevation, elevation.cutHeight, elevation.frame);
  const generator = new Drawing2DGenerator();
  try {
    await generator.initialize();
    const config = createSectionConfig('y', cutY, { projectionDepth: 3, scale: 100 });
    // Select the Model-view meshes first: dropping symbolized doors and windows
    // must not change which type-library geometry generate() keeps.
    return await generateWithPlanSymbols(selectModelMeshes(meshes), config, options, (drawn) => generator.generate(drawn, config, options));
  } finally {
    generator.dispose();
  }
}

/**
 * Quick helper to generate a section or elevation. With `openingSymbols`, a door or window facing the view gets
 * its dashed opening lines (`planSymbols` of kind `opening-lines`, #13064); see {@link PlanSymbolOptions}.
 */
export async function generateSection(
  meshes: MeshData[],
  axis: 'x' | 'z',
  position: number,
  options?: Partial<GeneratorOptions> & PlanSymbolOptions
): Promise<Drawing2D> {
  const generator = new Drawing2DGenerator();
  try {
    await generator.initialize();

    const config = createSectionConfig(axis, position, {
      projectionDepth: 10,
      scale: 100,
    });

    return await generateWithPlanSymbols(meshes, config, options, (drawn) => generator.generate(drawn, config, options));
  } finally {
    generator.dispose();
  }
}
