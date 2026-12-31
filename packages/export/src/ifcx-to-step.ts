/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFCX (IFC5 JSON) → STEP (ISO-10303-21) converter.
 *
 * Reconstructs lossless STEP models from IFCX documents carrying
 * `ifclite::step::*` provenance (reconciling native IFCX attribute edits and
 * deletions back onto the preserved STEP records).
 */

import { escapeStepString, validateStepTargetSchema, type StepTargetIdentifier } from '@ifc-lite/data';
import { composeIfcx, IFCLITE_ATTR, parseIfcxJson, readIfcxStack, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { getIfcRootTypes } from './subset-roots.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';
import {
  IFCX_STEP_HEADER,
  IFCX_STEP_INSTANCE,
  IFCX_STEP_RECORDS,
  type IfcxStepHeader,
  type IfcxStepInstance,
} from './ifc5-step-roundtrip.js';
import {
  decodeStepStringSlot,
  encodeChunks,
  parseStepChunkLine,
  readPreservedStepSchema,
  validateStepEntityBody,
  validateStepHeaderStatement,
} from './ifc5-step-scan.js';
import { checkAmbiguousPathEdits, validAmbiguousPaths } from './ifc5-step-ambiguous.js';
import { pruneDeletedStepRecords } from './ifc5-step-prune.js';
import { exportNativeIfcxToStep } from './ifcx-step-native.js';
import type { IfcSchemaVersion } from './schema-converter.js';

export type StepTargetSchema = 'IFC2X3' | 'IFC4' | 'IFC4X3';

export interface IfcxToStepOptions {
  /** Desired target STEP schema; defaults to the preserved STEP schema when STEP-backed. */
  schema?: StepTargetIdentifier<StepTargetSchema>;
  /** IFC4 revision for native documents only. Cannot be combined with schema. STEP-backed input retains its authored header. */
  nativeSchema?: StepTargetIdentifier<'IFC4'>;
  /** Override FILE_NAME timestamp when IFCX edits are reconciled onto STEP records. */
  timeStamp?: string;
  /** Reconcile native IFCX Name/Description edits and deletions onto STEP records (default: true). */
  applyIfcxEdits?: boolean;
}

export interface IfcxToStepResult {
  content: Uint8Array;
  sourceSchema: IfcSchemaVersion;
  targetSchema: StepTargetSchema;
  encoding: 'utf8' | 'latin1';
  stats: {
    entityCount: number;
    reconciledEditCount: number;
    deletedEntityCount: number;
    fileSize: number;
    warnings: string[];
  };
}

function decodeStrictUtf8(bytes: Uint8Array): string {
  const view = typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer
    ? new Uint8Array(bytes)
    : bytes;
  return new TextDecoder('utf-8', { fatal: true }).decode(view);
}

function parseIfcxInput(input: Uint8Array | string | IfcxFile): IfcxFile {
  let file: IfcxFile;
  if (typeof input === 'string' || input instanceof Uint8Array) {
    [file] = readIfcxStack([{ content: input, label: 'IFCX input' }], ({ content }) => {
      if (typeof content !== 'string') return parseIfcxJson(decodeStrictUtf8(content)) as IfcxFile;
      return parseIfcxJson(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content) as IfcxFile;
    });
  } else {
    file = input;
  }
  const version = file?.header?.ifcxVersion;
  if (!file || typeof file !== 'object' || typeof version !== 'string' || !version.toLowerCase().includes('ifcx')) {
    throw new Error('Invalid IFCX input: missing or invalid header.ifcxVersion.');
  }
  if (!Array.isArray(file.data)) {
    throw new Error('Invalid IFCX input: missing data array.');
  }
  for (let i = 0; i < file.data.length; i++) {
    const node = file.data[i];
    if (!node || typeof node !== 'object' || typeof node.path !== 'string') {
      throw new Error(`Invalid IFCX input: data[${i}] must be an object with a string path.`);
    }
    if (node.attributes !== undefined && node.attributes !== null
      && (typeof node.attributes !== 'object' || Array.isArray(node.attributes))) {
      throw new Error(`Invalid IFCX input: data[${i}].attributes must be an object.`);
    }
  }
  return file;
}

function isStepHeader(value: unknown): value is IfcxStepHeader {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.schemaVersion === 'string'
    && Array.isArray(obj.statements)
    && obj.statements.every((s) => typeof s === 'string')
    && (obj.encoding === undefined || obj.encoding === 'utf8' || obj.encoding === 'latin1')
    && validAmbiguousPaths(obj.ambiguousPaths);
}

function isStepInstance(value: unknown): value is IfcxStepInstance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.id === 'number'
    && Number.isSafeInteger(obj.id)
    && obj.id > 0
    && typeof obj.record === 'string'
    && obj.record.length > 0
    && (obj.baselineName === undefined || typeof obj.baselineName === 'string')
    && (obj.baselineDescription === undefined || typeof obj.baselineDescription === 'string');
}

