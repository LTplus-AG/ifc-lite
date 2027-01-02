/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lossless STEP provenance carrier for IFC5 (IFCX) export.
 *
 * When `Ifc5Exporter.export({ preserveStep: true })` runs on a STEP-backed
 * store, the native IFC5 tree (`bsi::ifc::class`, `bsi::ifc::prop::*`,
 * `bsi::ifc::material`, children, meshes) is emitted unchanged so standard
 * IFCX readers see a normal IFC5 model, while exact STEP provenance rides in
 * inline-schema-declared `ifclite::step::*` attributes (following the same
 * extension pattern as `IFCX_APPEARANCE_SCHEMAS` and buildingSMART's
 * `Hello_Wall` `originalStepInstance` convention).
 */

import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { composeIfcx, type IfcxNode, type IfcxSchema } from '@ifc-lite/ifcx';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { getIfcRootTypes } from './subset-roots.js';
import { hasGeorefEdits, type StepGeoreferencingOptions } from './step-coordinate-options.js';
import { StepExporter } from './step-exporter.js';
import { trySourceSave } from './step-source-save.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { decodeStepStringSlot, readPreservedStepSchema, scanStepForIfcx } from './ifc5-step-scan.js';

export const IFCX_STEP_HEADER = 'ifclite::step::header';
export const IFCX_STEP_INSTANCE = 'ifclite::step::instance';
export const IFCX_STEP_RECORDS = 'ifclite::step::records';

const STEP_CHUNK_SIZE = 4096;

export interface IfcxStepHeader {
  schemaVersion: string;
  encoding?: 'utf8' | 'latin1';
  statements: string[];
  ambiguousPaths?: Array<{ path: string; name?: string; description?: string }>;
}

export interface IfcxStepInstance {
  id: number;
  record: string;
  baselineName?: string;
  baselineDescription?: string;
}

/** Inline IFCX schemas so strict validators accept every `ifclite::step::*` key. */
const IFCX_STEP_SCHEMAS: Record<string, IfcxSchema> = {
  [IFCX_STEP_HEADER]: {
    value: {
      dataType: 'Object',
      objectRestrictions: {
        values: {
          schemaVersion: { dataType: 'String' },
          encoding: { optional: true, dataType: 'Enum', enumRestrictions: { options: ['utf8', 'latin1'] } },
          statements: { dataType: 'Array', arrayRestrictions: { value: { dataType: 'String' } } },
          ambiguousPaths: { optional: true, dataType: 'Array', arrayRestrictions: { value: {
            dataType: 'Object', objectRestrictions: { values: {
              path: { dataType: 'String' },
              name: { optional: true, dataType: 'String' },
              description: { optional: true, dataType: 'String' },
            } },
          } } },
        },
      },
    },
  },
  [IFCX_STEP_INSTANCE]: {
    value: {
      dataType: 'Object',
      objectRestrictions: {
        values: {
          id: { dataType: 'Integer' },
          record: { dataType: 'String' },
          baselineName: { optional: true, dataType: 'String' },
          baselineDescription: { optional: true, dataType: 'String' },
        },
      },
    },
  },
  [IFCX_STEP_RECORDS]: {
    value: {
      dataType: 'Array',
      arrayRestrictions: { value: { dataType: 'String' } },
    },
  },
};

/** Decode STEP bytes without losing non-UTF-8 Latin-1 octets (SAB-safe, strips UTF-8 BOM). */
function decodeStepBytes(bytes: Uint8Array): { text: string; encoding: 'utf8' | 'latin1' } {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const trimmed = hasBom ? bytes.subarray(3) : bytes;
  const view = typeof SharedArrayBuffer !== 'undefined' && trimmed.buffer instanceof SharedArrayBuffer
    ? new Uint8Array(trimmed)
    : trimmed;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(view), encoding: 'utf8' };
  } catch {
    // swallow-ok: STEP files may contain raw ISO-8859-1 bytes; preserve byte-for-byte via Latin-1
    const parts: string[] = [];
    for (let i = 0; i < view.length; i += 32_768) {
      parts.push(String.fromCharCode(...view.subarray(i, i + 32_768)));
    }
    return { text: parts.join(''), encoding: 'latin1' };
  }
}

/** Compute UTF-8 byte length without allocating a full encoded Uint8Array. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function uniquePath(occupied: Set<string>, proposed: string): string {
  let path = proposed;
  for (let suffix = 1; occupied.has(path); suffix++) path = `${proposed}-${suffix}`;
  occupied.add(path);
  return path;
}

/**
 * Attach lossless STEP provenance to an IFCX node list and return the inline
 * schemas required for strict schema validation.
 */
