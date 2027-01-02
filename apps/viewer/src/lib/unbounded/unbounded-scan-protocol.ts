/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SerializedEntityBlocks } from './entity-block-index.js';
import type { AppendScanPayload } from './opfs-storage-host.js';
import type { ProjectUnitClasses } from './project-unit-classes.js';
import type { UnboundedTileMeta } from './tile-codec.js';
import type { UnboundedSpatialTreeData } from './unbounded-spatial-tree.js';

type Point = [number, number, number];

export interface ScanFrame {
  lengthScale: number;
  /** The scan measures no angles. It only compares this one with those of the projects. */
  planeAngleToRadians?: number;
  rtcZup: Point;
  needsShift: boolean;
  /** The scout could not establish a usable scale. A duplicate may replace that unit in the full scan. */
  lengthUnitRefused?: true;
  /** Resolve a missing scout reference against the block index before publishing geometry. */
  lengthUnitPending?: true;
}

export interface ScoutResult extends ScanFrame {
  schema: string;
  planeAngleToRadians: number;
  /** What the scan assumed about the units and wrote to the console. */
  unitReports?: string[];
  /** The units of the projects in the head, when they differ. The full scan reads all of them. */
  projectUnits?: ProjectUnitClasses;
  preamble: Uint8Array;
  blocks: SerializedEntityBlocks;
  firstProductIds: Uint32Array;
  repMapIds: Uint32Array;
  voidKeys: Uint32Array;
  voidVals: Uint32Array;
  styleKeys: Uint32Array;
  styleVals: Uint32Array;
  matKeys: Uint32Array;
  matVals: Uint32Array;
  typeKeys: Uint32Array;
  typeVals: Uint32Array;
  window0BoundsMin: Point;
  window0BoundsMax: Point;
  shadowedRecords?: Blob;
}

export interface ScanCompletePayload {
  totalEntities: number;
  oversizedIdCount: number;
  truncatedRecordCount: number;
  totalProducts: number;
  stripeHashes: string[];
  knownRepMapIds: Uint32Array;
  blocks: SerializedEntityBlocks;
  tiles: UnboundedTileMeta[];
  boundsMinYup: Point;
  boundsMaxYup: Point;
  spatialTree: UnboundedSpatialTreeData;
  /** Set when the heights of storeys are looked up. */
  unreadStoreys?: number;
  shadowedRecords?: File;
  unresolvedDuplicates?: true;
  joinedBlocks?: boolean;
  /** With more than one, in the order of the file. */
  projectIds?: number[];
  /** What the second scan was made with, in place of what the scout said. */
  replayUnits?: Pick<ScoutResult, 'lengthScale' | 'planeAngleToRadians' | 'unitReports' | 'projectUnits'>
    & Partial<Pick<ScanFrame, 'rtcZup' | 'needsShift'>>;
}

// The hot tables live in OPFS. Bound the remaining resident metadata too,
// including adversarial input with a decreasing ID on every record.
// An index with MAX_BLOCKS joins neighbouring blocks and goes on.
export const MAX_BLOCKS = 2 ** 21;
export const MAX_MAPS = 2 ** 18;
export const MAX_TILES = 2 ** 19;

export const SCAN_CREDITS = 4;
export type ScanRequest =
  | { kind: 'scout'; file: File; wasmModule: WebAssembly.Module | null }
  | { kind: 'scanFull'; file: File; frame: ScanFrame; folder?: string }
  | { kind: 'replayReady' }
  | { kind: 'credit' };

export type ScanReply =
  | { kind: 'scoutDone'; scout: ScoutResult }
  | { kind: 'scanBatch'; batch: AppendScanPayload; bytesScanned: number; totalEntities: number }
  | { kind: 'scanAlive'; limitMs: number }
  | { kind: 'scanReplay'; projectUnits?: true }
  | { kind: 'scanComplete'; result: ScanCompletePayload }
  | { kind: 'error'; error: string; lengthUnitRefused?: true };

/** Several typed views can share one buffer. Never detach a buffer twice. */
export function scanTransfers(...records: object[]): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const record of records) {
    for (const value of Object.values(record)) {
      if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) buffers.add(value.buffer);
    }
  }
  return [...buffers];
}
