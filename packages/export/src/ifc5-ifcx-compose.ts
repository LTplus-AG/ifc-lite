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

function isStepSourceBytes(source: IfcDataStore['source'] | undefined): boolean {
  if (!source?.byteLength) return false;
  const end = Math.min(source.byteLength, 32);
  const raw = typeof source.decodeUtf8 === 'function'
    ? source.decodeUtf8(0, end)
    : source instanceof Uint8Array
      ? new TextDecoder().decode(source.subarray(0, end))
      : '';
  return raw.replace(/^\uFEFF/, '').trimStart().startsWith('ISO-10303-');
}

/**
 * True when `store` carries IFCX JSON data rather than STEP records.
 * `sourceKind` is authoritative (`'step'` is never IFCX even when `FILE_SCHEMA`
 * says `'IFC5'`); stores without `sourceKind` reject STEP bytes and keep the
 * legacy `'IFC5'` check otherwise.
 */
export function isIfcxStore(store: Pick<IfcDataStore, 'schemaVersion' | 'sourceKind' | 'source'>): boolean {
  if (store.sourceKind === 'step') return false;
  if (store.sourceKind === undefined && isStepSourceBytes(store.source)) return false;
  return store.schemaVersion === 'IFC5';
}

/**
 * True when `store` carries raw STEP records in `store.source`.
 * `sourceKind` is authoritative when present (`'step'` even for `FILE_SCHEMA(('IFC5'))`,
 * `'tabular'` is never STEP); stores without `sourceKind` accept STEP bytes or fall
 * back to `schemaVersion !== 'IFC5'`.
 */
export function isStepBackedStore(store: Pick<IfcDataStore, 'schemaVersion' | 'sourceKind' | 'source'>): boolean {
  if (!store.source?.length) return false;
  if (store.sourceKind !== undefined) return store.sourceKind === 'step';
  return store.schemaVersion !== 'IFC5' || isStepSourceBytes(store.source);
}

/** Parse each opened IFCX layer once: header from layer 0, data weakest first. */
function parsedIfcxStack(store: IfcDataStore): ParsedStack {
  const cached = parsedByStore.get(store);
  if (cached !== undefined) return cached;
  let parsed: ParsedStack = null;
  if (isIfcxStore(store)) {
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

/** The opened stack as one file: the header and schemas of the weakest layer, the records of all. */
export function ifcxSourceFile(store: IfcDataStore): IfcxFile | null {
  const parsed = parsedIfcxStack(store);
  return parsed?.first ? { ...parsed.first, data: parsed.data } : null;
}

/** Every IFCX node record of the opened stack, weakest layer first. */
export function ifcxSourceData(store: IfcDataStore): IfcxNodeJson[] | null {
  return parsedIfcxStack(store)?.data ?? null;
}

/** Compose the IFCX stack the store was opened from. */
export function composeIfcxStore(store: IfcDataStore): Map<string, ComposedNode> | null {
  const file = ifcxSourceFile(store);
  if (file) return composeIfcx(file);
  return parsedIfcxStack(store) ? new Map() : null;
}
