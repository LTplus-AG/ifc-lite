/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact GPU page types for finished-scene snapshots (types only — runtime
 * packing lives in the lazy OPFS codec and staging shares `scene-snapshot-batches.ts`).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { MeshFinish } from './types.js';
import type { CompactPage, CompactSlot } from './compact-store.js';
import type { LodPart } from './lod-parts.js';

type Vec3 = [number, number, number];

export interface CompactSnapshotSource {
  pages: Iterable<CompactPage>;
  slotOf(mesh: MeshData): CompactSlot | undefined;
}

export interface SceneSnapshotCompactPage {
  key: string;
  colorKey: string;
  color: [number, number, number, number];
  finish?: MeshFinish;
  origin: Vec3;
  bounds: { min: Vec3; max: Vec3 };
  quantized: { min: Vec3; step: number };
  normalModes?: true;
  modelIndex?: number;
  expressIds: Uint32Array;
  vertexData: Uint8Array;
  indices: Uint16Array;
  lodParts?: LodPart[];
  lod1Indices?: Uint16Array;
  lod1VertexData?: Uint8Array;
}
