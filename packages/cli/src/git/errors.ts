/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared limits, named errors, and bounded STEP input loading for the
 * `ifc-lite git-diff`, `git-merge`, and `git-setup` commands.
 */

import { readFile, stat } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import type { IfcDataStore } from '@ifc-lite/parser';
import { parseStep, type ParsedStep } from '@ifc-lite/export';
import { parseIfcBytes } from '../loader.js';

/** Default maximum file size (compressed or unwrapped) for Git driver runs (256 MiB). */
export const DEFAULT_MAX_GIT_IFC_BYTES = 256 * 1024 * 1024;

/** Default maximum STEP entity record count accepted by Git driver runs. */
export const DEFAULT_MAX_GIT_ENTITIES = 2_000_000;

/** Maximum STEP graph nodes visited per canonical subgraph walk (cycle/DAG budget). */
export const MAX_STEP_GRAPH_NODES = 100_000;

export type GitIfcErrorCode =
  | 'usage'
  | 'unreadable'
  | 'invalid-step'
  | 'encoding-mismatch'
  | 'schema-mismatch'
  | 'unit-mismatch'
  | 'size-limit'
  | 'entity-limit'
  | 'graph-budget';

/** Base error for Git IFC driver refusals with structured code and exit status. */
export class GitIfcError extends Error {
  constructor(
    readonly code: GitIfcErrorCode,
    message: string,
    readonly exitCode = 2,
  ) {
    super(message);
    this.name = 'GitIfcError';
  }
}

/** Input, format, schema, unit, or usage refusal. Never silent loss. */
export class GitIfcInputError extends GitIfcError {
  constructor(
    code: Extract<GitIfcErrorCode, 'usage' | 'unreadable' | 'invalid-step' | 'encoding-mismatch' | 'schema-mismatch' | 'unit-mismatch'>,
    message: string,
    exitCode = 2,
  ) {
    super(code, message, exitCode);
    this.name = 'GitIfcInputError';
  }
}

/** File-size, entity-count, or reference-walk budget refusal. */
export class GitIfcLimitError extends GitIfcError {
  constructor(
    code: Extract<GitIfcErrorCode, 'size-limit' | 'entity-limit' | 'graph-budget'>,
    message: string,
    exitCode = 2,
  ) {
    super(code, message, exitCode);
    this.name = 'GitIfcLimitError';
  }
}

