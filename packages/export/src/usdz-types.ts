/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Types, options, limits, and error definitions for phone-ready USDZ export.
 */

export type UsdzExportErrorCode =
  | 'INVALID_OPTION'
  | 'NO_RENDER_GEOMETRY'
  | 'INVALID_TEXTURE'
  | 'UNSAFE_TEXTURE_PATH'
  | 'LIMIT_EXCEEDED'
  | 'INVALID_ARCHIVE';

export class UsdzExportError extends Error {
  readonly code: UsdzExportErrorCode;

  constructor(code: UsdzExportErrorCode, message: string) {
    super(message);
    this.name = 'UsdzExportError';
    this.code = code;
  }
}

/**
 * Length units authored into `metersPerUnit` and the root stage scale.
 * - `'centimeters'`: `metersPerUnit = 0.01` with 100x metre-to-cm scale (phone AR default).
 * - `'meters'`: `metersPerUnit = 1` with 1x scale.
 */
export type UsdzUnits = 'centimeters' | 'meters';

/** Stage vertical axis (`upAxis`). Mobile viewers expect `'Y'` (default). */
export type UsdzUpAxis = 'Y' | 'Z';

export interface UsdzExportOptions {
  /** Output length units (default `'centimeters'`, i.e. `metersPerUnit = 0.01`). */
  units?: UsdzUnits;
  /** Stage up-axis (default `'Y'` for phone viewers). */
  upAxis?: UsdzUpAxis;
  /**
   * Center the model horizontally at X=0, Z=0 and rest its bottom on Y=0 (or strip
   * large world-frame shifts on `/World`) so phone viewers open the model in view.
   * Default `true`.
   */
  centerAtOrigin?: boolean;
  /** Author recorded in `customLayerData.author` (default `'ifc-lite'`). */
  author?: string;
  /** Root USD filename inside the archive (default `'scene.usda'`). Must end in `.usda`, `.usd`, or `.usdc`. */
  stageName?: string;
  /** Embed IFC surface textures (blob/pixel/image textures) when present (default `true`). */
  includeTextures?: boolean;
  /** Optional external texture resources (e.g. `.ifcZIP` sibling PNG/JPEG files, keyed by basename or relative path). */
  resources?: ReadonlyMap<string, Uint8Array>;
  /** Maximum total uncompressed USDZ archive bytes (default 256 MiB). */
  maxArchiveBytes?: number;
  /** Maximum entries in a USDZ archive (default 4096). */
  maxEntries?: number;
}

export interface UsdzArchiveEntry {
  /** Forward-slash relative path inside the archive (e.g. `'scene.usda'`, `'textures/wood.png'`). */
  name: string;
  /** Raw uncompressed payload bytes. */
  data: Uint8Array;
}

export interface UsdzArchiveEntryInfo {
  name: string;
  compressionMethod: number;
  flags: number;
  crc32: number;
  expectedCrc32: number;
  size: number;
  localHeaderOffset: number;
  dataOffset: number;
  aligned64: boolean;
}

export interface UsdzArchiveReport {
  valid: boolean;
  errors: string[];
  entries: UsdzArchiveEntryInfo[];
  rootStageName: string;
  upAxis: string | null;
  metersPerUnit: number | null;
  referencedAssets: string[];
  missingAssets: string[];
}

export interface UsdzExportResult {
  bytes: Uint8Array;
  stageName: string;
  units: UsdzUnits;
  metersPerUnit: number;
  upAxis: UsdzUpAxis;
  meshCount: number;
  textureCount: number;
  entryCount: number;
  warnings: string[];
}

export const USDZ_DEFAULTS = {
  units: 'centimeters' as UsdzUnits,
  upAxis: 'Y' as UsdzUpAxis,
  centerAtOrigin: true,
  author: 'ifc-lite',
  stageName: 'scene.usda',
  includeTextures: true,
  maxArchiveBytes: 256 * 1024 * 1024,
  maxEntries: 4096,
  maxTextureDimension: 16384,
} as const;
