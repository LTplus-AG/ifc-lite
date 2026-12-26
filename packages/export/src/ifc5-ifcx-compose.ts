/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compose the IFCX stack a store was opened from. Viewer `source` is layer 0 only. */

import { composeIfcx, parseIfcxJson, type ComposedNode, type IfcxFile } from '@ifc-lite/ifcx';
import type { IfcDataStore } from '@ifc-lite/parser';

type IfcxNodeJson = IfcxFile['data'][number];
type ParsedStack = { first: IfcxFile | null; data: IfcxNodeJson[] } | null;
const parsedByStore = new WeakMap<IfcDataStore, ParsedStack>();

function federatedIfcxLayers(store: IfcDataStore): Array<{ buffer: ArrayBuffer }> | undefined {
  const layers = Reflect.get(store, '_federatedBuffers');
  if (!Array.isArray(layers)) return undefined;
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
function parsedIfcxStack(store: IfcDataStore): ParsedStack {
  const cached = parsedByStore.get(store);
  if (cached !== undefined) return cached;
  let parsed: ParsedStack = null;
  if (store.schemaVersion === 'IFC5') {
    const layers = federatedIfcxLayers(store);
    if (layers) {
      if (layers.length === 0) {
        parsed = { first: null, data: [] };
      } else {
        const files = layers.map((layer) => parseLayer(layer.buffer));
        parsed = { first: files[0], data: files.flatMap((file) => file.data) };
      }
    } else if (store.source?.byteLength) {
      const first = parseIfcxJson(store.source.decodeUtf8(0, store.source.byteLength)) as IfcxFile;
      parsed = { first, data: first.data as IfcxNodeJson[] };
    }
  }
  parsedByStore.set(store, parsed);
  return parsed;
}

/** Every IFCX node record of the opened stack, weakest layer first. */
export function ifcxSourceData(store: IfcDataStore): IfcxNodeJson[] | null {
  return parsedIfcxStack(store)?.data ?? null;
}

export const ALL_LAYERS_DISABLED_ERROR_NAME = 'AllLayersDisabledError';
export const ALL_LAYERS_DISABLED_MESSAGE =
  'All layers are switched off. Switch on at least one layer to export.';

/** True only when `store` comes from a federated IFCX stack whose layers are all switched off. */
export function allFederatedLayersDisabled(store: IfcDataStore): boolean {
  if (store.schemaVersion !== 'IFC5') return false;
  const layers = Reflect.get(store, '_federatedBuffers');
  return Array.isArray(layers) && layers.length === 0;
}

/** Refusal raised when exporting a federated IFCX model with all layers off and nothing created. */
export function createAllLayersDisabledError(): Error {
  const error = new Error(ALL_LAYERS_DISABLED_MESSAGE);
  error.name = ALL_LAYERS_DISABLED_ERROR_NAME;
  return error;
}

/** Compose the IFCX stack the store was opened from. */
export function composeIfcxStore(store: IfcDataStore): Map<string, ComposedNode> | null {
  const parsed = parsedIfcxStack(store);
  if (!parsed) return null;
  if (!parsed.first) return new Map();
  return composeIfcx({ ...parsed.first, data: parsed.data });
}