/** Parse `--max-bytes` or `IFC_LITE_GIT_MAX_BYTES`, rejecting non-positive or non-integer values. */
export function resolveMaxBytes(flagValue?: string): number {
  const raw = flagValue ?? process.env.IFC_LITE_GIT_MAX_BYTES;
  if (raw === undefined) return DEFAULT_MAX_GIT_IFC_BYTES;
  const trimmed = raw.trim();
  if (trimmed === '' || !/^\d+$/.test(trimmed)) {
    throw new GitIfcInputError('usage', `Invalid max-bytes limit: "${raw}" (must be a positive integer).`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new GitIfcInputError('usage', `Invalid max-bytes limit: "${raw}" (must be a positive integer).`);
  }
  return value;
}

/** Parse `--max-entities` or `IFC_LITE_GIT_MAX_ENTITIES`. */
export function resolveMaxEntities(flagValue?: string): number {
  const raw = flagValue ?? process.env.IFC_LITE_GIT_MAX_ENTITIES;
  if (raw === undefined) return DEFAULT_MAX_GIT_ENTITIES;
  const trimmed = raw.trim();
  if (trimmed === '' || !/^\d+$/.test(trimmed)) {
    throw new GitIfcInputError('usage', `Invalid max-entities limit: "${raw}" (must be a positive integer).`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new GitIfcInputError('usage', `Invalid max-entities limit: "${raw}" (must be a positive integer).`);
  }
  return value;
}

const ZERO_HEX_RE = /^0{40}(?:0{24})?$/;

/**
 * True when Git signals an absent side (added or deleted file).
 * Note: for unstaged working-tree files in `git diff`, Git passes an all-zero
 * blob hash alongside the real path and a real mode (e.g. `100644`); only a
 * null path (`/dev/null`, `nul`), missing mode (`.`), or all-zero hash without
 * a file mode signals an absent side.
 */
export function isGitNullPath(filePath: string, hex?: string, mode?: string): boolean {
  if (filePath === '/dev/null' || filePath.toLowerCase() === 'nul') return true;
  if (mode === '.') return true;
  if (mode === undefined && hex !== undefined && ZERO_HEX_RE.test(hex)) return true;
  return false;
}

/** Escape terminal control sequences and newlines in model-controlled strings. */
export function sanitizeTerminalText(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (ch) => {
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    if (ch === '\x1b') return '\\x1b';
    return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

const APPLE_DOUBLE_RE = /(^|\/)\._[^/]*$/;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Extract ONLY the single `.ifc` model entry from a `.ifczip` archive using
 * Node's bounded `inflateRawSync(..., { maxOutputLength })` so sibling raster
 * textures are never inflated or retained in memory (`r5057176366`).
 */
function extractBoundedIfcFromZip(raw: Buffer, maxBytes: number): Uint8Array {
  const minEocd = 22;
  if (raw.byteLength < minEocd) throw new Error('truncated ZIP archive');
  const searchStart = Math.max(0, raw.byteLength - 65557);
  let eocdPos = -1;
  let fallbackEocdPos = -1;
  for (let i = raw.byteLength - minEocd; i >= searchStart; i--) {
    if (raw.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLen = raw.readUInt16LE(i + 20);
    if (i + minEocd + commentLen === raw.byteLength) {
      eocdPos = i;
      break;
    }
    if (fallbackEocdPos < 0 && i + minEocd + commentLen <= raw.byteLength) {
      const cnt = raw.readUInt16LE(i + 10);
      const sz = raw.readUInt32LE(i + 12);
      const off = raw.readUInt32LE(i + 16);
      if (off + sz <= i && (cnt === 0 || (off + 4 <= i && raw.readUInt32LE(off) === 0x02014b50))) {
        fallbackEocdPos = i;
      }
    }
  }
  if (eocdPos < 0) eocdPos = fallbackEocdPos;
  if (eocdPos < 0) throw new Error('missing ZIP end-of-central-directory record');

  const entryCount = raw.readUInt16LE(eocdPos + 10);
  const cdSize = raw.readUInt32LE(eocdPos + 12);
  const cdOffset = raw.readUInt32LE(eocdPos + 16);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archive exceeds supported size limit');
  }
  if (cdOffset + cdSize > eocdPos) throw new Error('corrupt ZIP central directory bounds');

  interface ModelEntry {
    readonly name: string;
    readonly method: number;
    readonly crc: number;
    readonly compressedSize: number;
    readonly uncompressedSize: number;
    readonly localHeaderOffset: number;
    readonly flags: number;
  }
  const models: ModelEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize || raw.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('corrupt ZIP central directory header');
    }
    const flags = raw.readUInt16LE(pos + 8);
    const method = raw.readUInt16LE(pos + 10);
    const crc = raw.readUInt32LE(pos + 16);
    const compressedSize = raw.readUInt32LE(pos + 20);
    const uncompressedSize = raw.readUInt32LE(pos + 24);
    const nameLen = raw.readUInt16LE(pos + 28);
    const extraLen = raw.readUInt16LE(pos + 30);
    const commentLen = raw.readUInt16LE(pos + 32);
    const localHeaderOffset = raw.readUInt32LE(pos + 42);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) throw new Error('truncated ZIP entry metadata');
    const name = raw.subarray(pos + 46, nameEnd).toString((flags & 0x800) !== 0 ? 'utf8' : 'latin1');
    pos = nameEnd + extraLen + commentLen;
    if (name.endsWith('/') || APPLE_DOUBLE_RE.test(name)) continue;
    if (/\.ifc$/i.test(name)) {
      models.push({ name, method, crc, compressedSize, uncompressedSize, localHeaderOffset, flags });
    } else if (/\.ifcxml$/i.test(name)) {
      throw new Error(`archive contains unsupported non-STEP model "${name}"`);
    }
  }
  if (models.length === 0) throw new Error('archive contains no .ifc STEP model entry');
  if (models.length > 1) throw new Error(`archive contains multiple .ifc entries (${models.length})`);

  const target = models[0];
  if ((target.flags & 0x1) !== 0) throw new Error(`encrypted ZIP entry "${target.name}" is not supported`);
  if (target.uncompressedSize === 0xffffffff || target.compressedSize === 0xffffffff || target.localHeaderOffset === 0xffffffff) {
    throw new Error(`ZIP64 entry "${target.name}" exceeds maximum uncompressed size limit`);
  }
  if (target.uncompressedSize > maxBytes) {
    throw new Error(`entry "${target.name}" declares ${target.uncompressedSize} uncompressed bytes, exceeding limit ${maxBytes}`);
  }
  const lh = target.localHeaderOffset;
  if (lh + 30 > raw.byteLength || raw.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error(`corrupt local file header for "${target.name}"`);
  }
  const dataStart = lh + 30 + raw.readUInt16LE(lh + 26) + raw.readUInt16LE(lh + 28);
  const dataEnd = dataStart + target.compressedSize;
  if (dataEnd > raw.byteLength) throw new Error(`truncated compressed data for "${target.name}"`);
  const payload = raw.subarray(dataStart, dataEnd);
  let out: Uint8Array;
  if (target.method === 0) {
    if (payload.byteLength > maxBytes) throw new Error(`entry "${target.name}" exceeds maximum size limit`);
    out = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  } else if (target.method === 8) {
    const inflated = inflateRawSync(payload, { maxOutputLength: maxBytes });
    out = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
  } else {
    throw new Error(`unsupported ZIP compression method ${target.method} for "${target.name}"`);
  }
  if (out.byteLength !== target.uncompressedSize) {
    throw new Error(`entry "${target.name}" size mismatch (declared ${target.uncompressedSize}, actual ${out.byteLength})`);
  }
  if (computeCrc32(out) !== target.crc) {
    throw new Error(`entry "${target.name}" CRC-32 checksum mismatch`);
  }
  return out;
}

/** Read a local IFC file with upfront size checks on both compressed and unwrapped bytes. */
export async function readBoundedIfcBytes(
  filePath: string,
  label: string,
  maxBytes = DEFAULT_MAX_GIT_IFC_BYTES,
): Promise<Uint8Array> {
  let info: { size: number };
  try {
    info = await stat(filePath);
  } catch (error) {
    throw new GitIfcInputError('unreadable', `Cannot read ${label} (${filePath}): ${(error as Error).message}`);
  }
  if (info.size > maxBytes) {
    throw new GitIfcLimitError(
      'size-limit',
      `${label} (${filePath}) is ${info.size} bytes, exceeding the ${maxBytes}-byte limit (set --max-bytes or IFC_LITE_GIT_MAX_BYTES to raise it).`,
    );
  }

  let raw: Buffer;
  try {
    raw = await readFile(filePath);
  } catch (error) {
    throw new GitIfcInputError('unreadable', `Cannot read ${label} (${filePath}): ${(error as Error).message}`);
  }
  if (raw.byteLength > maxBytes) {
    throw new GitIfcLimitError(
      'size-limit',
      `${label} (${filePath}) is ${raw.byteLength} bytes, exceeding the ${maxBytes}-byte limit.`,
    );
  }

  let unwrapped: Uint8Array;
  const isZip = raw.byteLength >= 4 && raw[0] === 0x50 && raw[1] === 0x4b && raw[2] === 0x03 && raw[3] === 0x04;
  if (isZip) {
    try {
      unwrapped = extractBoundedIfcFromZip(raw, maxBytes);
    } catch (error) {
      const msg = (error as Error).message;
      if (/exceed|limit|too large|uncompressed|maximum|maxOutputLength|cannot create a buffer larger/i.test(msg)) {
        throw new GitIfcLimitError('size-limit', `${label} (${filePath}) exceeds the ${maxBytes}-byte limit: ${msg}`);
      }
      throw new GitIfcInputError('invalid-step', `Cannot unpack ${label} (${filePath}): ${msg}`);
    }
  } else {
    unwrapped = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (unwrapped.byteLength > maxBytes) {
    throw new GitIfcLimitError(
      'size-limit',
      `${label} (${filePath}) expands to ${unwrapped.byteLength} bytes, exceeding the ${maxBytes}-byte limit.`,
    );
  }
  return unwrapped;
}

export type StepTextEncoding = 'ascii' | 'utf-8' | 'latin1';

export interface LoadedGitStepModel {
  readonly label: string;
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly encoding: StepTextEncoding;
  readonly store: IfcDataStore;
  readonly parsed: ParsedStep;
}

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Decode STEP bytes without corrupting raw Latin-1 octets into U+FFFD. */
export function decodeStepBytes(bytes: Uint8Array): { text: string; encoding: StepTextEncoding } {
  let hasHighByte = false;
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] >= 0x80) {
      hasHighByte = true;
      break;
    }
  }
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!hasHighByte) return { text: buf.toString('latin1'), encoding: 'ascii' };
  try {
    return { text: UTF8_FATAL_DECODER.decode(bytes), encoding: 'utf-8' };
  } catch {
    // swallow-ok: STEP files may contain raw ISO-8859-1 octets; preserve byte-for-byte via latin1
    return { text: buf.toString('latin1'), encoding: 'latin1' };
  }
}

