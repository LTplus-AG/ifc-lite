/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSourceFrame, ContextUsePolicy } from '../snapshot-types.js';

export interface ElevationCogSource {
  id: string;
  url: string;
  etag: string;
  byteLength: number;
  revision: string;
  kind: 'DSM' | 'DTM' | 'mixed-relief';
  /** Bounds in the source's horizontal CRS; this pilot adapter uses WGS84 degrees. */
  bounds: readonly [number, number, number, number];
  frame: ContextSourceFrame;
  rights: ContextUsePolicy;
  /** Original source credit, preserved separately from modified output notices. */
  attribution: string;
  /** Prescribed credit for adapted/modified outputs; null when not supplied by the source. */
  modifiedAttribution: string | null;
  /** Prescribed liability notice accompanying distribution/communication. */
  liabilityNotice: string | null;
  noticeClauses: readonly string[];
  termsUrl: string;
  rightsConditions: readonly string[];
  /** Null means no per-sample measurement guarantee has been established. */
  accuracyMetres: number | null;
  uncertainty: readonly string[];
  acquisition: string | null;
  overviewResampling: 'provider-average' | 'unknown';
}
export interface ElevationBudget {
  maxRequests: number;
  maxBytes: number;
  maxSamples: number;
  /** Whole TIFF blocks are decoded even for a tiny window. */
  maxDecodedBytes: number;
}
/** 'signed' adds a short-lived public read token; it never becomes part of provenance. */
export type ElevationTransport = { kind: 'service'; endpoint: string } | { kind: 'signed'; token: string };
export interface ElevationWindowOptions {
  bounds: readonly [number, number, number, number];
  /** 0 is the full-resolution image; positive indices select provider overviews. */
  imageIndex?: number;
  haloPixels?: number;
  budget?: Partial<ElevationBudget>;
  signal?: AbortSignal;
  /** Total read deadline, including source metadata and ranges. Default 15000 ms. */
  timeoutMs?: number;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Explicit relay route prefix (same origin or an operator-configured service) or signed public token.
   * Source provenance continues to identify the pinned upstream object.
   */
  transport?: ElevationTransport;
  /** Discover only the bounded AOI subset of a catalog, never a planet catalog.
   * 'service' asks an operator relay and requires its transport. 'planetary-computer'
   * needs no operator: one-degree tiles are named by position and pinned by a HEAD request. */
  catalog?: 'service' | 'planetary-computer';
  /** Split antimeridian-crossing bounds (west > east) into ordered partitions under one budget. */
  splitDateline?: boolean;
}
export interface ElevationWindowGrid {
  width: number;
  height: number;
  /** Source-coordinate centre of pixel (0,0), including overview centre shift. */
  origin: readonly [number, number];
  /** Signed source-coordinate step; north-up rows usually have negative dy. */
  spacing: readonly [number, number];
  elevations: Float32Array;
  /** 1 = missing sample; no holes are interpolated or filled. */
  nodata: Uint8Array;
  frame: ContextSourceFrame;
  source: ElevationCogSource;
  sampling: { imageIndex: number; pixelInterpretation: 'area' | 'point'; resampling: 'none'; overviewResampling: string; haloClipped: boolean };
}
export type ElevationGapCode = 'invalid-request' | 'outside-source' | 'dateline-split-required'
  | 'polar-outside-source' | 'budget-exceeded' | 'source-changed' | 'range-unavailable'
  | 'unsupported-raster' | 'cancelled' | 'source-unavailable';
export type ElevationWindowResult =
  | { kind: 'grid'; grid: ElevationWindowGrid; transport: { requests: number; bytes: number } }
  | { kind: 'gap'; code: ElevationGapCode; message: string; transport: { requests: number; bytes: number } };
