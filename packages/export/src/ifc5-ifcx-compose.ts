/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compose the IFCX stack a store was opened from. Viewer `source` is layer 0 only. */

import { composeIfcx, parseIfcxJson, type ComposedNode, type IfcxFile } from '@ifc-lite/ifcx';
import type { IfcDataStore } from '@ifc-lite/parser';

type IfcxNodeJson = IfcxFile['data'][number];

function federatedIfcxLayers(store: IfcDataStore): Array<{ buffer: ArrayBuffer }> | undefined {
  const layers = Reflect.get(store, '_federatedBuffers');
  if (!Array.isArray(layers) || layers.length < 2) return undefined;
  const parsed: Array<{ buffer: ArrayBuffer }> = [];
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object' || !('buffer' in layer) || !(layer.buffer instanceof ArrayBuffer)) return undefined;
    parsed.push({ buffer: layer.buffer });
  }
  return parsed;
}

function parseLayer(buffer: ArrayBuffer | Uint8Array): IfcxFile {
  const text = buffer instanceof ArrayBuffer
    ? new TextDecoder().decode(buffer)
    : new TextDecoder().decode(buffer);
  return parseIfcxJson(text) as IfcxFile;
}

/** Parse each opened IFCX layer once: header from layer 0, data weakest first. */
function parsedIfcxStack(store: IfcDataStore): { first: IfcxFile; data: IfcxNodeJson[] } | null {
  if (store.schemaVersion !== 'IFC5') return null;
  const layers = federatedIfcxLayers(store);
  if (layers) {
    const files = layers.map((layer) => parseLayer(layer.buffer));
    return { first: files[0], data: files.flatMap((file) => file.data) };
  }
  if (!store.source?.byteLength) return null;
  const first = parseIfcxJson(store.source.decodeUtf8(0, store.source.byteLength)) as IfcxFile;
  return { first, data: first.data as IfcxNodeJson[] };
}

/** Every IFCX node record of the opened stack, weakest layer first. */
export function ifcxSourceData(store: IfcDataStore): IfcxNodeJson[] | null {
  return parsedIfcxStack(store)?.data ?? null;
}

/** Compose the IFCX stack the store was opened from. */
export function composeIfcxStore(store: IfcDataStore): Map<string, ComposedNode> | null {
  const parsed = parsedIfcxStack(store);
  if (!parsed) return null;
  return composeIfcx({ ...parsed.first, data: parsed.data });
}