/** Validate, parse, and bound-check one IFC STEP file into both `IfcDataStore` and `ParsedStep`. */
export async function loadGitStepModel(
  filePath: string,
  label: string,
  options: { maxBytes?: number; maxEntities?: number } = {},
): Promise<LoadedGitStepModel> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_GIT_IFC_BYTES;
  const maxEntities = options.maxEntities ?? DEFAULT_MAX_GIT_ENTITIES;
  const bytes = await readBoundedIfcBytes(filePath, label, maxBytes);
  return parseGitStepBytes(bytes, label, maxEntities);
}

/** Parse already-loaded unwrapped STEP bytes into both `IfcDataStore` and `ParsedStep`. */
export async function parseGitStepBytes(
  bytes: Uint8Array,
  label: string,
  maxEntities = DEFAULT_MAX_GIT_ENTITIES,
): Promise<LoadedGitStepModel> {
  const { text, encoding } = decodeStepBytes(bytes);
  // Re-encode Latin-1 as UTF-8 for `parseIfcBytes` so raw ISO-8859-1 octets
  // (e.g. `ü` vs `ö`) decode accurately instead of collapsing to U+FFFD.
  const parserBytes = encoding === 'latin1' ? new TextEncoder().encode(text) : bytes;
  let store: IfcDataStore;
  try {
    store = await parseIfcBytes(parserBytes, label);
  } catch (error) {
    throw new GitIfcInputError('invalid-step', `${label}: ${(error as Error).message}`);
  }
  if (store.entityCount > maxEntities) {
    throw new GitIfcLimitError(
      'entity-limit',
      `${label} contains ${store.entityCount} entities, exceeding the ${maxEntities}-entity limit.`,
    );
  }

  let parsed: ParsedStep;
  try {
    parsed = parseStep(text);
  } catch (error) {
    throw new GitIfcInputError('invalid-step', `${label}: ${(error as Error).message}`);
  }
  if (parsed.instances.size > maxEntities) {
    throw new GitIfcLimitError(
      'entity-limit',
      `${label} contains ${parsed.instances.size} STEP records, exceeding the ${maxEntities}-entity limit.`,
    );
  }

  return { label, bytes, text, encoding, store, parsed };
}
