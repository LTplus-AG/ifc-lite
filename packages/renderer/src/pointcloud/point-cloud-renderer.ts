/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { assertModelTranslation } from '../model-translation.js';

/**
 * Manages point cloud assets in the renderer.
 *
 * Supports two ingest modes:
 *   - One-shot: `addAsset(asset)` for inline IFCx pointclouds.
 *   - Streaming: `beginAsset(meta) → handle`, `appendChunk(handle, chunk)`,
 *     `endAsset(handle)` for LAS/LAZ files arriving in chunks.
 *
 * The renderer owns the pipeline, per-asset GPU resources and the per-frame draw
 * call, slotting into `Renderer.render()` so points share depth and section state.
 */

import type { PointCloudAsset } from '@ifc-lite/geometry';
import { PointCloudHandleIds } from './point-cloud-handle-ids.js';
import { exactPlacement, requirePointCloudOrigin, PointCloudPlacements, unionPointCloudBounds, withPointCloudOrigins } from './point-cloud-placement.js';
import { PointCloudVisibility, type PointCloudEntityFilter } from './point-cloud-visibility.js';
import { isEntityVisible } from '../entity-visibility.js';
import { PointRenderPipeline, POINT_QUAD_VERTS, POINT_UNIFORM_SIZE } from './point-pipeline.js';
import {
  appendChunkToNode,
  createNode,
  destroyNode, clearOwnedPointCloudNodes,
  uploadAssetToGpu,
  type PointCloudChunkInput,
  type PointCloudNode,
  type PointCloudNodeMeta,
} from './point-cloud-node.js';
import type { PointCloudSpatialIndex } from './point-cloud-spatial-index.js';
import { removeKeyedChunks } from './point-cloud-keyed-chunks.js';
import { buildPickNodeSources, resolvePickedAsset } from './point-cloud-pick-sources.js';
import { buildRayQuerySources } from './point-cloud-ray-transform.js';
import {
  resolveSectionPlaneUniform,
  writePointCloudUniforms,
} from './point-cloud-uniforms.js';
import {
  applyPointCloudRenderOptions,
  clonePointCloudRenderOptions,
  createDefaultPointCloudRenderOptions,
  type PointCloudAssetHandle,
  type PointCloudDrawState,
  type PointCloudRenderOptions,
  type ResolvedPointCloudRenderOptions,
} from './point-cloud-options.js';

export type {
  ResolvedSectionPlane,
  PointColorMode,
  PointSizeMode,
  PointCloudDrawState,
  PointCloudRenderOptions,
  PointCloudAssetHandle,
  ResolvedPointCloudRenderOptions,
} from './point-cloud-options.js';

/**
 * Owner of a point cloud node — drives whether `setAssets` clears it.
 *
 * `'ifcx'` nodes are replaced wholesale every time `setAssets` runs (the
 * IFCx ingest is declarative — an array of assets in, the renderer mirrors
 * it). `'streamed'` nodes are managed individually via beginAsset /
 * appendChunk / endAsset and survive `setAssets` calls so a streamed
 * scan can coexist with IFCx mesh selection updates.
 */
type NodeOwner = 'ifcx' | 'streamed';

export class PointCloudRenderer {
  private device: GPUDevice;
  private pipeline: PointRenderPipeline;
  private placements = new PointCloudPlacements();
  private modelTranslations = new Map<number, readonly [number, number, number]>();
  private nodes = new Map<number, PointCloudNode>();
  private nodeOwners = new Map<number, NodeOwner>();
  private readonly visibility = new PointCloudVisibility();
  readonly handleIds: PointCloudHandleIds;
  private uniformScratch = new Float32Array(POINT_UNIFORM_SIZE / 4);
  private uniformScratchU32 = new Uint32Array(this.uniformScratch.buffer);
  private options: ResolvedPointCloudRenderOptions = createDefaultPointCloudRenderOptions();

