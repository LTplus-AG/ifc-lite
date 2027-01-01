/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DemeshSession — interactive selective mesh simplification with deferred
 * IFC export (the "demesher").
 *
 * Workflow (one session per loaded model):
 *   1. `simplify(expressIds)` — each call escalates the selection one level
 *      (1-4 = cavity removal + vertex-clustering decimation at
 *      0.5/0.25/0.10/0.03 triangle ratio, 5 = bounding box). Simplification
 *      ALWAYS re-runs from the ORIGINAL meshes at the new level — quality
 *      never degrades cumulatively, and `reset()` is trivial. The returned
 *      render meshes go straight into the scene:
 *      `scene.removeMeshesForEntities(ids)` + `scene.addMeshes(renderMeshes)`.
 *   2. `exportIfc()` — separately, when the user is done: loads the original
 *      bytes into a store, swaps each simplified element's representation
 *      for an `IfcTriangulatedFaceSet` (via `applySimplifiedGeometry`),
 *      prunes the orphaned geometry, and writes the lighter IFC. IFC2X3
 *      sources are upconverted to IFC4 first (`IfcTriangulatedFaceSet` is
 *      IFC4+).
 *
 * The model file is parsed at most twice per session (once for meshes, or to
 * check the ones the caller supplies, and once at export); button presses
 * between those touch only mesh data in wasm.
 */

import {
  GeometryProcessor,
  type MeshData,
  type SimplifiedElementMesh,
} from '@ifc-lite/geometry';
import { GEOM_CLASS_OCCURRENCE, geometryClassOf } from '@ifc-lite/geometry/geometry-class';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { indexSource, toArrayBuffer, type SourceIndex } from './demesh-cuts.js';
import type { RenderFrameInfo } from './demesh-frame.js';
import { DemeshProof, listed } from './demesh-proof.js';
import { elementLengthScales } from './element-length-scales.js';
import { collectExportMeshes } from './export-geometry.js';
import { StepExporter } from './step-exporter.js';
import {
  applySimplifiedGeometry,
  type DemeshApplyReport,
  type SimplifiedElementGeometry,
} from './demesh-writer.js';

export interface DemeshSessionOptions {
  /**
   * Meshes from a load of exactly these bytes, with their `coordinateInfo`. After an export, load the new file again.
   * Elements with openings are still simplified as the file has them. When omitted, the session meshes the bytes itself.
   */
  meshes?: MeshData[];
  /**
   * `coordinateInfo` of that load, from its `complete` event or `process()` result. A complete one is trusted. Without
   * both shifts the session throws if the meshes do not fit the file. If you moved them yourself, include that move.
   */
  coordinateInfo?: RenderFrameInfo;
  /** @deprecated Pass `coordinateInfo`. Alone it is refused unless it puts the meshes where the file has them. */
  originShift?: { x: number; y: number; z: number };
  /** Metres per length unit of every element; read from the file, per project, when omitted. */
  unitScale?: number;
  /**
   * Reuse an initialized processor (with `meshes`, the one that made them: its detail is used). With instancing
   * enabled, self-loading meshes on the main thread; pass `enableInstancing: false` for workers and `gpuParametric: false` for flat meshes.
   */
  geometryProcessor?: GeometryProcessor;
}

export interface DemeshSimplifyResult {
  /** Replacement render meshes for the scene (one per simplified element). */
  renderMeshes: MeshData[];
  /** Per-element outcome, including the level now applied. */
  elements: Array<{
    expressId: number;
    level: number;
    trisBefore: number;
    trisAfter: number;
    cavitiesDropped: number;
  }>;
  /** Elements this call did not change: they keep the shape and the level they had. */
  skipped: Array<{ expressId: number; reason: string }>;
}

export interface DemeshExportResult {
  bytes: Uint8Array;
  report: DemeshApplyReport;
  /** True when an IFC2X3 source was upconverted to IFC4 for the export. */
  upconverted: boolean;
  bytesBefore: number;
  bytesAfter: number;
}

