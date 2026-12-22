/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared wire message types between `WorkerParser` and `parser.worker.ts`.
 */

import type { ParserMemorySnapshot } from './data-store-transport.js';
import type { IfcSourceTransfer } from './source-bytes.js';
import type { IndexTransportMode, WorkerStorePayload } from './worker-index-types.js';

/** Input message: pass either a SAB or a blocked source transfer and an opaque request id. */
export interface ParserWorkerInputMessage {
  type: 'parse';
  sourceFingerprint?: SharedArrayBuffer;
  indexTransport?: IndexTransportMode;
  /**
   * The host hydrates whole-model lookups from typed columns (`packedOnDemand`, relationship `rows`,
   * `packedElementTo*`). An older worker ignores this and sends them as maps and pair arrays.
   */
  packedLookups?: boolean;
  id: string;
  source: SharedArrayBuffer | IfcSourceTransfer;
  /** Optional yieldIntervalMs override (forwarded to parseColumnar). */
  yieldIntervalMs?: number;
  /** Defer indexing of property atoms (huge-file mode). */
  deferPropertyAtomIndex?: boolean;
  /**
   * If set, the worker holds the parse before the WASM scan until a
   * `set-entity-index` message arrives. The streaming geometry pre-pass
   * already builds the same index in another worker — handing it across
   * via SAB lets us skip a second 6–10 s file scan. A block-compressed source
   * waits with no timeout (resident ones fall back to their own scan after 60 s).
   */
  waitForEntityIndex?: boolean;
}

/** Hand the worker a pre-built entity index (typically from the geometry pre-pass). */
export interface ParserWorkerEntityIndexMessage {
  type: 'set-entity-index';
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  /**
   * Records the pre-pass refused for an express id above the u32 storage
   * bound (#3395). Absent from `ids` by construction, so the count has to be
   * handed over with the columns or the parse reports a clean load that is
   * quietly short. Optional: an older host sends the three columns only.
   */
  oversizedIdCount?: number;
  /**
   * Whether the pre-pass stopped early at a record whose quoted string or
   * block comment never closed (#3790). 0 or 1. Everything after that byte is
   * missing from the columns, so this is the only evidence the parse gets.
   * Optional: an older host sends the three columns only.
   */
  malformedRecordCount?: number;
  /** Optional pre-interned STEP type indices aligned with `ids`, skipping per-record type lexing. */
  typeIndices?: Uint16Array;
  /** Optional interned UPPERCASE type table indexed by `typeIndices`. */
  typeStrings?: string[];
}

/** Progress update from the worker. */
export interface ParserWorkerProgressMessage {
  type: 'progress';
  id: string;
  progress: { phase: string; percent: number };
}

/** Optional structured diagnostic line (mirrors parseColumnar `onDiagnostic`). */
export interface ParserWorkerDiagnosticMessage {
  type: 'diagnostic';
  id: string;
  message: string;
}

/** Hierarchy is ready — UI can render the spatial panel before full parse completes. */
export interface ParserWorkerPartialStoreMessage {
  type: 'partial-store';
  id: string;
  payload: WorkerStorePayload;
}

/** Full data store is ready. */
export interface ParserWorkerCompleteMessage {
  type: 'complete';
  id: string;
  payload: WorkerStorePayload;
  memory: ParserMemorySnapshot;
}

export interface ParserWorkerErrorMessage {
  type: 'error';
  id: string;
  message: string;
  /** This worker realm's wasm panic-location stash (#2527 follow-up), forwarded
   *  so the main thread can re-plant it on ITS global for the existing
   *  `attachWasmPanicLocation` gate. Location only, never the panic message.
   *  Absent when there was no stash. See `wasm-panic-forward.ts`. */
  wasmPanicLocation?: string;
  wasmPanicAt?: number;
}

export type ParserWorkerOutputMessage =
  | ParserWorkerProgressMessage
  | ParserWorkerDiagnosticMessage
  | ParserWorkerPartialStoreMessage
  | ParserWorkerCompleteMessage
  | ParserWorkerErrorMessage;