  constructor(
    device: GPUDevice,
    colorFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    sampleCount: number,
    startHandleId = 1, // see PointCloudHandleIds — Renderer.teardown() passes its watermark here
  ) {
    this.device = device;
    this.pipeline = new PointRenderPipeline(device, colorFormat, depthFormat, sampleCount);
    this.handleIds = new PointCloudHandleIds(startHandleId);
  }

  setOptions(opts: PointCloudRenderOptions): void {
    applyPointCloudRenderOptions(this.options, opts);
  }

  getOptions(): Readonly<ResolvedPointCloudRenderOptions> {
    return clonePointCloudRenderOptions(this.options);
  }

  // ─── one-shot API (IFCx) ──────────────────────────────────────────────────

  /** Replace every IFCx-owned asset with `assets`; streamed assets are untouched. */
  setAssets(assets: ReadonlyArray<PointCloudAsset>): void {
    this.clearOwner('ifcx');
    this.addAssets(assets.filter((asset) => asset.chunk.pointCount > 0)); // streamed descriptors carry no geometry
  }

  /** A bad origin skips that cloud with a warning instead of throwing halfway through the batch (#10029). */
  addAssets(assets: ReadonlyArray<PointCloudAsset>): void { withPointCloudOrigins(assets, (asset, origin) => this.uploadAsset(asset, origin)); }

  addAsset(asset: PointCloudAsset): PointCloudAssetHandle { return this.uploadAsset(asset, requirePointCloudOrigin(asset)); }
  private uploadAsset(asset: PointCloudAsset, origin: Float64Array | undefined): PointCloudAssetHandle {
    const node = uploadAssetToGpu(this.device, this.pipeline, asset);
    const id = this.handleIds.allocate();
    this.nodes.set(id, node);
    this.nodeOwners.set(id, 'ifcx');
    this.visibility.add(id);
    if (origin) this.placements.align(node, origin);
    this.placements.translate(node, this.modelTranslations.get(asset.modelIndex ?? 0) ?? [0, 0, 0]);
    return { id };
  }

  // ─── streaming API (LAS / LAZ) ────────────────────────────────────────────

  /** Open an empty asset that chunks will be appended to. */
  beginAsset(meta: PointCloudNodeMeta): PointCloudAssetHandle {
    const node = createNode(this.device, this.pipeline, meta);
    const id = this.handleIds.allocate();
    this.nodes.set(id, node);
    this.nodeOwners.set(id, 'streamed');
    this.visibility.add(id);
    return { id };
  }

  /** `key` makes the chunk removable on its own (`removeChunk`), e.g. one COPC octree node (#6869). */
  appendChunk(handle: PointCloudAssetHandle, chunk: PointCloudChunkInput, key?: string): void {
    const node = this.nodes.get(handle.id);
    if (!node) {
      console.warn(`[PointCloudRenderer] appendChunk: no node for handle ${handle.id}`);
      return;
    }
    appendChunkToNode(this.device, node, chunk, key);
  }

  /** Free every GPU buffer and the snap index appended under `key`; returns the points removed. */
  removeChunk(handle: PointCloudAssetHandle, key: string): number {
    const node = this.nodes.get(handle.id);
    return node ? removeKeyedChunks(node, key) : 0;
  }

  /** Mark streaming complete. No-op for now — kept for symmetry. */
  endAsset(handle: PointCloudAssetHandle): void {
    void handle;
  }

  removeAsset(handle: PointCloudAssetHandle): void {
    const node = this.nodes.get(handle.id);
    if (!node) return;
    destroyNode(node);
    this.nodes.delete(handle.id);
    this.nodeOwners.delete(handle.id);
    this.visibility.remove(handle.id);
  }

  /**
   * Reassign a streamed asset's identity after upload: the federated
   * `expressId` (the shader reads it from a per-asset uniform, flags.x, so
   * the next frame picks it up without touching per-vertex attributes) and,
   * when given, the `modelIndex` picks and deviation readback report (#6887).
   */
  relabelAsset(handle: PointCloudAssetHandle, newExpressId: number, modelIndex?: number): void {
    const node = this.nodes.get(handle.id);
    if (!node) return;
    node.meta.expressId = newExpressId >>> 0;
    if (modelIndex !== undefined) node.meta.modelIndex = modelIndex;
  }