export class DemeshSession {
  private readonly source: Uint8Array;
  private readonly options: Omit<DemeshSessionOptions, 'meshes'>;
  private ownedProcessor: GeometryProcessor | null = null;
  private generation = 0;
  private meshes: MeshData[] | null = null;
  private frame: RenderFrameInfo;
  // Single-flight guards: concurrent calls (rapid button presses) must share
  // ONE processor init / meshing pass / unit-scale scan. The promises are
  // sticky on rejection too — a fatal wasm init failure stays terminal for
  // the session instead of spawning a second doomed processor.
  private gpPromise: Promise<GeometryProcessor> | null = null;
  private meshesPromise: Promise<MeshData[]> | null = null;
  private unitScalePromise: Promise<(expressId: number) => number> | null = null;
  private index: Promise<SourceIndex> | null = null;
  private proof: DemeshProof;
  /** expressId -> state of the CURRENT simplification (from-original). */
  private readonly applied = new Map<number, SimplifiedElementMesh>();

  constructor(source: Uint8Array | ArrayBuffer, options: DemeshSessionOptions = {}) {
    this.source = source instanceof Uint8Array ? source : new Uint8Array(source);
    // Only `meshes` holds the supplied ones, so that destroy() lets go of them.
    const { meshes, ...rest } = options;
    this.options = rest;
    this.meshes = meshes ?? null;
    this.frame = rest.coordinateInfo ?? { originShift: rest.originShift };
    this.proof = new DemeshProof(this.source, rest, meshes !== undefined, () => this.ensureIndex());
  }

  /** The level currently applied to an element (0 = untouched). */
  levelOf(expressId: number): number {
    return this.applied.get(expressId)?.level ?? 0;
  }

  /**
   * The coordinate-frame shift of the meshes this session works with (the
   * supplied `coordinateInfo.originShift`, or the own load's after self-meshing).
   * A viewer whose scene uses a different anchor (multi-model federation
   * with a shared RTC) translates render-mesh origins by the difference.
   */
  getOriginShift(): { x: number; y: number; z: number } {
    return { ...(this.frame.originShift ?? { x: 0, y: 0, z: 0 }) };
  }

  /**
   * The ORIGINAL mesh records of `expressIds` (session frame, untouched by
   * any simplification) — lets a viewer restore an element's real geometry
   * in the scene after `reset()`. Meshes the source on first use.
   */
  async originalMeshesFor(expressIds: number[]): Promise<MeshData[]> {
    const meshes = await this.ensureMeshes();
    const wanted = new Set(expressIds);
    return meshes.filter((m) => wanted.has(m.expressId));
  }

  /** Express ids currently carrying simplified geometry. */
  simplifiedIds(): number[] {
    return [...this.applied.keys()];
  }

  /**
   * Snapshot the current replacements for `applySimplifiedGeometry`, in IFC
   * object coordinates and file units. Copies the buffers without running
   * simplification. Later calls to simplify, reset or destroy leave it intact.
   * An opening that still cuts an element with its original shape is left out, with a warning on the console.
   */
  getSimplifiedGeometry(): ReadonlyArray<Readonly<SimplifiedElementGeometry>> {
    const { geometry, warnings } = this.geometryForExport(true);
    for (const warning of warnings) console.warn(`DemeshSession: ${warning}`);
    return geometry;
  }

  private geometryForExport(copyBuffers: boolean) {
    const kept = this.proof.stillCutting(this.applied);
    const geometry = [...this.applied.values()].filter((el) => !kept.has(el.expressId)).map((el): SimplifiedElementGeometry => ({
      expressId: el.expressId,
      positions: copyBuffers ? el.localPositions.slice() : el.localPositions,
      indices: copyBuffers ? el.localIndices.slice() : el.localIndices,
      color: copyBuffers ? el.render.color.slice() : el.render.color,
    }));
    const warnings = kept.size ? [`kept the original shape of ${kept.size} opening(s), because they cut an element that keeps its own: ${listed([...kept])}`] : [];
    return { geometry, kept, warnings };
  }

