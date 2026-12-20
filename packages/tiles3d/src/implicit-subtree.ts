/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 3D Tiles 1.1 implicit tiling geometry and subtree binary/JSON decoder.
 * Validates all buffer/bufferView bounds and bit counts before reading.
 */

import { decodeUtf8 } from './bytes.js';
import type { BudgetedFetcher } from './fetcher.js';
import type { BoundingVolumeJson, ImplicitTilingJson } from './tileset-types.js';
import { resolveUri } from './traverse.js';

const SUBTREE_MAGIC = 0x74627573; // 'subt' little-endian
const MAX_IMPLICIT_LEVELS = 30;
const MAX_SUBTREE_LEVELS = 12;

interface SubtreeAvailabilityJson {
  bitstream?: number;
  constant?: number;
  availableCount?: number;
}
interface SubtreeBufferJson {
  uri?: string;
  byteLength: number;
}
interface SubtreeBufferViewJson {
  buffer: number;
  byteOffset: number;
  byteLength: number;
}
interface SubtreeJson {
  buffers?: SubtreeBufferJson[];
  bufferViews?: SubtreeBufferViewJson[];
  tileAvailability: SubtreeAvailabilityJson;
  contentAvailability?: SubtreeAvailabilityJson[];
  childSubtreeAvailability?: SubtreeAvailabilityJson;
}

export interface DecodedAvailability {
  isAvailable(index: number): boolean;
}

export interface DecodedSubtree {
  tileAvailability: DecodedAvailability;
  contentAvailability: DecodedAvailability[];
  childSubtreeAvailability: DecodedAvailability;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 2D Morton index (interleaves bits of x and y). */
export function morton2D(x: number, y: number): number {
  let code = 0;
  for (let bit = 0; bit < 15; bit++) {
    code |= ((x >>> bit) & 1) << (2 * bit);
    code |= ((y >>> bit) & 1) << (2 * bit + 1);
  }
  return code >>> 0;
}

/** 3D Morton index (interleaves bits of x, y and z). */
export function morton3D(x: number, y: number, z: number): number {
  let code = 0;
  for (let bit = 0; bit < 10; bit++) {
    code |= ((x >>> bit) & 1) << (3 * bit);
    code |= ((y >>> bit) & 1) << (3 * bit + 1);
    code |= ((z >>> bit) & 1) << (3 * bit + 2);
  }
  return code >>> 0;
}

/** Bit offset of localLevel inside a subtree bitstream. */
export function levelOffset(scheme: 'QUADTREE' | 'OCTREE', localLevel: number): number {
  const factor = scheme === 'QUADTREE' ? 4 : 8;
  return (Math.pow(factor, localLevel) - 1) / (factor - 1);
}

export function tileAvailabilityIndex(
  scheme: 'QUADTREE' | 'OCTREE',
  localLevel: number,
  lx: number,
  ly: number,
  lz: number,
): number {
  return levelOffset(scheme, localLevel) + (scheme === 'QUADTREE' ? morton2D(lx, ly) : morton3D(lx, ly, lz));
}

export function expandTemplateUri(
  template: string,
  scheme: 'QUADTREE' | 'OCTREE',
  level: number,
  x: number,
  y: number,
  z: number,
): string {
  const replaced = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    if (key === 'level') return String(level);
    if (key === 'x') return String(x);
    if (key === 'y') return String(y);
    if (key === 'z' && scheme === 'OCTREE') return String(z);
    throw new Error(`unsupported implicit tiling URI template variable "{${key}}"`);
  });
  if (replaced.includes('{') || replaced.includes('}')) {
    throw new Error(`malformed implicit tiling URI template "${template}"`);
  }
  return replaced;
}

