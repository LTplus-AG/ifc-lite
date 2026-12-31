/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Section 2D Overlay Renderer
 *
 * Renders 2D section drawings (cut polygons, outlines, hatching) as a 3D overlay
 * on the section plane in the WebGPU viewport. This provides an integrated view
 * where the architectural drawing appears directly on the section cut surface.
 *
 * SIZE (issue #2456): `Section2DOverlayRenderer` stays the single owner of the
 * lazy `init()`-created / `dispose()`-destroyed GPU resource epoch. Stateless
 * WGSL lives in `shaders/section-2d-overlay.wgsl.ts`, 2D→3D lift and cap
 * triangulation in `section-2d-lift.ts`, per-family vertex buffers in
 * `section-2d-line-buffer.ts`, cap pipeline descriptors in
 * `section-cap-pipelines.ts`, and pipeline/uniform resource initialization in
 * `section-2d-overlay-resources.ts`.
 */

import { SectionCapSet, type ExtraCapDraw } from './section-cap-set.js';
import type { RoadsColors } from './overlay-theme.js';
import { CasedLinePipelines } from './section-2d-cased-line.js';
import { CAP_CLIP_FLOATS } from './extra-clip-planes.js';
import type { ExtraClipPlane } from './clip-types.js';
import { SECTION_2D_UNIFORM_SLOT_INDEX } from './shaders/section-2d-overlay.wgsl.js';
import {
  type CapHighlight,
  type CutPolygon2D,
  type DrawingLine2D,
  type SectionAxis,
  type SectionCustomPlane,
} from './section-2d-lift.js';
import {
  WorldLineBuffer,
  type LineVertices,
} from './section-2d-line-buffer.js';
import {
  LINE_OVERLAY_CHANNELS,
  type LineOverlayChannel,
  type Section2DOverlayOptions,
} from './section-2d-types.js';
import {
  buildCapDrawResources,
  buildClippedLineDrawResources,
  buildLineDrawResources,
  createCentrelineOverlayPipeline,
  createSection2DOverlayGpuResources,
  type Section2DOverlayGpuResources,
} from './section-2d-overlay-resources.js';

export { capHighlightKey } from './section-2d-lift.js';
export type { CapHighlight, CutPolygon2D, DrawingLine2D, SectionCustomPlane } from './section-2d-lift.js';
export { LINE_OVERLAY_CHANNELS } from './section-2d-types.js';
export type { LineOverlayChannel, LineOverlayOptions, Section2DOverlayCapStyle, Section2DOverlayOptions } from './section-2d-types.js';

export class Section2DOverlayRenderer {
  private device: GPUDevice;
  /** Single-owned GPU pipelines, bind groups, and uniform buffers for the active init epoch. */
  private gpu: Section2DOverlayGpuResources | null = null;
  /** Lazy depth-always line pipeline created only when drawing the selected centreline. */
  private centrelinePipeline: GPURenderPipeline | null = null;
  /** One packed overlay clip block, reused every frame (#8767). */
  private readonly overlayClipScratch = new Float32Array(CAP_CLIP_FLOATS);
  private format: GPUTextureFormat;
  private sampleCount: number;

  // Colour for the standalone 3D overlay lines (annotation / alignment / grid)
  // and the section-cut outline, which share the line pipeline. Defaults to
  // opaque black for backwards compatibility; a consumer can theme it (e.g. light
  // lines on a dark canvas) via setOverlayLineColor().
  private overlayLineColor: readonly [number, number, number, number] = [0, 0, 0, 1];

  /** The `roads` channel's own colours (#14522); without them it is a line in `overlayLineColor`. */
  private roadsColors: RoadsColors | null = null;
  private readonly casedPipelines = new CasedLinePipelines();

  // The section-cut cap geometry, one per cutting plane (#7545). Unlike the
  // world-space overlays below these ride their plane and the fill half is
  // indexed, so they are not WorldLineBuffers.
  private readonly caps = new SectionCapSet();

  /**
   * One world-space vertex buffer per {@link LineOverlayChannel}, each on its
   * own uniform slot.
   *
   * Independent `WorldLineBuffer`s, not one: the draws are encoded into a single
   * pass and `queue.writeBuffer` lands before the pass runs, so a shared buffer
   * or a shared uniform slot would give every channel whatever the last write said.
   * Keying them by channel unifies the LOOKUP, which is all that was ever
   * duplicated; the buffers stay separate because their independence is what
   * makes annotation (#653), alignment, grid (#967), DXF (#2043), terrain, roads, and centreline visibility
   * toggle independently.
   */
  private readonly lineOverlays: Record<LineOverlayChannel, WorldLineBuffer> = {
    annotation: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.annotation),
    alignment: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.alignment),
    grid: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.grid),
    dxf: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.dxf),
    terrain: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.terrain),
    roads: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.roads),
    trees: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.trees),
    centreline: new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.centreline),
  };

  // Standalone 3D clash-overlap-box overlay (#1277): the wireframe AABB of a
  // focused clash, drawn in its OWN distinct colour (not the shared overlay
  // line colour) so the overlap region reads as a third colour next to the two
  // glowing clash elements.
  private clashBoxLines = new WorldLineBuffer(SECTION_2D_UNIFORM_SLOT_INDEX.clashBox);
  private clashBoxLineColor: readonly [number, number, number, number] = [1, 0, 1, 1];

  constructor(device: GPUDevice, format: GPUTextureFormat, sampleCount: number = 4) {
    this.device = device;
    this.format = format;
    this.sampleCount = sampleCount;
  }

  private init(): Section2DOverlayGpuResources {
    if (!this.gpu) {
      this.gpu = createSection2DOverlayGpuResources(this.device, this.format, this.sampleCount);
    }
    return this.gpu;
  }

  /**
   * Upload 2D drawing data to GPU buffers.
   *
   * For cardinal-axis section planes, pass `axis` + `planePosition` (+
   * `flipped`) and 2D points are lifted to 3D via the cardinal-axis
   * coordinate swap. For arbitrary face-picked planes (issue #243),
   * pass `customPlane = { origin, tangent, bitangent }` instead — the
   * 2D points are then lifted via `origin + tangent·x + bitangent·y`,
   * matching the basis the upstream `SectionCutter` used to project
   * the cut polygons in the first place. Without that the cap silhouette
   * would land off the actual cutting plane (the bug PR #581 hid by
   * suppressing the cap entirely for non-cardinal planes).
   */
  uploadDrawing(
    polygons: CutPolygon2D[],
    lines: DrawingLine2D[],
    axis: SectionAxis,
    planePosition: number,
    flipped: boolean = false,
    customPlane?: SectionCustomPlane,
  ): void {
    this.init();
    this.caps.upload(this.device, null, polygons, lines, axis, planePosition, flipped, customPlane);
  }

  /**
   * Upload the cap of a cutting plane beyond the first (#7545), under `key` (the
   * plane's id). Same arguments as {@link uploadDrawing}; each key holds its own
   * cap, so planes never overwrite one another.
   */
  uploadExtraDrawing(
    key: string,
    polygons: CutPolygon2D[],
    lines: DrawingLine2D[],
    axis: SectionAxis,
    planePosition: number,
    flipped: boolean = false,
    customPlane?: SectionCustomPlane,
  ): void {
    this.init();
    this.caps.upload(this.device, key, polygons, lines, axis, planePosition, flipped, customPlane);
  }

  /** Release the caps of every extra plane not in `keep` (a plane removed or turned off). */
  clearExtraGeometry(keep: ReadonlySet<string> = new Set()): void {
    this.caps.clearExtrasExcept(keep);
  }

  /** The keys of the extra caps held now. */
  extraGeometryKeys(): string[] {
    return this.caps.extraKeys();
  }

  /**
   * Clear uploaded geometry
   */
  clearGeometry(): void {
    this.caps.clear(null);
  }

  /**
   * Set the colour of the overlay lines (annotation / alignment / grid) and the
   * section-cut outline, which share the line pipeline. RGBA components are in
   * 0..1. Defaults to opaque black; set e.g. a light colour to keep the lines
   * legible on a dark canvas. Takes effect on the next draw.
   */
  setOverlayLineColor(color: readonly [number, number, number, number]): void {
    this.overlayLineColor = color;
  }

  /** Colours of the `roads` channel, a line and its edge; `null` for the overlay line colour and no edge. */
  setRoadsColors(colors: RoadsColors | null): void {
    this.roadsColors = colors;
  }

  /**
   * Set one standalone world-space line overlay, or clear it with `null`.
   *
   * `vertices` is a flat line-list, `[x1,y1,z1, x2,y2,z2, …]`, already in world
   * space: unlike the section-cut outline these do not ride the section plane,
   * so they draw regardless of `sectionPlane.enabled`. A short array clears too.
   *
   * Every channel gets its own buffer and its own uniform slot, so setting one
   * leaves every other channel exactly as it was — that independence is the
   * whole point of having channels rather than one merged buffer.
   */
  setLineOverlay(channel: LineOverlayChannel, vertices: LineVertices | null): void {
    if (vertices === null) {
      // Deliberately no `init()`: clearing destroys a buffer that only an
      // upload could have created, so a clear before first use must not be
      // what brings the pipeline into existence.
      this.lineOverlays[channel].clear();
      return;
    }
    this.init();
    this.lineOverlays[channel].upload(this.device, vertices);
  }

  /** Whether `channel` currently holds at least one whole segment. */
  hasLineOverlay(channel: LineOverlayChannel): boolean {
    return this.lineOverlays[channel].has();
  }

  /**
   * Draw one channel with its line depth mode and the shared overlay
   * colour, binding that channel's own uniform slot. No-ops when the channel is
   * empty or the pipeline could not be built.
   *
   * `clippedBy` (#8767) is the frame's model clip as planes (`clipStatePlanes`): when it holds any,
   * the channel draws through the clipped line shader and loses what the model loses. Empty or
   * absent draws the unclipped shader, as every channel did before. `viewport`, in CSS pixels,
   * gives the roads their width.
   */
  drawLineOverlay(
    pass: GPURenderPassEncoder,
    viewProj: Float32Array,
    channel: LineOverlayChannel, rteViewProj?: Float32Array, camera?: readonly [number, number, number],
    clippedBy: readonly ExtraClipPlane[] = [],
    viewport?: readonly [number, number],
  ): void {
    const gpu = this.init();
    if (channel === 'centreline' && this.lineOverlays.centreline.has() && !this.centrelinePipeline) {
      // A directrix lies inside its opaque swept disk. Draw it through the
      // solid, without changing the occlusion policy of any other channel.
      this.centrelinePipeline = createCentrelineOverlayPipeline(this.device, gpu.linePipelineDescriptor);
    }
    if (!this.lineOverlays[channel].has()) return;
    const clipped = clippedBy.length > 0 && channel !== 'centreline';
    const resources = clipped
      ? buildClippedLineDrawResources(this.device, gpu, this.overlayClipScratch, clippedBy, camera)
      : buildLineDrawResources(this.device, gpu, channel === 'centreline' ? this.centrelinePipeline : gpu.linePipeline);
    if (!resources) return;
    if (channel === 'roads' && viewport) {
      // A line primitive takes the lift of a drawing on a floor, which shows roads through buildings.
      const cased = this.casedPipelines.resources(resources, gpu, this.format, { casing: this.roadsColors?.casing ?? null, viewport });
      this.lineOverlays.roads.draw(pass, cased, viewProj, this.roadsColors?.line ?? this.overlayLineColor, rteViewProj, camera);
      return;
    }
    this.lineOverlays[channel].draw(pass, resources, viewProj, this.overlayLineColor, rteViewProj, camera);
  }

  /** Colour for the clash-overlap box (its own, not the shared overlay colour). */
  setClashBoxLineColor(color: readonly [number, number, number, number]): void {
    this.clashBoxLineColor = color;
  }

  /**
   * Upload the clash-overlap-box wireframe as a flat `[x,y,z, …]` line-list in
   * world space (12 AABB edges = 24 vertices). Separate buffer + colour from the
   * other overlays. Pass an empty array to clear. (#1277)
   */
  uploadClashBoxLines3D(vertices: LineVertices): void {
    this.init();
    this.clashBoxLines.upload(this.device, vertices);
  }

  clearClashBoxLines3D(): void {
    this.clashBoxLines.clear();
  }

  hasClashBoxLines3D(): boolean {
    return this.clashBoxLines.has();
  }

  /** Draw the clash-overlap box in its own colour. Same line pipeline. (#1277) */
  drawClashBoxLines3D(
    pass: GPURenderPassEncoder,
    viewProj: Float32Array,
    rteViewProj?: Float32Array,
    camera?: readonly [number, number, number],
  ): void {
    const gpu = this.init();
    const resources = buildLineDrawResources(this.device, gpu, gpu.linePipeline);
    if (!resources) return;
    this.clashBoxLines.draw(pass, resources, viewProj, this.clashBoxLineColor, rteViewProj, camera);
  }

  /**
   * Whether primary cap source is cached, even when exclusions currently hide it.
   * Keep scheduling draws so a change to the exclusions can restore the cap.
   */
  hasGeometry(): boolean {
    return this.caps.has();
  }

  /**
   * Paint the given elements' cap polygons in their colour on every cutting
   * plane's cap (the selection / hover highlight); `null` restores the caps. A
   * no-op when it matches what is already drawn, so the render loop can call it
   * every frame.
   */
  setCapHighlight(highlight: CapHighlight | null): void {
    this.caps.setHighlight(this.device, highlight);
  }

  /** Whether an extra plane has cached cap source, including currently excluded caps (#7545). */
  hasExtraGeometry(): boolean {
    return this.caps.hasExtras();
  }

  /**
   * Draw the primary plane's cap and outline on the section plane.
   * `clippedBy` is every OTHER cutting plane (#7545): the cap's fragments those
   * planes remove are discarded, so a cap never draws where its model is cut away.
   */
  draw(
    pass: GPURenderPassEncoder,
    options: Section2DOverlayOptions,
    clippedBy: readonly ExtraClipPlane[] = [],
  ): void {
    const gpu = this.init();
    const resources = buildCapDrawResources(this.device, gpu, this.overlayLineColor);
    if (!resources || !this.caps.has()) return;
    this.caps.draw(pass, resources, options, clippedBy);
  }

  /** Draw the caps of the cutting planes beyond the first, each clipped by its own `clippedBy`. */
  drawExtras(
    pass: GPURenderPassEncoder,
    options: Section2DOverlayOptions,
    caps: readonly ExtraCapDraw[],
  ): void {
    const gpu = this.init();
    const resources = buildCapDrawResources(this.device, gpu, this.overlayLineColor);
    if (!resources || !this.caps.hasExtras()) return;
    this.caps.drawExtras(pass, resources, options, caps);
  }

  /**
   * Dispose of GPU resources.
   *
   * Every family's buffer must be released here. The clash box (#1277) was the
   * sixth line family added and was missing from this list, leaking its vertex
   * buffer on every teardown — `section-2d-overlay-lifecycle.test.ts` now counts
   * destroys against uploads so another family cannot repeat it. The named
   * `LINE_OVERLAY_CHANNELS` are released by iterating the channel list, so a
   * sixth channel is covered here the moment it joins that list; the clash box
   * is named separately because it is not a channel.
   */
  dispose(): void {
    this.caps.dispose();
    for (const channel of LINE_OVERLAY_CHANNELS) this.lineOverlays[channel].clear();
    this.clearClashBoxLines3D();
    if (this.gpu) {
      // Pipeline and bind-group objects belong to this initialization epoch.
      // A later upload on the same instance must rebuild all of them together.
      this.gpu.uniformBuffer?.destroy();
      this.gpu.clipBuffer?.destroy();
      this.gpu = null;
    }
    this.centrelinePipeline = null;
    this.casedPipelines.clear();
  }
}
