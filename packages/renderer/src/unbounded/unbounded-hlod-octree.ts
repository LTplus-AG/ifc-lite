/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-level spatial octree HLOD hierarchy for unbounded IFC streaming (#13627).
 *
 * Groups leaf tile AABB records into a flat, cache-friendly multi-level octree
 * (up to `MAX_OCTREE_DEPTH` levels). During rendering and picking, top-down
 * traversal collapses distant subtrees with zero resident or hidden descendants
 * into single coarse proxy boxes whenever their projected screen-space diagonal
 * falls at or below `targetSsePx`, eliminating O(tiles) overdraw and GPU buffer
 * churn on 10–100+ GiB campuses while preventing collapsed boxes from overlapping
 * resident WASM tile AABBs in 3D (distant non-overlapping proxies still collapse
 * under the screen-space SSE bound).
 */

import type { UnboundedHlodBoxRecord } from './unbounded-tile-types.js';

export const DEFAULT_HLOD_SSE_PX = 24;
const MAX_OCTREE_DEPTH = 8;
const MIN_SPLIT_LEAVES = 4;
const MIN_SPLIT_SPAN = 1e-3;

export interface HlodBoundsBox {
  readonly boundsMin: readonly [number, number, number];
  readonly boundsMax: readonly [number, number, number];
}

export interface HlodCameraView {
  readonly eye: readonly [number, number, number];
  readonly fovYRadians: number;
  readonly viewportHeight: number;
  readonly ortho?: boolean;
  readonly orthoHalfHeight?: number;
}

export interface HlodOctreeNode {
  readonly level: number;
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
  readonly diagonal: number; readonly rgba8: number;
  readonly sampleProductId: number; readonly modelIndex: number;
  readonly leafCount: number; readonly tileId: number;
  readonly parent: number; readonly childStart: number; readonly childCount: number;
}

interface LeafItem {
  tileId: number; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number;
  cx: number; cy: number; cz: number; rgba8: number; sampleProductId: number; modelIndex: number;
}

function pointToAabbDist(ex: number, ey: number, ez: number, node: HlodOctreeNode): number {
  const dx = ex < node.minX ? node.minX - ex : (ex > node.maxX ? ex - node.maxX : 0);
  const dy = ey < node.minY ? node.minY - ey : (ey > node.maxY ? ey - node.maxY : 0);
  const dz = ez < node.minZ ? node.minZ - ez : (ez > node.maxZ ? ez - node.maxZ : 0);
  return Math.hypot(dx, dy, dz);
}

function blendChildrenRgba8(children: readonly HlodOctreeNode[]): number {
  let rSum = 0, gSum = 0, bSum = 0, wSum = 0, maxA = 0;
  for (let i = 0; i < children.length; i++) {
    const c = children[i]!;
    const w = Math.max(1, c.leafCount);
    const col = c.rgba8 >>> 0;
    // Packed RGBA8 matches Rust `parse.rs` and WGSL `unbounded-shaders.ts`: r | (g << 8) | (b << 16) | (a << 24).
    rSum += (col & 0xff) * w;
    gSum += ((col >>> 8) & 0xff) * w;
    bSum += ((col >>> 16) & 0xff) * w;
    const a = (col >>> 24) & 0xff;
    if (a > maxA) maxA = a;
    wSum += w;
  }
  const inv = wSum > 0 ? 1 / wSum : 1;
  const r = Math.min(255, Math.round(rSum * inv)) & 0xff;
  const g = Math.min(255, Math.round(gSum * inv)) & 0xff;
  const b = Math.min(255, Math.round(bSum * inv)) & 0xff;
  return ((r | (g << 8) | (b << 16) | ((maxA & 0xff) << 24)) >>> 0);
}

/**
 * Multi-level spatial octree over leaf HLOD boxes with O(resident * depth)
 * incremental residency/visibility marking and camera-driven SSE cut selection.
 */
export class UnboundedHlodOctree {
  readonly nodes: HlodOctreeNode[] = [];
  readonly children: number[] = [];
  readonly rootIndex: number = -1;
  readonly maxLevel: number = 0;
  readonly leafCount: number = 0;

  private readonly tileIdToNodes = new Map<number, number[]>();
  private readonly sampleIdToNodes = new Map<number, number[]>();
  private readonly residentCounts: Uint32Array;
  private readonly hiddenCounts: Uint32Array;
  private readonly touchedResident: number[] = [];
  private readonly touchedHidden: number[] = [];
  private readonly overlapBoxes: number[] = [];

  constructor(boxes: readonly UnboundedHlodBoxRecord[], defaultModelIndex = 0) {
    const defModel = defaultModelIndex >>> 0;
    const leaves: LeafItem[] = [];
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      const minX = b.min[0], minY = b.min[1], minZ = b.min[2];
      const maxX = b.max[0], maxY = b.max[1], maxZ = b.max[2];
      if (
        !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)
        || !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)
        || !(maxX > minX && maxY > minY && maxZ > minZ)
      ) continue;
      leaves.push({
        tileId: b.tileId >>> 0,
        minX, minY, minZ, maxX, maxY, maxZ,
        cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5, cz: (minZ + maxZ) * 0.5,
        rgba8: b.rgba8 >>> 0,
        sampleProductId: (b.sampleProductId ?? 0) >>> 0,
        modelIndex: (b.modelIndex ?? defModel) >>> 0,
      });
    }
    this.leafCount = leaves.length;
    if (leaves.length > 0) {
      const scratch = new Array<LeafItem>(leaves.length);
      this.rootIndex = this.buildSubtree(leaves, scratch, 0, leaves.length, 0, -1);
      this.maxLevel = this.nodes[this.rootIndex]!.level;
    }
    this.residentCounts = new Uint32Array(this.nodes.length);
    this.hiddenCounts = new Uint32Array(this.nodes.length);
  }

  private pushLeaf(leaf: LeafItem, parent: number): number {
    const idx = this.nodes.length;
    this.nodes.push({
      level: 0, minX: leaf.minX, minY: leaf.minY, minZ: leaf.minZ,
      maxX: leaf.maxX, maxY: leaf.maxY, maxZ: leaf.maxZ,
      diagonal: Math.hypot(leaf.maxX - leaf.minX, leaf.maxY - leaf.minY, leaf.maxZ - leaf.minZ),
      rgba8: leaf.rgba8, sampleProductId: leaf.sampleProductId, modelIndex: leaf.modelIndex,
      leafCount: 1, tileId: leaf.tileId, parent, childStart: 0, childCount: 0,
    });
    let tileList = this.tileIdToNodes.get(leaf.tileId);
    if (!tileList) { tileList = []; this.tileIdToNodes.set(leaf.tileId, tileList); }
    tileList.push(idx);
    if (leaf.sampleProductId !== 0) {
      let list = this.sampleIdToNodes.get(leaf.sampleProductId);
      if (!list) { list = []; this.sampleIdToNodes.set(leaf.sampleProductId, list); }
      list.push(idx);
    }
    return idx;
  }

  private buildSubtree(leaves: LeafItem[], scratch: LeafItem[], start: number, end: number, depth: number, parent: number): number {
    const count = end - start;
    if (count === 1) return this.pushLeaf(leaves[start]!, parent);

    const nodeIdx = this.nodes.length;
    // Reserve slot; populated bottom-up once children are built.
    this.nodes.push({
      level: 1, minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, diagonal: 0,
      rgba8: 0, sampleProductId: 0, modelIndex: 0,
      leafCount: count, tileId: 0, parent, childStart: 0, childCount: 0,
    });

    const childIndices: number[] = [];
    let didSplit = false;
    if (count > MIN_SPLIT_LEAVES && depth < MAX_OCTREE_DEPTH) {
      let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
      let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
      for (let i = start; i < end; i++) {
        const lf = leaves[i]!;
        if (lf.cx < cMinX) cMinX = lf.cx; if (lf.cx > cMaxX) cMaxX = lf.cx;
        if (lf.cy < cMinY) cMinY = lf.cy; if (lf.cy > cMaxY) cMaxY = lf.cy;
        if (lf.cz < cMinZ) cMinZ = lf.cz; if (lf.cz > cMaxZ) cMaxZ = lf.cz;
      }
      if (Math.max(cMaxX - cMinX, cMaxY - cMinY, cMaxZ - cMinZ) > MIN_SPLIT_SPAN) {
        const midX = (cMinX + cMaxX) * 0.5;
        const midY = (cMinY + cMaxY) * 0.5;
        const midZ = (cMinZ + cMaxZ) * 0.5;
        const counts = new Uint32Array(8);
        for (let i = start; i < end; i++) {
          const lf = leaves[i]!;
          const oct = (lf.cx >= midX ? 1 : 0) | (lf.cy >= midY ? 2 : 0) | (lf.cz >= midZ ? 4 : 0);
          counts[oct] = counts[oct]! + 1;
        }
        let nonEmpty = 0;
        for (let o = 0; o < 8; o++) if (counts[o]! > 0) nonEmpty++;
        if (nonEmpty >= 2) {
          const offsets = new Uint32Array(8);
          let cur = start;
          for (let o = 0; o < 8; o++) { offsets[o] = cur; cur += counts[o]!; }
          const cursors = offsets.slice();
          for (let i = start; i < end; i++) {
            const lf = leaves[i]!;
            const oct = (lf.cx >= midX ? 1 : 0) | (lf.cy >= midY ? 2 : 0) | (lf.cz >= midZ ? 4 : 0);
            const dst = cursors[oct]!;
            scratch[dst] = lf;
            cursors[oct] = dst + 1;
          }
          for (let i = start; i < end; i++) leaves[i] = scratch[i]!;
          didSplit = true;
          for (let o = 0; o < 8; o++) {
            const c = counts[o]!;
            if (c > 0) {
              childIndices.push(this.buildSubtree(leaves, scratch, offsets[o]!, offsets[o]! + c, depth + 1, nodeIdx));
            }
          }
        }
      }
    }

    if (!didSplit) {
      for (let i = start; i < end; i++) childIndices.push(this.pushLeaf(leaves[i]!, nodeIdx));
    }

    const childStart = this.children.length;
    const childNodes: HlodOctreeNode[] = new Array(childIndices.length);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let maxChildLevel = 0;

    for (let i = 0; i < childIndices.length; i++) {
      const ci = childIndices[i]!;
      this.children.push(ci);
      const c = this.nodes[ci]!;
      childNodes[i] = c;
      if (c.minX < minX) minX = c.minX; if (c.minY < minY) minY = c.minY; if (c.minZ < minZ) minZ = c.minZ;
      if (c.maxX > maxX) maxX = c.maxX; if (c.maxY > maxY) maxY = c.maxY; if (c.maxZ > maxZ) maxZ = c.maxZ;
      if (c.level > maxChildLevel) maxChildLevel = c.level;
    }

    this.nodes[nodeIdx] = {
      level: maxChildLevel + 1, minX, minY, minZ, maxX, maxY, maxZ,
      diagonal: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ),
      rgba8: blendChildrenRgba8(childNodes), sampleProductId: 0, modelIndex: 0,
      leafCount: count, tileId: 0, parent, childStart, childCount: childIndices.length,
    };
    return nodeIdx;
  }

  private markAncestors(counts: Uint32Array, touched: number[], leafIdx: number): void {
    let cur = leafIdx;
    while (cur >= 0) {
      if (counts[cur] === 0) touched.push(cur);
      counts[cur] = counts[cur]! + 1;
      cur = this.nodes[cur]!.parent;
    }
  }

  private clearMarks(): void {
    for (let i = 0; i < this.touchedResident.length; i++) this.residentCounts[this.touchedResident[i]!] = 0;
    this.touchedResident.length = 0;
    for (let i = 0; i < this.touchedHidden.length; i++) this.hiddenCounts[this.touchedHidden[i]!] = 0;
    this.touchedHidden.length = 0;
  }

  /**
   * Select active octree proxy nodes for the given residency, visibility, and
   * optional camera SSE parameters. Returns indices into `this.nodes`.
   */
  selectActiveNodes(opts: {
    residentTileIds: ReadonlySet<number>;
    hiddenIds: ReadonlySet<number> | null;
    camera?: HlodCameraView | null;
    forPick: boolean;
    maxOutputBoxes: number;
    targetSsePx?: number;
    residentBounds?: readonly HlodBoundsBox[];
  }): number[] {
    if (this.rootIndex < 0) return [];
    this.clearMarks();

    const boxes = this.overlapBoxes;
    boxes.length = 0;
    let uMinX = Infinity, uMinY = Infinity, uMinZ = Infinity;
    let uMaxX = -Infinity, uMaxY = -Infinity, uMaxZ = -Infinity;
    const pushOverlap = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) => {
      if (
        !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)
        || !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)
        || minX > maxX || minY > maxY || minZ > maxZ
      ) return;
      boxes.push(minX, minY, minZ, maxX, maxY, maxZ);
      if (minX < uMinX) uMinX = minX; if (minY < uMinY) uMinY = minY; if (minZ < uMinZ) uMinZ = minZ;
      if (maxX > uMaxX) uMaxX = maxX; if (maxY > uMaxY) uMaxY = maxY; if (maxZ > uMaxZ) uMaxZ = maxZ;
    };

    for (const tileId of opts.residentTileIds) {
      const list = this.tileIdToNodes.get(tileId >>> 0);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const li = list[i]!;
        this.markAncestors(this.residentCounts, this.touchedResident, li);
        if (!opts.forPick) {
          const lf = this.nodes[li]!;
          pushOverlap(lf.minX, lf.minY, lf.minZ, lf.maxX, lf.maxY, lf.maxZ);
        }
      }
    }
    if (!opts.forPick && opts.residentBounds) {
      for (let i = 0; i < opts.residentBounds.length; i++) {
        const b = opts.residentBounds[i]!;
        pushOverlap(b.boundsMin[0], b.boundsMin[1], b.boundsMin[2], b.boundsMax[0], b.boundsMax[1], b.boundsMax[2]);
      }
    }
    if (opts.hiddenIds && opts.hiddenIds.size > 0) {
      for (const hid of opts.hiddenIds) {
        const list = this.sampleIdToNodes.get(hid >>> 0);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) this.markAncestors(this.hiddenCounts, this.touchedHidden, list[i]!);
      }
    }

    const overlapsResident = (n: HlodOctreeNode): boolean => {
      if (boxes.length === 0 || n.maxX < uMinX || n.minX > uMaxX || n.maxY < uMinY || n.minY > uMaxY || n.maxZ < uMinZ || n.minZ > uMaxZ) {
        return false;
      }
      for (let i = 0; i < boxes.length; i += 6) {
        if (
          n.minX <= boxes[i + 3]! && n.maxX >= boxes[i]!
          && n.minY <= boxes[i + 4]! && n.maxY >= boxes[i + 1]!
          && n.minZ <= boxes[i + 5]! && n.maxZ >= boxes[i + 2]!
        ) return true;
      }
      return false;
    };

    const cam = opts.camera ?? null;
    const validCam = cam !== null
      && Number.isFinite(cam.eye[0]) && Number.isFinite(cam.eye[1]) && Number.isFinite(cam.eye[2])
      && Number.isFinite(cam.viewportHeight) && cam.viewportHeight > 0;
    const ex = validCam ? cam.eye[0] : 0;
    const ey = validCam ? cam.eye[1] : 0;
    const ez = validCam ? cam.eye[2] : 0;
    const isOrtho = Boolean(validCam && cam.ortho && Number.isFinite(cam.orthoHalfHeight) && (cam.orthoHalfHeight ?? 0) > 0);
    const orthoScale = isOrtho ? cam!.viewportHeight / (2 * cam!.orthoHalfHeight!) : 0;
    const tanHalf = validCam && !isOrtho && Number.isFinite(cam.fovYRadians) && cam.fovYRadians > 1e-4 && cam.fovYRadians < Math.PI - 1e-4
      ? Math.tan(cam.fovYRadians * 0.5)
      : 0.5;
    const projScale = validCam && !isOrtho ? cam.viewportHeight / (2 * tanHalf) : 0;
    const targetSse = opts.targetSsePx ?? DEFAULT_HLOD_SSE_PX;
    const maxOut = Math.max(1, opts.maxOutputBoxes);

    const selected: number[] = [];
    const stack: number[] = [this.rootIndex];
    while (stack.length > 0 && selected.length < maxOut) {
      const idx = stack.pop()!;
      const node = this.nodes[idx]!;
      const resCount = this.residentCounts[idx]!;
      if (resCount >= node.leafCount) continue;

      if (node.level === 0) {
        if (resCount > 0 || this.hiddenCounts[idx]! > 0) continue;
        if (opts.forPick && node.sampleProductId === 0) continue;
        selected.push(idx);
        continue;
      }

      // Never collapse during picking, and never collapse an internal node whose
      // 3D union AABB overlaps any resident tile's 3D AABB (across subtrees or gaps;
      // distant non-overlapping proxies remain governed by screen-space SSE).
      const canCollapse = !opts.forPick
        && validCam
        && node.leafCount > MIN_SPLIT_LEAVES
        && resCount === 0
        && this.hiddenCounts[idx]! === 0
        && !overlapsResident(node);
      if (canCollapse) {
        let sse: number;
        if (isOrtho) {
          sse = node.diagonal * orthoScale;
        } else {
          const dist = pointToAabbDist(ex, ey, ez, node);
          sse = dist > 1e-3 ? (node.diagonal / dist) * projScale : Infinity;
        }
        if (sse <= targetSse) {
          selected.push(idx);
          continue;
        }
      }

      // Push children in reverse order so traversal order is deterministic.
      for (let i = node.childStart + node.childCount - 1; i >= node.childStart; i--) {
        stack.push(this.children[i]!);
      }
    }
    return selected;
  }
}