  /** Import alignment composes with manual placement without reuploading points. */
  setAssetTransform(handle: PointCloudAssetHandle, matrix: Float32Array | Float64Array | null): void {
    const node = this.nodes.get(handle.id);
    if (!node) return;
    this.placements.align(node, matrix);
  }

  setAssetTranslation(handle: PointCloudAssetHandle, translation: readonly [number, number, number]): void {
    const node = this.nodes.get(handle.id);
    if (node) this.placements.translate(node, translation);
  }

  /** Hide a resident asset from rendering and both point-cloud pick paths. */
  setAssetVisible(handle: PointCloudAssetHandle, visible: boolean): boolean { return this.visibility.set(handle.id, visible, this.nodes.has(handle.id)); }

  validateModelTranslation(modelIndex: number, translation: readonly [number, number, number]): void {
    assertModelTranslation(modelIndex, translation);
    for (const [id, node] of this.nodes) if (this.nodeOwners.get(id) === 'ifcx' && (node.meta.modelIndex ?? 0) === modelIndex) {
      this.placements.validateTranslation(node, translation);
    }
  }

  setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): void {
    this.validateModelTranslation(modelIndex, translation);
    this.modelTranslations.set(modelIndex, [...translation]);
    for (const [id, node] of this.nodes) {
      if (this.nodeOwners.get(id) === 'ifcx' && (node.meta.modelIndex ?? 0) === modelIndex) {
        this.placements.translate(node, translation);
      }
    }
  }

  getAssetTranslation(handle: PointCloudAssetHandle) { return this.placements.translation(this.nodes.get(handle.id)) ?? [0, 0, 0] as const; }
  getAssetTransform(handle: PointCloudAssetHandle): Float32Array | undefined { const matrix = this.nodes.get(handle.id)?.model; return matrix ? new Float32Array(matrix) : undefined; }
  getAssetPlacement(handle: PointCloudAssetHandle): Float64Array | undefined { return exactPlacement(this.nodes.get(handle.id)); }

  getPlacementBounds(modelIndex: number, handle?: PointCloudAssetHandle) {
    // Model-specific framing must obey whole-scene visibility: a hidden scan cannot move the camera.
    const nodes = handle
      ? this.visibility.visible(handle.id) ? [this.nodes.get(handle.id)] : []
      : [...this.nodes].filter(([id, node]) => this.visibility.visible(id)
        && this.nodeOwners.get(id) === 'ifcx' && (node.meta.modelIndex ?? 0) === modelIndex)
        .map(([, node]) => node);
    return unionPointCloudBounds(nodes);
  }

  // ─── lifecycle / queries ─────────────────────────────────────────────────

  clear(): void {
    // Clearing assets is independent of model placement. Full renderer teardown
    // discards this renderer instance and its offset map together.
    clearOwnedPointCloudNodes(this.nodes, this.nodeOwners);
    this.visibility.clear();
  }

  private clearOwner(owner: NodeOwner): void {
    for (const [id, current] of this.nodeOwners) if (current === owner) this.visibility.remove(id);
    clearOwnedPointCloudNodes(this.nodes, this.nodeOwners, owner);
  }

  hasAssets(): boolean { return this.nodes.size > 0; }
  getNodeCount(): number { return this.nodes.size; }

  /**
   * Iterate every uploaded node. Exposed so the deviation compute
   * pass can reach each node's vertex + deviation buffers without
   * the renderer having to mirror its internal map.
   */
  getInternalNodes(): Iterable<PointCloudNode> {
    return this.nodes.values();
  }

  /** Total number of points currently uploaded across all assets. */
  getPointCount(): number {
    let total = 0;
    for (const node of this.nodes.values()) {
      total += node.pointCount;
    }
    return total;
  }

  getBounds(): { min: [number, number, number]; max: [number, number, number] } | null {
    return unionPointCloudBounds(this.visibleNodes());
  }

  /**
   * Issue draw calls into an already-open render pass. The caller owns
   * the encoder/pass and is responsible for the depth attachment. Returns whether any splats were submitted.
   */
  draw(pass: GPURenderPassEncoder, state: PointCloudDrawState): boolean {
    if (this.nodes.size === 0) return false;
    let drewPoints = false;
    pass.setPipeline(this.pipeline.getPipeline());
    const { normal, distance, enabled } = resolveSectionPlaneUniform(state.sectionPlane);

    const bounds = this.getBounds();
    const heightMin = bounds ? bounds.min[1] : 0;
    const heightMax = bounds ? bounds.max[1] : 1;
    // A missing viewport uses 1×1, avoiding adaptive-world division by zero.
    const viewportW = Math.max(1, state.viewport?.width ?? 1);
    const viewportH = Math.max(1, state.viewport?.height ?? 1);

    for (const node of this.visibleNodes(state)) {
      const drawable = writePointCloudUniforms(
        this.device,
        this.uniformScratch,
        this.uniformScratchU32,
        node,
        {
          viewProj: state.viewProj,
          relativeToEyeFrame: state.relativeToEyeFrame,
          fixedColor: this.options.fixedColor,
          colorMode: this.options.colorMode,
          sizeMode: this.options.sizeMode,
          pointSize: this.options.pointSize,
          worldRadius: this.options.worldRadius,
          roundShape: this.options.roundShape,
          sectionNormal: normal,
          sectionDist: distance,
          sectionEnabled: enabled,
          clipBox: state.clipBox, extraPlanes: state.extraPlanes,
          heightMin,
          heightMax,
          viewportW,
          viewportH,
          classMask: this.options.classMask,
          previewStride: this.options.previewStride,
          deviationCenterOffset: this.options.deviationRange.centerOffset,
          deviationHalfRange: this.options.deviationRange.halfRange,
        },
      );
      if (!drawable) continue;
      pass.setBindGroup(0, node.bindGroup);
      for (const chunk of node.chunks) {
        pass.setVertexBuffer(0, chunk.vertexBuffer);
        // Second buffer holds per-point deviation. Draw six verts per splat.
        pass.setVertexBuffer(1, chunk.deviationBuffer);
        pass.draw(POINT_QUAD_VERTS, chunk.pointCount, 0, 0);
        drewPoints = true;
      }
    }
    return drewPoints;
  }

  /** Resolve an objectId rgba8 sample, or null when it matches no asset. */
  resolvePick(expressId: number): { handle: PointCloudAssetHandle; meta: PointCloudNodeMeta } | null {
    return resolvePickedAsset(this.nodes.entries(), expressId);
  }

  /** Picker snapshot uses each visible splat's exact model matrix. */
  getPickNodes(filter?: PointCloudEntityFilter): Array<{
    expressId: number;
    modelIndex?: number;
    model?: Float32Array;
    rteOrigin?: [number, number, number];
    chunks: Array<{ vertexBuffer: GPUBuffer; pointCount: number }>;
  }> {
    return buildPickNodeSources(this.visibleNodes(filter));
  }

  /** CPU spatial-index snapshot for measurement snapping (#1860), with the
   * live visibility mask so hidden points cannot corrupt measurements (#1783). */
  getRayQuerySources(): Array<{
    expressId: number;
    modelIndex?: number;
    index: PointCloudSpatialIndex;
    classMask: Uint32Array;
    model?: Float32Array | Float64Array;
  }> {
    // `classMask` is a live reference — read synchronously within one
    // query, and `setOptions` replaces (never mutates in place) the array.
    return buildRayQuerySources(this.visibleNodes(), this.options.classMask);
  }

  private *visibleNodes(filter?: PointCloudEntityFilter): IterableIterator<PointCloudNode> {
    for (const [id, node] of this.nodes) if (this.visibility.visible(id) && (this.nodeOwners.get(id) !== 'ifcx' || isEntityVisible(node.meta.expressId, filter?.hiddenIds, filter?.isolatedIds))) yield node;
  }
}
