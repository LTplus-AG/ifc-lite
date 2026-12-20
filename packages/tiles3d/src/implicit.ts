/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded 3D Tiles 1.1 implicit tiling (QUADTREE / OCTREE) spatial traversal.
 * Every subtree fetch, buffer read and visited tile charges the caller's
 * BudgetedFetcher, UrlPolicy, node limit and depth limit.
 */

import { BudgetExhaustedError, type BudgetedFetcher } from './fetcher.js';
import {
  createImplicitSelectionBudget,
  type DecodedSubtree,
  decodeSubtree,
  expandTemplateUri,
  type ImplicitSelectionBudget,
  morton2D,
  morton3D,
  subdivideVolume,
  tileAvailabilityIndex,
  validateImplicitHeader,
} from './implicit-subtree.js';
import type { Mat4 } from './matrix.js';
import { maxScale } from './matrix.js';
import type { BoundingVolumeJson, ContentJson, ImplicitTilingJson, TileJson } from './tileset-types.js';
import type { ReaderIssue, SelectedContent, TilesetParent, Truncation } from './traverse.js';
import { UrlPolicyError } from './url-policy.js';
import { type PreparedRegion, volumeIntersects } from './volume.js';

export interface ImplicitContext {
  fetcher: BudgetedFetcher;
  query: PreparedRegion;
  target: number;
  maxNodes: number;
  maxDepth: number;
  getNodesVisited: () => number;
  incNodesVisited: () => void;
  issues: ReaderIssue[];
  pending: Set<string>;
  selectionBudget?: ImplicitSelectionBudget;
  onTruncate: (reason: Truncation['reason']) => void;
  isTruncated: () => boolean;
  resolveChildUrl: (uri: string, base: string) => string | undefined;
}

export interface ImplicitTileRoot {
  tile: TileJson;
  tilesetUrl: string;
  tilesetChain: string[];
  assetVersion: string;
  tilesetVersion?: string;
  toRoot: Mat4;
  refine: 'ADD' | 'REPLACE';
  depth: number;
  contents: ContentJson[];
}

interface SubtreeWork {
  rootLevel: number;
  rootX: number;
  rootY: number;
  rootZ: number;
}

interface NodeWork {
  subtree: DecodedSubtree;
  subtreeRoot: SubtreeWork;
  localLevel: number;
  lx: number;
  ly: number;
  lz: number;
}

const utf8Encoder = new TextEncoder();