export function attachStepRoundtrip(
  dataStore: IfcDataStore,
  mutationView: MutablePropertyView | null,
  sourceSchema: IfcSchemaVersion,
  applyMutations: boolean,
  visibleOnly: boolean | undefined,
  nodes: IfcxNode[],
  emittedNodeByExpressId: ReadonlyMap<number, IfcxNode>,
  georefMutations?: StepGeoreferencingOptions['georefMutations'],
): Record<string, IfcxSchema> {
  if (visibleOnly) {
    throw new Error('preserveStep cannot be combined with visibleOnly filtering.');
  }
  const source = asSourceBytes(dataStore.source);
  if (source.byteLength === 0) {
    throw new Error('preserveStep requires a STEP-backed IfcDataStore with source bytes.');
  }

  const hasPendingEdits = applyMutations
    && ((mutationView !== null && mutationView.hasPendingChanges?.() !== false) || hasGeorefEdits(georefMutations));
  let decoded = source.withMaterialized(decodeStepBytes);
  const original = scanStepForIfcx(decoded.text);
  let scanned = original;
  if (hasPendingEdits) {
    const options = { schema: sourceSchema, preserveSource: true, georefMutations, onWarnings: () => {} };
    const baked = decoded.encoding === 'latin1'
      ? trySourceSave(dataStore, mutationView, options)
      : new StepExporter(dataStore, mutationView ?? undefined).export(options);
    if (!baked) throw new Error('Cannot preserve STEP edits: the regular writer would re-encode the Latin-1 source.');
    const refused = baked.stats.georeferencingWarnings;
    if (refused?.length) throw new Error(`Cannot preserve STEP edits: ${refused.join(' ')}`);
    decoded = decodeStepBytes(baked.content);
    scanned = scanStepForIfcx(decoded.text);
  }
  const { encoding } = decoded;
  readPreservedStepSchema(sourceSchema, original.headerStatements);

  // Track occupied and duplicate paths so we never collide or overwrite a shared path.
  const pathCounts = new Map<string, number>();
  const occupied = new Set<string>();
  for (const node of nodes) {
    pathCounts.set(node.path, (pathCounts.get(node.path) ?? 0) + 1);
    occupied.add(node.path);
  }

  const rootedTypes = getIfcRootTypes();
  const remaining: string[] = [];
  const ambiguousPaths = new Set<string>();
  for (const { id, body } of scanned.records) {
    const targetNode = emittedNodeByExpressId.get(id);
    if (targetNode && pathCounts.get(targetNode.path) === 1) {
      const attrs = (targetNode.attributes ??= {});
      const instance: IfcxStepInstance = { id, record: body };
      // Capture exported Name/Description only on IfcRoot subtypes when they
      // differ from the STEP literal (e.g. spatial-tree fallback names), so
      // unedited round-trips never invent phantom edits on reverse conversion.
      const parsed = readStepSlots(`#${id}=${body}`);
      if (parsed && rootedTypes.has(parsed.type) && parsed.slots.length >= 4) {
        const exportedName = attrs['bsi::ifc::prop::Name'];
        const stepName = decodeStepStringSlot(parsed.slots[2]);
        if (typeof exportedName === 'string' && exportedName !== stepName) {
          instance.baselineName = exportedName;
        }
        const exportedDesc = attrs['bsi::ifc::prop::Description'];
        const stepDesc = decodeStepStringSlot(parsed.slots[3]);
        if (typeof exportedDesc === 'string' && exportedDesc !== stepDesc) {
          instance.baselineDescription = exportedDesc;
        }
      }
      attrs[IFCX_STEP_INSTANCE] = instance;
    } else {
      if (targetNode) ambiguousPaths.add(targetNode.path);
      remaining.push(`#${id}=${body}`);
    }
  }

  const bakedStamp = hasPendingEdits ? scanned.headerStatements
    .map((stmt) => readStepSlots(`#1=${stmt}`))
    .find((stmt) => stmt?.type === 'FILE_NAME')?.slots[1] : undefined;
  const headerValue: IfcxStepHeader = {
    schemaVersion: sourceSchema,
    ...(encoding === 'latin1' ? { encoding } : {}),
    statements: bakedStamp === undefined ? original.headerStatements : original.headerStatements.map((stmt) => {
      const line = `#1=${stmt}`;
      return readStepSlots(line)?.type === 'FILE_NAME' ? replaceStepArgument(line, 1, bakedStamp)?.slice(3) ?? stmt : stmt;
    }),
  };
  if (ambiguousPaths.size) {
    const composed = composeIfcx({ header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '', author: '', timestamp: '' }, imports: [], schemas: {}, data: nodes });
    headerValue.ambiguousPaths = [...ambiguousPaths].map((path) => {
      const attrs = composed.get(path)?.attributes;
      const name = attrs?.get('bsi::ifc::prop::Name');
      const description = attrs?.get('bsi::ifc::prop::Description');
      return { path, name: typeof name === 'string' ? name : undefined,
        description: typeof description === 'string' ? description : undefined };
    });
  }
  nodes.push({
    path: uniquePath(occupied, 'ifclite-step-header'),
    attributes: { [IFCX_STEP_HEADER]: headerValue },
  });

  for (let i = 0, chunkIdx = 0; i < remaining.length; i += STEP_CHUNK_SIZE, chunkIdx++) {
    nodes.push({
      path: uniquePath(occupied, `ifclite-step-records-${chunkIdx}`),
      attributes: { [IFCX_STEP_RECORDS]: remaining.slice(i, i + STEP_CHUNK_SIZE) },
    });
  }

  return IFCX_STEP_SCHEMAS;
}