function patchHeaderTimestamp(statements: string[], timeStamp?: string): string[] {
  const stamp = timeStamp ?? new Date().toISOString().replace(/\.\d{3}Z$/, '');
  const replacement = `'${escapeStepString(stamp)}'`;
  return statements.map((stmt) => {
    const parsed = readStepSlots(`#1=${stmt}`);
    if (parsed?.type !== 'FILE_NAME' || parsed.slots.length !== 7) return stmt;
    const patched = replaceStepArgument(`#1=${stmt}`, 1, replacement);
    return patched ? patched.slice(3) : stmt;
  });
}

function isPureRecordChunkNode(node: IfcxNode): boolean {
  if (node.children || node.inherits) return false;
  const attrs = node.attributes;
  if (!attrs) return false;
  const keys = Object.keys(attrs);
  return keys.length === 1 && keys[0] === IFCX_STEP_RECORDS;
}

/**
 * Reconstruct a STEP (ISO-10303-21) model from an IFCX file.
 */
export function exportIfcxToStep(
  input: Uint8Array | string | IfcxFile,
  options: IfcxToStepOptions = {},
): IfcxToStepResult {
  const requestedTarget = validateStepTargetSchema(options.schema);
  if (requestedTarget?.family === 'IFC5') {
    throw new Error('unsupported target schema "IFC5": exportIfcxToStep targets STEP schemas IFC2X3, IFC4, or IFC4X3 (or IFC4X3_ADD2)');
  }
  const nativeFallback = validateStepTargetSchema(options.nativeSchema);
  if (nativeFallback && nativeFallback.family !== 'IFC4') {
    throw new Error('unsupported target schema for nativeSchema: expected IFC4 or an IFC4 revision');
  }
  if (requestedTarget && nativeFallback) {
    throw new Error('Cannot specify both schema and nativeSchema. Choose one target option.');
  }
  const file = parseIfcxInput(input);

  // Resolve latest STEP header, instance records, record chunks, deletions, and null masks per path.
  const headerByPath = new Map<string, IfcxStepHeader>();
  const instanceByPath = new Map<string, IfcxStepInstance>();
  const chunkRecordsByPath = new Map<string, string[]>();
  const explicitNullAttrs = new Map<string, Set<string>>();
  const deletedFlagByPath = new Map<string, boolean>();

  const laterAttributeEdits = new Set<string>();
  for (const node of file.data) {
    const attrs = node.attributes;
    if (!attrs) continue;

    if (IFCLITE_ATTR.DELETED in attrs) {
      const del = attrs[IFCLITE_ATTR.DELETED];
      if (typeof del === 'boolean') deletedFlagByPath.set(node.path, del);
      else if (del === null) deletedFlagByPath.delete(node.path);
    }
    if (IFCX_STEP_HEADER in attrs) {
      const raw = attrs[IFCX_STEP_HEADER];
      if (raw === null) {
        headerByPath.delete(node.path);
      } else {
        if (!isStepHeader(raw)) throw new Error(`Invalid ${IFCX_STEP_HEADER} attribute on node "${node.path}".`);
        for (const stmt of raw.statements) validateStepHeaderStatement(stmt);
        headerByPath.delete(node.path);
        headerByPath.set(node.path, raw);
      }
    }
    if (IFCX_STEP_INSTANCE in attrs) {
      const raw = attrs[IFCX_STEP_INSTANCE];
      if (raw === null) {
        instanceByPath.delete(node.path);
      } else {
        if (!isStepInstance(raw)) throw new Error(`Invalid ${IFCX_STEP_INSTANCE} attribute on node "${node.path}".`);
        validateStepEntityBody(raw.record);
        instanceByPath.set(node.path, raw);
      }
    }
    if (IFCX_STEP_RECORDS in attrs) {
      const raw = attrs[IFCX_STEP_RECORDS];
      if (raw === null) {
        chunkRecordsByPath.delete(node.path);
      } else if (Array.isArray(raw) && raw.every((entry) => typeof entry === 'string')) {
        chunkRecordsByPath.set(node.path, raw);
      } else {
        throw new Error(`Invalid ${IFCX_STEP_RECORDS} attribute on node "${node.path}".`);
      }
    }

    for (const key of ['bsi::ifc::prop::Name', 'bsi::ifc::prop::Description']) {
      if (!(key in attrs)) continue;
      // Native projection nodes carry a class. A property-only layer is
      // an override even when its author placed it before the STEP header.
      if (headerByPath.size || !('bsi::ifc::class' in attrs)) laterAttributeEdits.add(node.path);
      let nulls = explicitNullAttrs.get(node.path);
      if (attrs[key] === null) {
        if (!nulls) explicitNullAttrs.set(node.path, nulls = new Set());
        nulls.add(key);
      } else {
        nulls?.delete(key);
      }
    }
  }

  const applyEdits = options.applyIfcxEdits !== false;
  let header: IfcxStepHeader | null = null;
  for (const [path, candidate] of headerByPath) {
    if (applyEdits && deletedFlagByPath.get(path) === true) continue;
    header = candidate;
  }
  if (!header) {
    if (headerByPath.size || instanceByPath.size || chunkRecordsByPath.size) {
      throw new Error(`IFCX document carries STEP provenance records without an active ${IFCX_STEP_HEADER}.`);
    }
    const nativeTarget = requestedTarget ?? nativeFallback;
    if (nativeTarget && nativeTarget.family !== 'IFC4') {
      throw new Error(
        `Native IFCX converts to IFC4 directly; omit schema to emit IFC4 first before converting to ${nativeTarget.normalized}.`,
      );
    }
    return exportNativeIfcxToStep(file, { timeStamp: options.timeStamp, schemaToken: nativeTarget?.token });
  }

  const preservedSchema = readPreservedStepSchema(header.schemaVersion, header.statements);
  if (requestedTarget && requestedTarget.family !== preservedSchema) {
    throw new Error(
      `IFCX carries ${preservedSchema} STEP provenance; reconstruct ${preservedSchema} first before converting to ${requestedTarget.normalized}.`,
    );
  }

  const composed = applyEdits && (instanceByPath.size > 0 || header.ambiguousPaths?.length)
    ? composeIfcx({
      ...file,
      // Pure STEP record chunks never participate in IFCX inheritance/hierarchy.
      data: file.data.filter((node) => !isPureRecordChunkNode(node)),
    })
    : null;

  if (composed) checkAmbiguousPathEdits(header, composed);
  const rootedTypes = composed ? getIfcRootTypes() : null;
  let reconciledEditCount = 0;
  const deletedIds = new Set<number>();
  const seenIds = new Set<number>();

  interface IndexedRecord {
    id: number;
    order: number;
    line: string;
  }
  const records: IndexedRecord[] = [];
  let order = 0;

  for (const [path, instance] of instanceByPath) {
    if (seenIds.has(instance.id)) {
      throw new Error(`Duplicate STEP entity id #${instance.id} across ${IFCX_STEP_INSTANCE} nodes.`);
    }
    seenIds.add(instance.id);
    let line = `#${instance.id}=${instance.record}`;
    if (composed) {
      const compNode = composed.get(path);
      if (!compNode || compNode.attributes.get(IFCLITE_ATTR.DELETED) === true) {
        deletedIds.add(instance.id);
        continue;
      }
      const parsed = readStepSlots(line);
      if (parsed && rootedTypes?.has(parsed.type) && parsed.slots.length >= 4) {
        const nullMask = explicitNullAttrs.get(path);

        const compName = compNode.attributes.get('bsi::ifc::prop::Name');
        const stepName = decodeStepStringSlot(parsed.slots[2]);
        const baseName = instance.baselineName ?? stepName;
        if (typeof compName === 'string' && compName !== baseName) {
          const next = replaceStepArgument(line, 2, `'${escapeStepString(compName)}'`);
          if (next) {
            line = next;
            reconciledEditCount++;
          }
        } else if (compName === undefined && nullMask?.has('bsi::ifc::prop::Name') && withoutComments(parsed.slots[2]) !== '$') {
          const next = replaceStepArgument(line, 2, '$');
          if (next) {
            line = next;
            reconciledEditCount++;
          }
        }

        const compDesc = compNode.attributes.get('bsi::ifc::prop::Description');
        const stepDesc = decodeStepStringSlot(parsed.slots[3]);
        const baseDesc = instance.baselineDescription ?? stepDesc;
        if (typeof compDesc === 'string' && compDesc !== baseDesc) {
          const next = replaceStepArgument(line, 3, `'${escapeStepString(compDesc)}'`);
          if (next) {
            line = next;
            reconciledEditCount++;
          }
        } else if (compDesc === undefined && nullMask?.has('bsi::ifc::prop::Description') && withoutComments(parsed.slots[3]) !== '$') {
          const next = replaceStepArgument(line, 3, '$');
          if (next) {
            line = next;
            reconciledEditCount++;
          }
        }
      }
    }
    records.push({ id: instance.id, order: order++, line });
  }

  const markedPaths = new Set(header.ambiguousPaths?.map(({ path }) => path));
  const tombstonedPaths = new Set(applyEdits
    ? [...deletedFlagByPath].filter(([, deleted]) => deleted).map(([path]) => path)
    : []);
  for (const [path, lines] of chunkRecordsByPath) {
    if (applyEdits && deletedFlagByPath.get(path) === true) {
      throw new Error(`Cannot tombstone STEP provenance carrier "${path}".`);
    }
    for (const rawLine of lines) {
      const { id, line } = parseStepChunkLine(rawLine);
      if (seenIds.has(id)) {
        throw new Error(`Duplicate STEP entity id #${id} across preserved STEP records.`);
      }
      seenIds.add(id);
      if (applyEdits && (tombstonedPaths.size > 0 || laterAttributeEdits.size > 0)) {
        const parsed = readStepSlots(line);
        const globalId = parsed && getIfcRootTypes().has(parsed.type) && decodeStepStringSlot(parsed.slots[0]);
        if (globalId && tombstonedPaths.has(globalId)) {
          throw new Error(`Cannot reconcile IFCX tombstone "${globalId}" for chunked STEP entity #${id}.`);
        }
        if (globalId && !markedPaths.has(globalId) && laterAttributeEdits.has(globalId)) {
          throw new Error(`Cannot reconcile IFCX attribute edits for chunked STEP entity #${id} at "${globalId}".`);
        }
      }
      records.push({ id, order: order++, line });
    }
  }

  const warnings: string[] = [];
  const finalRecords = pruneDeletedStepRecords(records, deletedIds, preservedSchema, warnings);
  finalRecords.sort((a, b) => (a.id - b.id) || (a.order - b.order));

  const headerStatements = (reconciledEditCount > 0 || deletedIds.size > 0)
    ? patchHeaderTimestamp(header.statements, options.timeStamp)
    : header.statements;

  const textChunks: string[] = [
    'ISO-10303-21;\nHEADER;\n',
    headerStatements.join('\n'),
    headerStatements.length > 0 ? '\nENDSEC;\nDATA;\n' : 'ENDSEC;\nDATA;\n',
  ];
  const RECORD_JOIN_BATCH = 4096;
  for (let i = 0; i < finalRecords.length; i += RECORD_JOIN_BATCH) {
    const slice = finalRecords.slice(i, i + RECORD_JOIN_BATCH);
    textChunks.push(slice.map((r) => r.line).join('\n') + '\n');
  }
  textChunks.push('ENDSEC;\nEND-ISO-10303-21;\n');

  const content = encodeChunks(textChunks, header.encoding ?? 'utf8');

  return {
    content,
    sourceSchema: 'IFC5',
    targetSchema: preservedSchema,
    encoding: header.encoding ?? 'utf8',
    stats: {
      entityCount: finalRecords.length,
      reconciledEditCount,
      deletedEntityCount: deletedIds.size,
      fileSize: content.byteLength,
      warnings,
    },
  };
}