/** Traverse an implicit tiling root, respecting all global node/depth/network/URL/selection limits. */
export async function traverseImplicitRoot(
  root: ImplicitTileRoot,
  ctx: ImplicitContext,
  selected: SelectedContent[],
): Promise<void> {
  const selectionBudget = ctx.selectionBudget ?? createImplicitSelectionBudget();
  if (selectionBudget.truncated) {
    ctx.onTruncate('nodes');
    return;
  }
  const pushDiagnostic = (issue: ReaderIssue): void => {
    if (selectionBudget.diagnostics >= selectionBudget.maxDiagnostics) {
      selectionBudget.truncated = true;
      ctx.onTruncate('nodes');
      return;
    }
    selectionBudget.diagnostics++;
    ctx.issues.push(issue);
    if (selectionBudget.diagnostics >= selectionBudget.maxDiagnostics) {
      selectionBudget.truncated = true;
      ctx.onTruncate('nodes');
    }
  };

  let spec: ImplicitTilingJson;
  try {
    spec = validateImplicitHeader(root.tile.implicitTiling);
    subdivideVolume(root.tile.boundingVolume, spec.subdivisionScheme, 0, 0, 0, 0);
    expandTemplateUri(spec.subtrees.uri, spec.subdivisionScheme, 0, 0, 0, 0);
  } catch (err) {
    pushDiagnostic({
      url: root.tilesetUrl,
      severity: 'error',
      message: `implicitTiling: ${err instanceof Error ? err.message : String(err)}`,
      code: 'invalid-content',
    });
    return;
  }

  if (root.contents.length > selectionBudget.maxSelected) {
    pushDiagnostic({
      url: root.tilesetUrl,
      severity: 'error',
      message: `implicitTiling declares ${root.contents.length} content templates, exceeding limit (${selectionBudget.maxSelected})`,
      code: 'limit',
    });
    return;
  }
  for (let i = 0; i < root.contents.length; i++) {
    const template = root.contents[i].uri ?? root.contents[i].url;
    if (typeof template !== 'string' || !template) {
      pushDiagnostic({
        url: root.tilesetUrl,
        severity: 'error',
        message: `implicitTiling content template[${i}] is missing a valid string uri`,
        code: 'invalid-content',
      });
      return;
    }
    try {
      expandTemplateUri(template, spec.subdivisionScheme, 0, 0, 0, 0);
    } catch (err) {
      pushDiagnostic({
        url: root.tilesetUrl,
        severity: 'error',
        message: `implicit content URI[${i}]: ${err instanceof Error ? err.message : String(err)}`,
        code: 'invalid-content',
      });
      return;
    }
  }

  const addPending = (url: string): boolean => {
    if (ctx.pending.has(url)) return true;
    const cost = utf8Encoder.encode(url).byteLength;
    if (ctx.pending.size >= selectionBudget.maxPending || selectionBudget.uriBytes + cost > selectionBudget.maxUriBytes) {
      selectionBudget.truncated = true;
      ctx.onTruncate('nodes');
      return false;
    }
    selectionBudget.uriBytes += cost;
    ctx.pending.add(url);
    return true;
  };

  const scheme = spec.subdivisionScheme;
  const scale = root.assetVersion.startsWith('1.0') ? 1 : maxScale(root.toRoot);
  const subtreeQueue: SubtreeWork[] = [{ rootLevel: 0, rootX: 0, rootY: 0, rootZ: 0 }];
  const childOffsets: ReadonlyArray<readonly [number, number, number]> = scheme === 'QUADTREE'
    ? [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]]
    : [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];

  while (subtreeQueue.length > 0 && !selectionBudget.truncated) {
    ctx.fetcher.throwIfAborted();
    const subRoot = subtreeQueue.pop()!;
    let subtreeUrl: string | undefined;
    try {
      const expanded = expandTemplateUri(spec.subtrees.uri, scheme, subRoot.rootLevel, subRoot.rootX, subRoot.rootY, subRoot.rootZ);
      const beforeIssues = ctx.issues.length;
      subtreeUrl = ctx.resolveChildUrl(expanded, root.tilesetUrl);
      if (ctx.issues.length > beforeIssues) {
        selectionBudget.diagnostics += ctx.issues.length - beforeIssues;
        if (selectionBudget.diagnostics >= selectionBudget.maxDiagnostics) {
          selectionBudget.truncated = true;
          ctx.onTruncate('nodes');
          break;
        }
      }
    } catch (err) {
      pushDiagnostic({
        url: root.tilesetUrl,
        severity: 'error',
        message: `implicit subtree URI: ${err instanceof Error ? err.message : String(err)}`,
        code: 'invalid-content',
      });
      continue;
    }
    if (!subtreeUrl) continue;
    if (ctx.isTruncated()) {
      addPending(subtreeUrl);
      continue;
    }

    let subtree: DecodedSubtree;
    try {
      const bytes = await ctx.fetcher.get(subtreeUrl);
      subtree = await decodeSubtree(bytes, subtreeUrl, scheme, spec.subtreeLevels, ctx.fetcher, root.contents.length);
    } catch (err) {
      if (err instanceof BudgetExhaustedError) {
        ctx.onTruncate(err.reason);
        addPending(subtreeUrl);
      } else {
        ctx.fetcher.throwIfAborted();
        pushDiagnostic({
          url: subtreeUrl,
          severity: 'error',
          message: `implicit subtree: ${err instanceof Error ? err.message : String(err)}`,
          code: err instanceof UrlPolicyError ? 'url-policy' : 'invalid-content',
        });
      }
      continue;
    }

    const nodeStack: NodeWork[] = [{ subtree, subtreeRoot: subRoot, localLevel: 0, lx: 0, ly: 0, lz: 0 }];
    while (nodeStack.length > 0 && !selectionBudget.truncated) {
      ctx.fetcher.throwIfAborted();
      const node = nodeStack.pop()!;
      const level = node.subtreeRoot.rootLevel + node.localLevel;
      if (level >= spec.availableLevels) continue;
      const depth = root.depth + level;
      if (depth > ctx.maxDepth) {
        pushDiagnostic({
          url: root.tilesetUrl,
          severity: 'error',
          message: `implicit tile depth ${depth} exceeds maxDepth ${ctx.maxDepth}; subtree skipped`,
          code: 'limit',
        });
        continue;
      }
      const scaleShift = Math.pow(2, node.localLevel);
      const x = node.subtreeRoot.rootX * scaleShift + node.lx;
      const y = node.subtreeRoot.rootY * scaleShift + node.ly;
      const z = scheme === 'OCTREE' ? node.subtreeRoot.rootZ * scaleShift + node.lz : 0;
      const availIdx = tileAvailabilityIndex(scheme, node.localLevel, node.lx, node.ly, node.lz);
      if (!node.subtree.tileAvailability.isAvailable(availIdx)) continue;

      // Level 0 is the implicit root tile, already charged by Traverser.run().
      if (level > 0) {
        if (ctx.getNodesVisited() >= ctx.maxNodes) {
          ctx.onTruncate('nodes');
          emitAvailableContents(root, spec, node, availIdx, level, x, y, z, undefined, ctx, selected, true, selectionBudget, addPending, pushDiagnostic);
          continue;
        }
        ctx.incNodesVisited();
      }

      const volume = subdivideVolume(root.tile.boundingVolume, scheme, level, x, y, z);
      if (volumeIntersects(ctx.query, volume, root.toRoot) === false) continue;

      const tileGeometricError = root.tile.geometricError / Math.pow(2, level);
      const canDescendLevel = level + 1 < spec.availableLevels;
      const atSubtreeBoundary = node.localLevel + 1 === spec.subtreeLevels;
      const availableChildren: Array<readonly [number, number, number]> = [];
      if (canDescendLevel && tileGeometricError * scale > ctx.target) {
        for (const [dx, dy, dz] of childOffsets) {
          const cx = node.lx * 2 + dx;
          const cy = node.ly * 2 + dy;
          const cz = scheme === 'OCTREE' ? node.lz * 2 + dz : 0;
          const isAvail = atSubtreeBoundary
            ? node.subtree.childSubtreeAvailability.isAvailable(scheme === 'QUADTREE' ? morton2D(cx, cy) : morton3D(cx, cy, cz))
            : node.subtree.tileAvailability.isAvailable(tileAvailabilityIndex(scheme, node.localLevel + 1, cx, cy, cz));
          if (isAvail) availableChildren.push([cx, cy, cz]);
        }
      }

      const refineFurther = availableChildren.length > 0;
      if (root.refine === 'ADD' || !refineFurther) {
        emitAvailableContents(root, spec, node, availIdx, level, x, y, z, { volume, tileGeometricError }, ctx, selected, false, selectionBudget, addPending, pushDiagnostic);
        if (selectionBudget.truncated) break;
      }
      if (refineFurther) {
        for (let i = availableChildren.length - 1; i >= 0; i--) {
          const [cx, cy, cz] = availableChildren[i];
          if (atSubtreeBoundary) {
            const childShift = Math.pow(2, spec.subtreeLevels);
            subtreeQueue.push({
              rootLevel: node.subtreeRoot.rootLevel + spec.subtreeLevels,
              rootX: node.subtreeRoot.rootX * childShift + cx,
              rootY: node.subtreeRoot.rootY * childShift + cy,
              rootZ: scheme === 'OCTREE' ? node.subtreeRoot.rootZ * childShift + cz : 0,
            });
          } else {
            nodeStack.push({ subtree: node.subtree, subtreeRoot: node.subtreeRoot, localLevel: node.localLevel + 1, lx: cx, ly: cy, lz: cz });
          }
        }
      }
    }
  }
}