  /**
   * Simplify `expressIds` at `level`, or — when `level` is omitted — one
   * level past each element's current one (the button behavior: press,
   * press again, ...; capped at 5).
   */
  async simplify(expressIds: number[], level?: number): Promise<DemeshSimplifyResult> {
    if (expressIds.length === 0) return { renderMeshes: [], elements: [], skipped: [] };
    const generation = this.generation;
    const meshes = await this.ensureMeshes();
    this.checkGeneration(generation);
    const unitScaleOf = await this.ensureUnitScale();
    this.checkGeneration(generation);
    const gp = await this.ensureProcessor();
    this.checkGeneration(generation);

    const fixed = level === undefined ? undefined : Number.isFinite(level) ? Math.min(5, Math.max(1, Math.round(level))) : 1;
    const levels = new Map(expressIds.map((id) => [id, fixed ?? Math.min(5, this.levelOf(id) + 1)]));
    const originShift = meshes.some((m) => levels.has(m.expressId)) ? await this.proof.worldOffset(gp, meshes, this.frame) : undefined;
    this.checkGeneration(generation);
    const { records, cutMeshes, skipped } = originShift
      ? await this.proof.select(gp, meshes, originShift, levels) : { records: [], cutMeshes: [], skipped: [] };
    this.checkGeneration(generation);
    // Always simplify from the ORIGINAL records of the selection, those of one length unit together: the replacements
    // are written in the units of the element's own project (#14634).
    const levelsByScale = new Map<number, Map<number, number>>();
    for (const [id, elementLevel] of levels) {
      const scale = unitScaleOf(id);
      let group = levelsByScale.get(scale);
      if (!group) levelsByScale.set(scale, group = new Map());
      group.set(id, elementLevel);
    }
    const outputs = [...levelsByScale].map(([unitScale, group]) => {
      const out = gp.simplifyMeshes(records.filter((m) => group.has(m.expressId)), group, { originShift, unitScale });
      if (!out) throw new Error('DemeshSession.simplify: geometry processor is not initialized');
      return out;
    });

    const open = this.proof.keepHoles(outputs.flatMap((out) => out.elements), cutMeshes);
    const result: DemeshSimplifyResult = {
      renderMeshes: [], elements: [], skipped: [...skipped, ...open.skipped, ...outputs.flatMap((out) => out.skipped)],
    };
    for (const el of open.elements) {
      this.applied.set(el.expressId, el);
      result.renderMeshes.push(el.render);
      const { expressId, level: applied, trisBefore, trisAfter, cavitiesDropped } = el;
      result.elements.push({ expressId, level: applied, trisBefore, trisAfter, cavitiesDropped });
    }
    return result;
  }

  /**
   * Forget the simplification state for `expressIds` (all when omitted).
   * The caller restores the elements' original meshes in the scene.
   */
  reset(expressIds?: number[]): void {
    if (!expressIds) {
      this.applied.clear();
      return;
    }
    for (const id of expressIds) this.applied.delete(id);
  }

  /**
   * The `n` heaviest elements by triangle count — demesh candidates for the
   * UI. Requires meshes (supplied or produced on first `simplify`).
   */
  async heaviest(n: number): Promise<Array<{ expressId: number; triangles: number }>> {
    const meshes = await this.ensureMeshes();
    const byElement = new Map<number, number>();
    for (const m of meshes) {
      if (geometryClassOf(m) !== GEOM_CLASS_OCCURRENCE) continue;
      byElement.set(m.expressId, (byElement.get(m.expressId) ?? 0) + m.indices.length / 3);
    }
    return [...byElement.entries()]
      .map(([expressId, triangles]) => ({ expressId, triangles }))
      .sort((a, b) => b.triangles - a.triangles)
      .slice(0, Math.max(0, n));
  }

