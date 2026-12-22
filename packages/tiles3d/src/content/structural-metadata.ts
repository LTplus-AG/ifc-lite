/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { bufferViewBytes, type Gltf, type GltfPrimitive } from './gltf.js';
import { isCount } from '../bytes.js';
import { defaultMetadataDecoder } from './metadata-runtime.js';

export interface MetadataTable { class: string; rows: Record<string, unknown>[] }
export interface StructuralMetadataResult { tables: MetadataTable[]; issues: string[]; complete: boolean }
export interface StructuralMetadataRequest { extensionJson: string; bytes: Uint8Array; spansJson: string }
export type MetadataDecoder = (request: StructuralMetadataRequest) => Promise<StructuralMetadataResult>;
export interface MetadataOptions {
  /** Optional reviewed native/worker decoder; defaults to the small standalone context WASM. */
  decodeMetadata?: MetadataDecoder;
  metadataWasm?: { url?: string | URL; bytes?: Uint8Array };
  /** Source-declared building key, e.g. basemap.de gml_id. Never guessed from geometry proximity. */
  metadataIdentityProperty?: string;
}
export interface MetadataJoin { table: number; nullFeatureId?: number; featureCount: number }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
/** Transport only: all numerical/string/offset interpretation belongs to Rust. */
export async function structuralMetadata(gltf: Gltf, options: MetadataOptions, unsupported: (message: string) => void): Promise<StructuralMetadataResult | undefined> {
  const extension = record(gltf.json.extensions?.EXT_structural_metadata);
  if (!extension) {
    if (gltf.json.extensionsUsed?.includes('EXT_structural_metadata')) unsupported('EXT_structural_metadata is declared but its root extension is missing');
    return undefined;
  }
  try {
    const extensionJson = JSON.stringify(extension);
    if (extensionJson.length > 4 * 1024 * 1024) throw new Error('metadata JSON exceeds 4 MiB');
    const ids = new Set<number>();
    if (Array.isArray(extension.propertyTables)) {
      if (extension.propertyTables.length > 64) throw new Error('metadata table budget exceeded');
      for (const table of extension.propertyTables) {
        const properties = record(record(table)?.properties);
        if (properties && Object.keys(properties).length > 64) throw new Error('metadata property budget exceeded');
        for (const property of Object.values(properties ?? {})) {
          const p = record(property);
          for (const key of ['values', 'arrayOffsets', 'stringOffsets']) if (p && Object.hasOwn(p, key)) {
            if (!isCount(p[key]) || p[key] >= 4096) throw new Error('metadata bufferView index exceeds budget');
            ids.add(p[key]);
          }
        }
      }
    }
    const views = new Map<number, Uint8Array>(); let total = 0;
    for (const id of [...ids].sort((a, b) => a - b)) {
      const bytes = bufferViewBytes(gltf, id); total += bytes.byteLength;
      if (total > 32 * 1024 * 1024) throw new Error('metadata buffer budget exceeds 32 MiB');
      views.set(id, bytes);
    }
    const bytes = new Uint8Array(total); const spans: Array<[number, number]> = [];
    let offset = 0;
    for (let i = 0; i <= Math.max(-1, ...ids); i++) {
      const view = views.get(i); spans.push([offset, view?.byteLength ?? 0]);
      if (view) { bytes.set(view, offset); offset += view.byteLength; }
    }
    const result = await (options.decodeMetadata ?? defaultMetadataDecoder(options.metadataWasm))({ extensionJson, bytes, spansJson: JSON.stringify(spans) });
    if (!result.complete) {
      if (!result.issues.length) unsupported('EXT_structural_metadata decode is incomplete');
      for (const issue of result.issues) unsupported(`EXT_structural_metadata: ${issue}`);
    }
    return result;
  } catch (error) {
    unsupported(`EXT_structural_metadata unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** The property table is selected per primitive, never by assuming row ids share a global namespace. */
export function metadataJoin(primitive: GltfPrimitive, unsupported: (message: string) => void): MetadataJoin | undefined {
  const ext = record(primitive.extensions?.EXT_mesh_features);
  const sets = ext?.featureIds;
  if (!Array.isArray(sets) || !sets.length) return undefined;
  if (sets.length > 1) unsupported('EXT_mesh_features multiple feature ID sets are unsupported; using first set');
  const first = record(sets[0]);
  if (first && first.propertyTable === undefined) return undefined;
  if (!first || !isCount(first.attribute) || !isCount(first.propertyTable) || !isCount(first.featureCount)) {
    unsupported('EXT_mesh_features metadata join requires attribute, propertyTable and featureCount'); return undefined;
  }
  if (first.texture !== undefined) { unsupported('EXT_mesh_features texture IDs unsupported'); return undefined; }
  if (first.nullFeatureId !== undefined && !isCount(first.nullFeatureId)) { unsupported('EXT_mesh_features nullFeatureId is invalid'); return undefined; }
  return { table: first.propertyTable, featureCount: first.featureCount, ...(isCount(first.nullFeatureId) ? { nullFeatureId: first.nullFeatureId } : {}) };
}