function emitAvailableContents(
  root: ImplicitTileRoot,
  spec: ImplicitTilingJson,
  node: NodeWork,
  availIdx: number,
  level: number,
  x: number,
  y: number,
  z: number,
  resolved: { volume: BoundingVolumeJson; tileGeometricError: number } | undefined,
  ctx: ImplicitContext,
  selected: SelectedContent[],
  pendingOnly: boolean,
  budget: ImplicitSelectionBudget,
  addPending: (url: string) => boolean,
  pushDiagnostic: (issue: ReaderIssue) => void,
): void {
  const scheme = spec.subdivisionScheme;
  for (let i = 0; i < root.contents.length; i++) {
    if (budget.truncated) return;
    const avail = node.subtree.contentAvailability[i];
    if (!avail) {
      pushDiagnostic({
        url: root.tilesetUrl,
        severity: 'error',
        message: `implicit contentAvailability[${i}] missing for declared content template`,
        code: 'invalid-content',
      });
      return;
    }
    if (!avail.isAvailable(availIdx)) continue;
    if (++budget.attempts > budget.maxAttempts) {
      budget.truncated = true;
      ctx.onTruncate('nodes');
      return;
    }
    const template = root.contents[i].uri ?? root.contents[i].url;
    if (typeof template !== 'string' || !template) continue;
    let expanded: string;
    try {
      expanded = expandTemplateUri(template, scheme, level, x, y, z);
    } catch (err) {
      pushDiagnostic({
        url: root.tilesetUrl,
        severity: 'error',
        message: `implicit content URI: ${err instanceof Error ? err.message : String(err)}`,
        code: 'invalid-content',
      });
      continue;
    }
    const beforeIssues = ctx.issues.length;
    const url = ctx.resolveChildUrl(expanded, root.tilesetUrl);
    if (ctx.issues.length > beforeIssues) {
      budget.diagnostics += ctx.issues.length - beforeIssues;
      if (budget.diagnostics >= budget.maxDiagnostics) {
        budget.truncated = true;
        ctx.onTruncate('nodes');
        return;
      }
    }
    if (!url) continue;
    if (pendingOnly) {
      if (!addPending(url)) return;
      continue;
    }
    if (!resolved) continue;
    const urlBytes = utf8Encoder.encode(url).byteLength;
    if (budget.selectedCount >= budget.maxSelected || budget.uriBytes + urlBytes > budget.maxUriBytes) {
      budget.truncated = true;
      ctx.onTruncate('nodes');
      addPending(url);
      return;
    }
    budget.selectedCount++;
    budget.uriBytes += urlBytes;
    const parent: TilesetParent = {
      chain: root.tilesetChain, tilesetVersion: root.tilesetVersion, transform: root.toRoot,
      depth: root.depth + level + 1, refine: root.refine,
    };
    selected.push({
      url, tilesetUrl: root.tilesetUrl, tilesetChain: root.tilesetChain, assetVersion: root.assetVersion,
      tilesetVersion: root.tilesetVersion, transform: [...root.toRoot], geometricError: resolved.tileGeometricError,
      refine: root.refine, depth: root.depth + level, boundingVolume: resolved.volume, parent,
    });
  }
}