/** Subdivide a root bounding volume (region or box) to the given implicit tile coordinates. */
export function subdivideVolume(
  root: BoundingVolumeJson,
  scheme: 'QUADTREE' | 'OCTREE',
  level: number,
  x: number,
  y: number,
  z: number,
): BoundingVolumeJson {
  const cells = Math.pow(2, level);
  if (root.region && root.region.length >= 6) {
    const [w, s, e, n, h0, h1] = root.region;
    const twoPi = 2 * Math.PI;
    const lonSpan = e >= w ? e - w : e + twoPi - w;
    const dx = lonSpan / cells;
    const dy = (n - s) / cells;
    let west = w;
    let east = e;
    if (dx > 0) {
      const wrapWest = (rad: number): number => {
        let v = (((rad + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
        if (Math.abs(v - Math.PI) < 1e-12) v = -Math.PI;
        return v;
      };
      const wrapEast = (rad: number): number => {
        let v = (((rad + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
        if (Math.abs(v + Math.PI) < 1e-12) v = Math.PI;
        return v;
      };
      west = wrapWest(w + x * dx);
      east = wrapEast(w + (x + 1) * dx);
    }
    const south = s + y * dy;
    if (scheme === 'OCTREE') {
      const dz = (h1 - h0) / cells;
      const minH = h0 + z * dz;
      return { region: [west, south, east, south + dy, minH, minH + dz] };
    }
    return { region: [west, south, east, south + dy, h0, h1] };
  }
  if (root.box && root.box.length >= 12) {
    const [cx, cy, cz, xx, xy, xz, yx, yy, yz, zx, zy, zz] = root.box;
    const inv = 1 / cells;
    const fx = -1 + (2 * x + 1) * inv;
    const fy = -1 + (2 * y + 1) * inv;
    const fz = scheme === 'OCTREE' ? -1 + (2 * z + 1) * inv : 0;
    const zScale = scheme === 'OCTREE' ? inv : 1;
    return {
      box: [
        cx + fx * xx + fy * yx + fz * zx,
        cy + fx * xy + fy * yy + fz * zy,
        cz + fx * xz + fy * yz + fz * zz,
        xx * inv, xy * inv, xz * inv,
        yx * inv, yy * inv, yz * inv,
        zx * zScale, zy * zScale, zz * zScale,
      ],
    };
  }
  throw new Error('implicit tiling requires a region or box boundingVolume');
}

export function validateImplicitHeader(spec: unknown): ImplicitTilingJson {
  if (!isRecord(spec)) throw new Error('implicitTiling must be an object');
  const scheme = spec.subdivisionScheme;
  if (scheme !== 'QUADTREE' && scheme !== 'OCTREE') {
    throw new Error(`unsupported implicitTiling subdivisionScheme "${String(scheme)}"`);
  }
  const { subtreeLevels, availableLevels } = spec;
  if (typeof subtreeLevels !== 'number' || !Number.isInteger(subtreeLevels) || subtreeLevels < 1 || subtreeLevels > MAX_SUBTREE_LEVELS) {
    throw new Error(`implicitTiling.subtreeLevels must be an integer in 1..${MAX_SUBTREE_LEVELS}`);
  }
  if (typeof availableLevels !== 'number' || !Number.isInteger(availableLevels) || availableLevels < 1 || availableLevels > MAX_IMPLICIT_LEVELS) {
    throw new Error(`implicitTiling.availableLevels must be an integer in 1..${MAX_IMPLICIT_LEVELS}`);
  }
  if (!isRecord(spec.subtrees) || typeof spec.subtrees.uri !== 'string' || !spec.subtrees.uri.length) {
    throw new Error('implicitTiling.subtrees.uri must be a non-empty string');
  }
  return { subdivisionScheme: scheme, subtreeLevels, availableLevels, subtrees: { uri: spec.subtrees.uri } };
}

function decodeAvailability(
  avail: SubtreeAvailabilityJson | undefined,
  views: Uint8Array[],
  expectedBits: number,
  label: string,
): DecodedAvailability {
  if (!avail || !isRecord(avail)) {
    throw new Error(`${label} must be a valid availability object`);
  }
  if (avail.constant !== undefined && avail.bitstream !== undefined) {
    throw new Error(`${label} cannot declare both constant and bitstream`);
  }
  if (avail.constant !== undefined) {
    if (avail.constant !== 0 && avail.constant !== 1) throw new Error(`${label} constant availability must be 0 or 1`);
    const bit = avail.constant === 1;
    return { isAvailable: (index) => index >= 0 && index < expectedBits && bit };
  }
  if (avail.bitstream !== undefined) {
    const idx = avail.bitstream;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= views.length) {
      throw new Error(`${label} bitstream bufferView index out of range`);
    }
    const bytes = views[idx];
    const neededBytes = Math.ceil(expectedBits / 8);
    if (bytes.byteLength < neededBytes) throw new Error(`${label} bitstream too short (${bytes.byteLength} < ${neededBytes} bytes)`);
    return {
      isAvailable: (index) => index >= 0 && index < expectedBits && ((bytes[index >>> 3] >>> (index & 7)) & 1) === 1,
    };
  }
  throw new Error(`${label} requires either constant or bitstream`);
}

function readUint64Safe(view: DataView, offset: number, label: string): number {
  const value = view.getUint32(offset + 4, true) * 0x100000000 + view.getUint32(offset, true);
  if (!Number.isSafeInteger(value)) throw new Error(`${label} exceeds safe integer range`);
  return value;
}

/** Parse either a binary `.subtree` file or a JSON subtree with optional external buffers. */
export async function decodeSubtree(
  bytes: Uint8Array,
  url: string,
  scheme: 'QUADTREE' | 'OCTREE',
  subtreeLevels: number,
  fetcher: BudgetedFetcher,
  expectedContentCount?: number,
): Promise<DecodedSubtree> {
  let json: SubtreeJson;
  let internalBinary: Uint8Array | undefined;
  if (bytes.byteLength >= 24 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === SUBTREE_MAGIC) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 24);
    const version = view.getUint32(4, true);
    if (version !== 1) throw new Error(`unsupported subtree binary version ${version}`);
    const jsonLen = readUint64Safe(view, 8, 'subtree jsonByteLength');
    const binLen = readUint64Safe(view, 16, 'subtree binaryByteLength');
    if (24 + jsonLen + binLen > bytes.byteLength) throw new Error('truncated binary subtree payload');
    json = JSON.parse(decodeUtf8(bytes.subarray(24, 24 + jsonLen))) as SubtreeJson;
    if (binLen > 0) internalBinary = bytes.subarray(24 + jsonLen, 24 + jsonLen + binLen);
  } else {
    json = JSON.parse(decodeUtf8(bytes)) as SubtreeJson;
  }
  if (!isRecord(json) || !isRecord(json.tileAvailability)) throw new Error('subtree missing tileAvailability');

  const buffers: Uint8Array[] = [];
  const rawBuffers = Array.isArray(json.buffers) ? json.buffers : [];
  for (let i = 0; i < rawBuffers.length; i++) {
    const buf = rawBuffers[i];
    if (!isRecord(buf) || typeof buf.byteLength !== 'number' || !Number.isInteger(buf.byteLength) || buf.byteLength < 0) {
      throw new Error(`invalid subtree buffer[${i}]`);
    }
    if (typeof buf.uri === 'string' && buf.uri.length > 0) {
      const bufUrl = resolveUri(buf.uri, url);
      fetcher.policy?.check(bufUrl);
      const data = await fetcher.get(bufUrl);
      if (data.byteLength < buf.byteLength) throw new Error(`external subtree buffer[${i}] truncated`);
      buffers.push(data.subarray(0, buf.byteLength));
    } else if (i === 0 && internalBinary) {
      if (internalBinary.byteLength < buf.byteLength) throw new Error('internal subtree buffer truncated');
      buffers.push(internalBinary.subarray(0, buf.byteLength));
    } else {
      throw new Error(`subtree buffer[${i}] has no uri and no internal binary payload`);
    }
  }

  const views: Uint8Array[] = [];
  const rawViews = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  for (let i = 0; i < rawViews.length; i++) {
    const bv = rawViews[i];
    if (
      !isRecord(bv) || !Number.isInteger(bv.buffer) || bv.buffer < 0 || bv.buffer >= buffers.length
      || !Number.isInteger(bv.byteOffset) || bv.byteOffset < 0 || !Number.isInteger(bv.byteLength) || bv.byteLength < 0
    ) {
      throw new Error(`invalid subtree bufferView[${i}]`);
    }
    const parent = buffers[bv.buffer];
    if (bv.byteOffset + bv.byteLength > parent.byteLength) throw new Error(`subtree bufferView[${i}] exceeds buffer bounds`);
    views.push(parent.subarray(bv.byteOffset, bv.byteOffset + bv.byteLength));
  }

  const totalTiles = levelOffset(scheme, subtreeLevels);
  const childSubtreeCount = Math.pow(scheme === 'QUADTREE' ? 4 : 8, subtreeLevels);
  let rawContents: SubtreeAvailabilityJson[];
  if (json.contentAvailability === undefined) {
    if (expectedContentCount !== undefined && expectedContentCount > 0) {
      throw new Error(`subtree missing contentAvailability for ${expectedContentCount} declared content template(s)`);
    }
    rawContents = [];
  } else if (Array.isArray(json.contentAvailability)) {
    rawContents = json.contentAvailability;
  } else if (isRecord(json.contentAvailability)) {
    rawContents = [json.contentAvailability as SubtreeAvailabilityJson];
  } else {
    throw new Error('subtree contentAvailability must be an availability object or array');
  }
  if (expectedContentCount !== undefined && rawContents.length !== expectedContentCount) {
    throw new Error(`subtree contentAvailability length (${rawContents.length}) does not match declared content templates (${expectedContentCount})`);
  }
  return {
    tileAvailability: decodeAvailability(json.tileAvailability, views, totalTiles, 'tileAvailability'),
    contentAvailability: rawContents.map((entry, idx) => decodeAvailability(entry, views, totalTiles, `contentAvailability[${idx}]`)),
    childSubtreeAvailability: decodeAvailability(json.childSubtreeAvailability, views, childSubtreeCount, 'childSubtreeAvailability'),
  };
}

export const MAX_IMPLICIT_SELECTED_CONTENTS = 4_096;
export const MAX_IMPLICIT_PENDING_URLS = 4_096;
export const MAX_IMPLICIT_URI_BYTES = 2 * 1024 * 1024;
export const MAX_IMPLICIT_EXPANSION_ATTEMPTS = 8_192;
export const MAX_IMPLICIT_DIAGNOSTICS = 256;

export interface ImplicitSelectionBudget {
  readonly maxSelected: number;
  readonly maxPending: number;
  readonly maxUriBytes: number;
  readonly maxAttempts: number;
  readonly maxDiagnostics: number;
  selectedCount: number;
  uriBytes: number;
  attempts: number;
  diagnostics: number;
  truncated: boolean;
}

export function createImplicitSelectionBudget(): ImplicitSelectionBudget {
  return {
    maxSelected: MAX_IMPLICIT_SELECTED_CONTENTS,
    maxPending: MAX_IMPLICIT_PENDING_URLS,
    maxUriBytes: MAX_IMPLICIT_URI_BYTES,
    maxAttempts: MAX_IMPLICIT_EXPANSION_ATTEMPTS,
    maxDiagnostics: MAX_IMPLICIT_DIAGNOSTICS,
    selectedCount: 0,
    uriBytes: 0,
    attempts: 0,
    diagnostics: 0,
    truncated: false,
  };
}

const budgetUtf8Encoder = new TextEncoder();

/** Record a pending URL under the shared pending-count and UTF-8 URI-byte caps. */
export function addBoundedPendingUrl(
  pending: Set<string>,
  budget: ImplicitSelectionBudget,
  url: string,
): boolean {
  if (pending.has(url)) return true;
  const cost = budgetUtf8Encoder.encode(url).byteLength;
  if (pending.size >= budget.maxPending || budget.uriBytes + cost > budget.maxUriBytes) {
    budget.truncated = true;
    return false;
  }
  budget.uriBytes += cost;
  pending.add(url);
  return true;
}

/** Resolve an unvisited implicit tile's root subtree URL without throwing on malformed templates/URIs. */
export function tryResolveImplicitRootSubtreeUrl(implicitTiling: unknown, baseUrl: string): string | undefined {
  try {
    const spec = validateImplicitHeader(implicitTiling);
    const expanded = expandTemplateUri(spec.subtrees.uri, spec.subdivisionScheme, 0, 0, 0, 0);
    return resolveUri(expanded, baseUrl);
  } catch {
    // swallow-ok: used only while already truncated on node exhaustion to omit unresolvable pending markers.
    return undefined;
  }
}