  /**
   * Write the lighter IFC: original bytes + tessellated replacements for
   * every currently simplified element. Does not mutate session state — the
   * user can keep simplifying and export again.
   */
  async exportIfc(): Promise<DemeshExportResult> {
    if (this.applied.size === 0) {
      throw new Error('DemeshSession.exportIfc: nothing simplified yet');
    }

    // Load (and upconvert when needed) the store the mutations apply to.
    let sourceBytes = this.source;
    let upconverted = false;
    let store = await new IfcParser().parseColumnar(toArrayBuffer(sourceBytes), {
      disableWorkerScan: true,
    });
    if ((store.schemaVersion ?? 'IFC4').toUpperCase() === 'IFC2X3') {
      // IfcTriangulatedFaceSet is IFC4+. The schema conversion is a
      // line-faithful rewrite (express ids preserved), so the session's
      // element ids stay valid against the converted buffer.
      const converted = new StepExporter(store).export({ schema: 'IFC4' });
      sourceBytes = converted.content;
      store = await new IfcParser().parseColumnar(toArrayBuffer(sourceBytes), {
        disableWorkerScan: true,
      });
      upconverted = true;
    }

    // Deliberately BARE. This view exists to carry `applySimplifiedGeometry`'s
    // representation edits and records no property or quantity mutation of any
    // kind, so it has nothing to resolve a base for; wiring extractors here
    // would buy a per-entity source walk for a lookup nothing performs. It is
    // named in #2487 as a site with no extractors, and it is the one site that
    // does not need them — the exporter supplies the quantity base for any view
    // that turns out to need one.
    const view = new MutablePropertyView(null, 'default');
    const editor = new StoreEditor(store, view);
    // The synchronous writer can borrow the session buffers.
    const { geometry, kept, warnings } = this.geometryForExport(false);
    const report = applySimplifiedGeometry(store, editor, geometry);
    for (const expressId of kept) report.skipped.push({ expressId, reason: 'invalid-geometry' });
    report.warnings.push(...warnings);

    const schema = ((store.schemaVersion ?? 'IFC4').toUpperCase() === 'IFC2X3' ? 'IFC4' : (store.schemaVersion ?? 'IFC4')) as
      | 'IFC4'
      | 'IFC4X3'
      | 'IFC5';
    const result = new StepExporter(store, view).export({ schema, applyMutations: true });
    return {
      bytes: result.content,
      report,
      upconverted,
      bytesBefore: this.source.byteLength,
      bytesAfter: result.content.byteLength,
    };
  }

  /** Release the session's own GeometryProcessor (a shared one is untouched). */
  destroy(): void {
    const owned = this.ownedProcessor;
    this.generation++;
    this.ownedProcessor = null;
    this.gpPromise = null;
    this.meshes = null;
    this.meshesPromise = null;
    this.unitScalePromise = null;
    this.index = null;
    this.proof = new DemeshProof(this.source, this.options, false, () => this.ensureIndex()); // a running call fills the old one
    this.applied.clear();
    owned?.dispose();
  }

  private checkGeneration(generation: number): void {
    if (this.generation !== generation) {
      throw new Error('DemeshSession was destroyed before the operation finished');
    }
  }

  private ensureProcessor(): Promise<GeometryProcessor> {
    if (!this.gpPromise) {
      const generation = this.generation;
      const shared = this.options.geometryProcessor;
      let gp = shared;
      if (!gp) {
        const owned = new GeometryProcessor({ enableInstancing: false });
        // Hand ownership to destroy() before initialization can suspend.
        this.ownedProcessor = owned;
        gp = owned;
      }
      const pending = (async () => {
        try {
          if (!shared) {
            await gp.init();
            this.checkGeneration(generation);
          }
          await gp.ensureExtras();
          this.checkGeneration(generation);
          return gp;
        } catch (err) {
          if (!shared && this.generation === generation) {
            this.ownedProcessor = null;
            gp.dispose();
          }
          throw err;
        }
      })();
      pending.catch(() => {
        if (this.gpPromise === pending) this.gpPromise = null;
      });
      this.gpPromise = pending;
    }
    return this.gpPromise;
  }

  private ensureMeshes(): Promise<MeshData[]> {
    this.meshesPromise ??= (async () => {
      if (this.meshes) return this.meshes;
      const generation = this.generation;
      const gp = await this.ensureProcessor();
      this.checkGeneration(generation);
      const { meshes, coordinateInfo, unitRefused } = await collectExportMeshes(gp, this.source, {
        shared: this.options.geometryProcessor !== undefined,
        checkGeneration: () => this.checkGeneration(generation),
      });
      this.checkGeneration(generation);
      if (unitRefused) console.warn('DemeshSession leaves out elements of a project whose length unit is unusable.');
      if (coordinateInfo) this.frame = coordinateInfo;
      this.meshes = meshes;
      return meshes;
    })();
    return this.meshesPromise;
  }

  private ensureIndex(): Promise<SourceIndex> {
    return this.index ??= indexSource(this.source);
  }

  private ensureUnitScale(): Promise<(expressId: number) => number> {
    this.unitScalePromise ??= (async () => {
      const stated = this.options.unitScale;
      if (stated !== undefined) return () => stated;
      return elementLengthScales(this.source, await this.ensureIndex());
    })();
    return this.unitScalePromise;
  }
}
