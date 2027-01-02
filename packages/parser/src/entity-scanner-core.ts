/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { WASM_SOURCE_BYTE_LIMIT } from './wasm-source-limit.js';

import { safeUtf8Decode, yieldForPaint } from '@ifc-lite/data';
import { buildEntityRefsFromIndex, buildEntityColumnsFromIndex, type ScannedEntityColumns } from './entity-refs-from-index.js';
import { buildScanReport, detectDamagedHeader, isScanCount, reportScanDiagnostics, type EntityScanReport } from './scan-report.js';
import type { EntityScanWorkerResult } from './scan-worker-inline.js';
import { isSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import { StepTokenizer } from './tokenizer.js';
import type { EntityRef } from './types.js';
import { buildScanUnreadRecords, type OversizedIdRecord, type UnreadRecord } from './unread-records.js';

export type EntityScanPath = 'worker' | 'wasm' | 'tokenizer' | 'pre-scanned';

/**
 * Optional inline-worker scan function injected by main-thread entry points
 * (`scanIfcEntities`, `IfcParser`). Keeping the static import out of this core
 * module lets `parser.worker.ts` (which always passes `disableWorkerScan: true`)
 * leave `scan-worker-inline.ts` and `scan-worker-source.ts` out of its bundle.
 */
export type WorkerScanFn = (buffer: ArrayBuffer | SharedArrayBuffer) => Promise<EntityScanWorkerResult>;

export interface PreScannedEntityIndex {
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  /**
   * How many records the pre-pass that produced these columns refused because
   * their express id is outside the u32 storage contract (#3395).
   *
   * It has to travel with the columns: a refused record is absent from `ids`
   * by construction, so this side cannot recount it. Optional because a host
   * on an older wasm build sends the three columns and nothing else — treat
   * `undefined` as "this producer does not report", which is not the same
   * claim as `0`, and is why the wasm pre-pass now always sets it.
   */
  oversizedIdCount?: number;
  /**
   * Whether the pre-pass that produced these columns stopped early at a
   * malformed record -- a quoted string or block comment that never closed
   * (#3790). 0 or 1, never a count: a scan that stops has no reliable place to
   * resume, so every record from that byte on is missing from the columns too.
   *
   * It has to travel with them for the same reason `oversizedIdCount` does,
   * only more so: the refusal drops one record, this drops the whole tail, and
   * neither is recoverable from `ids` on this side.
   *
   * Optional because a host on an older build sends the three columns and
   * nothing else -- `undefined` means "this producer does not report", which
   * is not the claim `0` makes.
   */
  malformedRecordCount?: number;
  /** Optional pre-interned STEP type indices aligned with `ids`, skipping source lexing. */
  typeIndices?: Uint16Array;
  /** Optional interned UPPERCASE type table indexed by `typeIndices`. */
  typeStrings?: string[];
}

export interface WasmScanApi {
  scanEntitiesFastBytes?: (data: Uint8Array) => unknown;
  scanEntitiesFast?: (content: string) => unknown;
}

export interface EntityScanOptions {
  onProgress?: (progress: { phase: string; percent: number }) => void;
  onDiagnostic?: (message: string) => void;
  onScanReport?: (report: EntityScanReport) => void;
  wasmApi?: WasmScanApi;
  disableWorkerScan?: boolean;
  preScannedEntityIndex?: PreScannedEntityIndex;
  /** `ParseOptions.lazyIndexes`: borrow SharedArrayBuffer pre-pass columns instead of copying them. */
  lazyIndexes?: boolean;
}

export interface EntityScanResult {
  report: EntityScanReport;
  entityRefs: EntityRef[];
  processed: number;
  elapsedMs: number;
  scanPath: EntityScanPath;
  /**
   * How many records the scan refused because their express id is outside the
   * u32 storage contract (#3395).
   *
   * Counted on every path but one. `worker` and `tokenizer` count here;
   * `pre-scanned` carries the count from the geometry pre-pass through the
   * `set-entity-index` handoff (`PreScannedEntityIndex.oversizedIdCount`),
   * which is the path the viewer takes for every SAB-backed worker load of a
   * file at or above 2 MB (`useIfcLoader.ts`'s `geometryWillEmitEntityIndex`).
   *
   * `wasm` reads it off the array `scanEntitiesFast`/`scanEntitiesFastBytes`
   * return (an own `oversizedIdCount` property, #7393). A wasm build from
   * before that property existed, or a caller-supplied `wasmApi` that returns
   * a plain array, reads as `0` -- not proof of none on that path.
   */
  oversizedIdCount: number;
  /**
   * 0 or 1, never a count of how many: whether the scan stopped early
   * because a quoted string or a block comment opened and never closed
   * before end of buffer, or a `#id=TYPE(` declaration was cut off
   * before its own '(' was found. Once any of those happens there is no
   * reliable place to resume, so the scan stops there rather than guessing
   * -- every entity after that point, even a well-formed one later in an
   * otherwise-intact file, is NOT in `entityRefs` either. Before this field
   * existed, that stop was completely silent -- a shorter `entityRefs` with
   * no signal that anything went wrong at all.
   *
   * `pre-scanned` carries it when the producer reports one
   * (`PreScannedEntityIndex.malformedRecordCount`, #3790) -- the geometry
   * pre-pass path the viewer takes for every SAB-backed worker load at or
   * above 2 MB. A producer built before that field sends none, and reads as
   * `0`. `wasm` reads it off the returned array's own `malformedRecordCount`
   * property (#7393), with the same older-build caveat as `oversizedIdCount`.
   */
  malformedRecordCount: number;
  unreadRecords?: readonly UnreadRecord[];
}

type WasmScanFunction = () => unknown;

const HUGE_STRING_SCAN_BYTES = 256 * 1024 * 1024;

/** Worker-safe columnar entity scan; main-thread callers pass `workerScan`. */
export function scanColumnarEntitiesCore(
  buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
  options: EntityScanOptions = {},
  workerScan?: WorkerScanFn,
): Promise<EntityScanResult & { entityColumns?: ScannedEntityColumns }> {
  return scanEntitiesCore(buffer, options, true, workerScan);
}

export async function scanEntitiesCore(
  buffer: ArrayBuffer | SharedArrayBuffer | IfcSourceBytes,
  options: EntityScanOptions,
  keepColumns: boolean,
  workerScan?: WorkerScanFn,
): Promise<EntityScanResult & { entityColumns?: ScannedEntityColumns }> {
  const sourceIsBlocked = isSourceBytes(buffer);
  let uint8Buffer: Uint8Array | null = sourceIsBlocked ? null : new Uint8Array(buffer);
  const fileSizeMB = buffer.byteLength / (1024 * 1024);

  options.onProgress?.({ phase: 'scanning', percent: 0 });
  const scanStartTime = performance.now();

  let entityRefs: EntityRef[] = [];
  let entityColumns: ScannedEntityColumns | undefined;
  let processed = 0, scanPath: EntityScanPath = 'tokenizer';
  let oversizedIdCount = 0, malformedRecordCount = 0;
  let oversizedRecords: readonly OversizedIdRecord[] | undefined;
  let malformedRecords: readonly OversizedIdRecord[] | undefined;
  let malformedHasUnknown = false, preScanCountUnreported = false;
  let oversizedReported = true, malformedReported = true;

  if (options.preScannedEntityIndex) {
    const { ids, starts, lengths, typeIndices, typeStrings } = options.preScannedEntityIndex;
    const scanSource: Uint8Array | IfcSourceBytes = uint8Buffer ?? (buffer as IfcSourceBytes);
    const preTypes = typeIndices && typeStrings ? { typeIndices, typeStrings } : undefined;
    if (keepColumns) entityColumns = buildEntityColumnsFromIndex(scanSource, ids, starts, lengths, preTypes, options.lazyIndexes === true);
    else entityRefs = buildEntityRefsFromIndex(scanSource, ids, starts, lengths);
    processed = ids.length;
    scanPath = 'pre-scanned';
    // `undefined` means this producer does not report, which the field's own
    // doc says is NOT the claim `0` makes. Coercing it here would turn "not
    // counted" into "none refused" — the exact conflation #3395 exists to
    // remove, reintroduced at the handoff. The number still reads 0 because the
    // contract is `number`, so the honesty has to live in the REPORT: an
    // unreported count is announced rather than passed off as a clean scan.
    oversizedIdCount = options.preScannedEntityIndex.oversizedIdCount ?? 0;
    preScanCountUnreported = options.preScannedEntityIndex.oversizedIdCount === undefined;
    // Same handoff, worse consequence: a stop means the columns are missing
    // everything after it, not one refused record. Reported through the
    // existing diagnostic below rather than a second channel (#3790).
    malformedRecordCount = options.preScannedEntityIndex.malformedRecordCount ?? 0;
    oversizedReported = !preScanCountUnreported;
    malformedReported = options.preScannedEntityIndex.malformedRecordCount !== undefined;
  }

  // A blocked (out-of-core) source's pre-scan is authoritative even when it is empty (e.g. every id refused as
  // oversized): scanning again would materialize and inflate the whole file, which out of core exists to avoid.
  const blockedPreScanDone = sourceIsBlocked && options.preScannedEntityIndex !== undefined;
  if (processed === 0 && !blockedPreScanDone) entityColumns = undefined;

  if (processed === 0 && !sourceIsBlocked && !options.disableWorkerScan && workerScan && typeof Worker !== 'undefined') {
    try {
      const scan = await workerScan(buffer as ArrayBuffer | SharedArrayBuffer);
      entityRefs = scan.refs;
      oversizedIdCount = scan.oversizedIdCount;
      oversizedRecords = scan.oversizedRecords;
      malformedRecordCount = scan.malformedRecordCount;
      malformedRecords = scan.malformedRecords;
      malformedHasUnknown = scan.malformedHasUnknown === true;
      processed = entityRefs.length;
      scanPath = 'worker';
      oversizedReported = malformedReported = true;
    } catch (error) {
      console.warn('[IfcParser] Worker scan failed, falling back to main thread:', error);
      entityRefs = []; processed = 0; oversizedIdCount = 0; oversizedRecords = undefined;
      malformedRecordCount = 0; malformedRecords = undefined; malformedHasUnknown = false;
    }
  }

  if (processed === 0 && uint8Buffer === null && !blockedPreScanDone) {
    uint8Buffer = (buffer as IfcSourceBytes).materialize();
  }

  const wasmScanFn = processed === 0 && uint8Buffer ? selectWasmScanFunction(options.wasmApi, uint8Buffer) : null;
  if (processed === 0 && wasmScanFn) {
    oversizedRecords = undefined; malformedRecords = undefined; malformedHasUnknown = false;
    try {
      const raw = wasmScanFn();
      entityRefs = normalizeWasmEntityRefs(raw);
      processed = entityRefs.length;
      scanPath = 'wasm';
      // The Rust scan sets both counts as own properties of the array it
      // returns (#7393). Always overwritten, never carried: the worker branch
      // above may have run first, found zero refs, and set
      // `malformedRecordCount` to 1 before falling through, and that number
      // belongs to a scan whose result was discarded. A build without the
      // properties reads as 0.
      oversizedIdCount = readWasmScanCount(raw, 'oversizedIdCount');
      malformedRecordCount = readWasmScanCount(raw, 'malformedRecordCount');
      oversizedReported = isRecord(raw) && isScanCount(raw.oversizedIdCount);
      malformedReported = isRecord(raw) && isScanCount(raw.malformedRecordCount);
    } catch (error) {
      console.warn('[IfcParser] WASM scan failed, falling back to TypeScript:', error);
      entityRefs = [];
      processed = 0;
    }
  }

  if (processed === 0 && !blockedPreScanDone) {
    oversizedReported = malformedReported = true;
    scanPath = 'tokenizer'; // an empty worker/wasm result fell through: this scan's counts, not Rust's console (#7393)
    const tokenizer = new StepTokenizer(uint8Buffer!);
    const yieldInterval = 5000;
    const estimatedTotalEntities = Math.max(fileSizeMB * 13500, 10000);

    for (const ref of tokenizer.scanEntitiesFast()) {
      entityRefs.push({
        expressId: ref.expressId,
        type: ref.type,
        byteOffset: ref.offset,
        byteLength: ref.length,
        lineNumber: ref.line,
      });

      processed++;
      if (processed % yieldInterval === 0) {
        const scanPercent = Math.min(95, (processed / estimatedTotalEntities) * 95);
        options.onProgress?.({ phase: 'scanning', percent: scanPercent });
        await yieldForPaint();
      }
    }
    oversizedIdCount = tokenizer.oversizedIdCount;
    oversizedRecords = tokenizer.oversizedIdRecords;
    malformedRecordCount = tokenizer.malformedRecordCount;
    ({ records: malformedRecords, hasUnknown: malformedHasUnknown } = tokenizer.malformedRecordDetails);
  }

  reportScanDiagnostics(scanPath, oversizedIdCount, malformedRecordCount,
    preScanCountUnreported, options.onDiagnostic);
  const damagedHeader = detectDamagedHeader(uint8Buffer ?? (buffer as IfcSourceBytes), options.onDiagnostic);
  const report = buildScanReport(scanPath, processed,
    oversizedReported ? oversizedIdCount : null, malformedReported ? malformedRecordCount : null);
  let unreportedMessage: string | undefined;
  // Legacy listeners must see uncertainty too, including invalid counters from
  // JavaScript pre-scans and older WASM producers (PR #7632).
  if (!(preScanCountUnreported && scanPath === 'pre-scanned')) {
    const unknown = report.diagnostics.find(diagnostic => diagnostic.code === 'UNREPORTED_SCAN_COUNTS');
    if (unknown) {
      unreportedMessage = unknown.message;
      console.warn(`[IfcParser] scan: ${unknown.message}`);
      options.onDiagnostic?.(`scan: ${unknown.message}`);
    }
  }
  const unreadRecords = buildScanUnreadRecords({
    oversizedIdCount, oversizedRecords, malformedRecordCount, malformedRecords, malformedHasUnknown,
    preScanCountUnreported, scanPath, damagedHeader, unreportedMessage,
  });
  options.onScanReport?.(report);

  const elapsedMs = performance.now() - scanStartTime;
  options.onDiagnostic?.(`scan complete: entities=${processed} elapsed=${elapsedMs.toFixed(0)}ms`);
  options.onProgress?.({ phase: 'scanning', percent: 100 });

  return { report, entityRefs, ...(entityColumns && processed > 0 && scanPath === 'pre-scanned' ? { entityColumns } : {}), ...(unreadRecords.length ? { unreadRecords } : {}), processed, elapsedMs, scanPath, oversizedIdCount, malformedRecordCount };
}

/**
 * Whether the byte-level WASM scan may run for a source of this size.
 *
 * `scanEntitiesFastBytes` copies the whole buffer into wasm32 linear memory
 * and builds the entity index alongside it, inside a 4GB address space. Above
 * this ceiling the allocator aborts with a bare `unreachable executed` trap —
 * the scan can never succeed, so attempting it only burns seconds and logs a
 * frightening wasm panic before the JS tokeniser fallback runs anyway.
 * The whole-source allocation must fit Rust wasm32 isize::MAX.
 */
export function wasmBytesScanAllowed(byteLength: number): boolean {
  return Number.isInteger(byteLength) && byteLength >= 0 && byteLength < WASM_SOURCE_BYTE_LIMIT;
}

function selectWasmScanFunction(api: WasmScanApi | undefined, uint8Buffer: Uint8Array): WasmScanFunction | null {
  if (!api) return null;

  if (typeof api.scanEntitiesFastBytes === 'function') {
    if (!wasmBytesScanAllowed(uint8Buffer.byteLength)) {
      console.warn(
        '[parser] scanEntitiesFastBytes skipped: source is %d MB, exceeds the wasm32 memory ceiling - falling back to JS tokeniser.',
        Math.round(uint8Buffer.byteLength / (1024 * 1024)),
      );
      return null;
    }
    return () => api.scanEntitiesFastBytes?.(uint8Buffer);
  }

  // Only the FULL Rust scan is acceptable here — a filtered scan would build
  // an incomplete entity index. Fall through to scanEntitiesFast otherwise.
  if (typeof api.scanEntitiesFast !== 'function') {
    return null;
  }

  if (uint8Buffer.byteLength > HUGE_STRING_SCAN_BYTES) {
    console.warn(
      '[parser] scanEntitiesFast (string API) skipped: source is %d MB, exceeds %d MB safeUtf8Decode budget - falling back to JS tokeniser.',
      Math.round(uint8Buffer.byteLength / (1024 * 1024)),
      HUGE_STRING_SCAN_BYTES / (1024 * 1024),
    );
    return null;
  }

  return () => api.scanEntitiesFast?.(safeUtf8Decode(uint8Buffer));
}

/** A refusal count the Rust scan attached to its result array, or 0 (#7393). */
function readWasmScanCount(value: unknown, key: 'oversizedIdCount' | 'malformedRecordCount'): number {
  if (!isRecord(value)) return 0;
  const count = readNumber(value, key);
  return count !== undefined && count > 0 ? count : 0;
}

function normalizeWasmEntityRefs(value: unknown): EntityRef[] {
  if (!Array.isArray(value)) return [];

  const refs: EntityRef[] = [];
  const normalizedTypes = new Map<string, string>();
  for (const rawRef of value) {
    const ref = normalizeWasmEntityRef(rawRef, normalizedTypes);
    if (ref) refs.push(ref);
  }
  return refs;
}

function normalizeWasmEntityRef(value: unknown, normalizedTypes: Map<string, string>): EntityRef | null {
  if (!isRecord(value)) return null;

  const expressId = readNumber(value, 'expressId') ?? readNumber(value, 'express_id');
  const type = readString(value, 'type') ?? readString(value, 'entity_type');
  const byteOffset = readNumber(value, 'byteOffset') ?? readNumber(value, 'byte_offset');
  const byteLength = readNumber(value, 'byteLength') ?? readNumber(value, 'byte_length');
  const lineNumber = readNumber(value, 'lineNumber') ?? readNumber(value, 'line_number');

  if (expressId === undefined || type === undefined || byteOffset === undefined || byteLength === undefined) {
    return null;
  }

  let normalizedType = normalizedTypes.get(type);
  if (normalizedType === undefined) {
    normalizedType = type.toUpperCase();
    normalizedTypes.set(type, normalizedType);
  }

  return {
    expressId,
    type: normalizedType,
    byteOffset,
    byteLength,
    lineNumber: lineNumber ?? 0,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}
