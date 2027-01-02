/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parser Web Worker.
 *
 * Receives a SharedArrayBuffer view of the IFC file bytes, runs
 * `scanAndBuildColumnarStore` off the main thread, and posts back two
 * messages (`partial-store` after spatial hierarchy is ready for the
 * fast hierarchy panel paint, and `complete` for the full store with
 * on-demand maps), each carrying the column data plus a transferable list.
 *
 * Calls `scanAndBuildColumnarStore` directly instead of `IfcParser` so the
 * legacy eager parser (`PropertyExtractor`/`RelationshipExtractor`) and
 * main-thread on-demand property/quantity readers stay out of the worker chunk.
 * The worker disables the inner scan-worker spawn (`disableWorkerScan: true`)
 * because nesting workers serves no purpose and adds postMessage latency.
 */

import { readPrepassFingerprint } from './prepass-source-fingerprint.js';
import { initWasmWithRetry } from './wasm-init-retry.js';
import { scanAndBuildColumnarStore } from './columnar-store-builder.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { WasmScanApi } from './entity-scanner.js';
import type { ParserMemorySnapshot } from './data-store-transport.js';
import { sourceBytesFromTransferable } from './source-bytes.js';
import { takeWasmPanicStash } from './wasm-panic-forward.js';
import { createLogger } from '@ifc-lite/data';
import { meterTypedArrayArgs, type MessageEndpoint } from '@ifc-lite/load-trace';
import { columnarPhaseSpan, createParserWorkerTrace, finishParseTrace } from './parser-worker-trace.js';
import type {
  ParserWorkerEntityIndexMessage,
  ParserWorkerInputMessage,
  ParserWorkerOutputMessage,
} from './parser-worker-messages.js';
export type {
  ParserWorkerCompleteMessage,
  ParserWorkerDiagnosticMessage,
  ParserWorkerEntityIndexMessage,
  ParserWorkerErrorMessage,
  ParserWorkerInputMessage,
  ParserWorkerOutputMessage,
  ParserWorkerPartialStoreMessage,
  ParserWorkerProgressMessage,
} from './parser-worker-messages.js';

const parseLiteLog = createLogger('parseLite');
const trace = createParserWorkerTrace(); // #6979 load-trace spans, off until enabled

interface JsHeapPerf {
  memory?: { usedJSHeapSize: number };
}

function readJsHeapBytes(): number | undefined {
  const perf = performance as Performance & JsHeapPerf;
  return perf.memory?.usedJSHeapSize;
}

function postOutput(message: ParserWorkerOutputMessage, transfers?: Transferable[]): void {
  const w: MessageEndpoint = self;
  if (transfers && transfers.length > 0) {
    w.postMessage(message, transfers);
  } else {
    w.postMessage(message);
  }
}

/**
 * One-shot WASM init. The first parse pays ~50–100 ms to compile the
 * 1 MB module; subsequent parses on the same worker reuse the instance.
 *
 * The WASM `IfcAPI` exposes `scanEntitiesFastBytes` (full Rust scan,
 * 5–10× faster than the JS tokenizer); the lite parser needs the FULL
 * entity set (IFCSIUNIT, IFCMATERIAL, IFCCLASSIFICATIONREFERENCE, …), so
 * a filtered scan would build an incomplete index.
 */
type WasmModule = typeof import('@ifc-lite/wasm');
let cachedWasmMod: WasmModule | null = null;
let cachedFullScanApi: Pick<WasmScanApi, 'scanEntitiesFastBytes'> | null = null;
let initPromise: Promise<void> | null = null;

async function ensureWasmScanApi(): Promise<Pick<WasmScanApi, 'scanEntitiesFastBytes'>> {
  if (cachedFullScanApi) return cachedFullScanApi;
  // Load `@ifc-lite/wasm` JS glue and instantiate the engine inside
  // `initWasmWithRetry` so transient network errors on either chunk get a
  // one-shot retry. On >= 2 MB handoff loads, this function is never called,
  // keeping the WASM JS bindings off the worker's startup chunk. Clear
  // `initPromise` on failure so a later call can recover instead of memoising
  // the rejection forever.
  if (!initPromise) {
    initPromise = initWasmWithRetry(async () => {
      cachedWasmMod ??= await import('@ifc-lite/wasm');
      await cachedWasmMod.default();
    }, { label: 'parser.worker' }).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
  const wasmMod = cachedWasmMod ?? (cachedWasmMod = await import('@ifc-lite/wasm'));
  const api = new wasmMod.IfcAPI();
  cachedFullScanApi = {
    // Bind so `scanAndBuildColumnarStore` can call without needing the IfcAPI receiver.
    scanEntitiesFastBytes: api.scanEntitiesFastBytes.bind(api),
  };
  return cachedFullScanApi;
}

/**
 * Promise/handoff for a pre-built entity index from the streaming geometry
 * pre-pass. When the host posts `set-entity-index`, we resolve the pending
 * waiter (if any) and stash the columns for the next `parse`.
 */
let pendingEntityIndex: {
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  oversizedIdCount?: number;
  malformedRecordCount?: number;
  typeIndices?: Uint16Array;
  typeStrings?: string[];
} | null = null;
let entityIndexWaiter: ((value: NonNullable<typeof pendingEntityIndex>) => void) | null = null;

function takeEntityIndex(): NonNullable<typeof pendingEntityIndex> | null {
  if (!pendingEntityIndex) return null;
  const taken = pendingEntityIndex;
  pendingEntityIndex = null;
  return taken;
}

/**
 * Wait for an entity-index handoff with a watchdog timeout. If the host
 * promised one via `waitForEntityIndex` but never delivers (path mismatch,
 * pre-pass aborted, etc.), we fall through to the regular WASM scan after
 * the timeout instead of hanging the parse forever. `timeoutMs` null waits until
 * the host delivers or terminates this worker (an aborted request does).
 */
function awaitEntityIndex(
  timeoutMs: number | null,
  signal?: AbortSignal,
): Promise<NonNullable<typeof pendingEntityIndex> | null> {
  const taken = takeEntityIndex();
  if (taken) return Promise.resolve(taken);
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entityIndexWaiter = null;
      resolve(null);
    };
    const timer = timeoutMs === null ? undefined : setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      entityIndexWaiter = null;
      console.warn(`[parser.worker] entity-index timeout: geometry did not hand over its entity index within ${timeoutMs}ms. Running a separate WASM scan. Only set waitForEntityIndex for a load that will call setEntityIndex.`);
      resolve(null);
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    entityIndexWaiter = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      pendingEntityIndex = null;
      resolve(value);
    };
  });
}

type ParserInbound = ParserWorkerInputMessage | ParserWorkerEntityIndexMessage;

self.onmessage = async (event: MessageEvent<ParserInbound>) => {
  const data = event.data;
  if (trace.accept(data)) return;
  if (data.type === 'set-entity-index') {
    pendingEntityIndex = {
      ids: data.ids,
      starts: data.starts,
      lengths: data.lengths,
      oversizedIdCount: data.oversizedIdCount,
      malformedRecordCount: data.malformedRecordCount,
      typeIndices: data.typeIndices,
      typeStrings: data.typeStrings,
    };
    if (entityIndexWaiter) {
      const resolve = entityIndexWaiter;
      entityIndexWaiter = null;
      resolve(pendingEntityIndex);
    }
    return;
  }
  if (data.type !== 'parse') return;

  const { id, source, yieldIntervalMs, deferPropertyAtomIndex, waitForEntityIndex } = data;
  const startedAt = performance.now();
  const parseSpan = trace.begin('parser.parse');

  try {
    // Validate `source` synchronously before kicking off WASM or serializer chunk loads
    // so invalid messages fail fast without leaking background dynamic imports.
    let sourceInput: SharedArrayBuffer | ArrayBuffer | ReturnType<typeof sourceBytesFromTransferable>;
    if (typeof source === 'object' && source !== null && 'kind' in source) {
      sourceInput = sourceBytesFromTransferable(source);
    } else {
      const rawSource: unknown = source;
      const isShared = typeof SharedArrayBuffer !== 'undefined' && rawSource instanceof SharedArrayBuffer;
      if (!isShared && !(rawSource instanceof ArrayBuffer)) {
        throw new TypeError('parser.worker: parse source must be a SharedArrayBuffer, ArrayBuffer, or IfcSourceTransfer');
      }
      sourceInput = rawSource;
    }
    const sourceByteLength = sourceInput.byteLength;

    // The SAB itself is shared by reference — both this worker and the
    // main thread (and the geometry workers) hold views of the same bytes.
    // We never transfer or clone it. The parser's UTF-8 reader also supports
    // runtimes that reject TextDecoder over SAB-backed views.
    //
    // Initialise the WASM scanner. `scanAndBuildColumnarStore` prefers the WASM scan when
    // `wasmApi` is supplied (5–10× faster on huge files — a 14 M-entity, 986 MB
    // file goes from ~28 s of JS tokenising to ~5 s of Rust+SIMD).
    //
    // BUT only compile it when the WASM scan will actually RUN. When the host
    // promised an entity-index handoff (`waitForEntityIndex`), the streaming
    // pre-pass builds the index and hands it over, and the entity scanner
    // short-circuits on `preScannedEntityIndex` WITHOUT ever calling the wasm
    // scan (see entity-scanner.ts). Eager-compiling the ~3.9 MB engine binary
    // here would then be pure waste — a multi-hundred-ms compile that steals a
    // core from the concurrent geometry pre-pass on exactly the ≥2 MB cold
    // loads this path serves (the host gates `waitForEntityIndex` on
    // fileSizeMB >= 2). So defer the compile: eager only on the no-handoff
    // path, lazy on the fallback branch below if the promised index never
    // arrives. (#1185 shipped the parallel-compile; this trims the case where
    // that compile is never consumed.)
    let wasmApiPromise = waitForEntityIndex ? null : ensureWasmScanApi();
    // Load the transport serializer chunk in parallel with WASM init / entity-index
    // wait so cold worker startup only evaluates the parser core and keeps the
    // serializer + transport table builders off the initial worker chunk.
    // Settle into a result union at creation so a transient failure before
    // `await publisherModPromise` (or an earlier `wasmInit` throw) never raises
    // an unhandledrejection.
    const waitAbort = new AbortController();
    // One retry, as for the wasm glue: a transient chunk fetch failure must not fail the parse.
    const loadPublisher = () => import('./worker-index-publisher.js');
    const publisherModPromise = loadPublisher().catch(loadPublisher).then(
      (mod) => ({ ok: true as const, mod }),
      (err: unknown) => {
        waitAbort.abort();
        return { ok: false as const, err };
      },
    );

    // If the host promised to ship an entity index, hold here until it
    // arrives. The streaming geometry pre-pass already walked the file
    // once and built the same index — reusing it skips a duplicate
    // 6–10 s scan inside this worker.
    let preScanned: NonNullable<typeof pendingEntityIndex> | null = null;
    if (waitForEntityIndex) {
      // A resident source waits 60 s, which is generous (a 1 GB pre-pass takes ~5 s; the own WASM scan ~10 s);
      // the host gates this flag to paths that emit, so the timeout shouldn't fire. A block-compressed
      // (out-of-core) source has no own scan short of inflating the whole file, so it waits for the index its
      // geometry pool always sends, or for the host to terminate this worker.
      const waitSpan = trace.begin('parser.entityIndexWait');
      const blockedInput = 'isResident' in sourceInput && !sourceInput.isResident;
      preScanned = await awaitEntityIndex(blockedInput ? null : 60_000, waitAbort.signal);
      trace.end(waitSpan, { handedOver: preScanned !== null });
      if (waitAbort.signal.aborted) {
        const failed = await publisherModPromise;
        if (!failed.ok) throw failed.err;
      }
      if (!preScanned) {
        // The promised index never came (pre-pass aborted / path mismatch):
        // we now DO need the wasm scan, so compile it — serially here, which
        // is acceptable on this rare fallback (it already logged a warning).
        wasmApiPromise = ensureWasmScanApi();
      }
    } else {
      preScanned = takeEntityIndex();
    }

    // `undefined` when the handoff succeeded — scanAndBuildColumnarStore then uses the
    // pre-scanned index and never touches the (uncompiled) wasm scanner. If the
    // index were somehow empty, the scanner falls through to the JS tokeniser.
    const wasmInit = wasmApiPromise;
    const scanner = wasmInit ? await trace.span('parser.wasmInit', () => wasmInit) : undefined;
    const wasmApi = scanner ? meterTypedArrayArgs(scanner, 'wasm') : undefined;
    const publisherMod = await publisherModPromise;
    if (!publisherMod.ok) throw publisherMod.err;
    const { WorkerIndexPublisher, addGeoreference } = publisherMod.mod;
    // An unknown transport falls back to the legacy envelope, as main did for anything but packed-index-v1.
    const transport = data.indexTransport === 'packed-index-v1' || data.indexTransport === 'columns-by-type-v1' ? data.indexTransport : false;
    const indexPublisher = new WorkerIndexPublisher(transport, data.packedLookups === true);
    let publishedContentKey: string | null | undefined;
    let fingerprintChosen = false;
    const chooseContentKey = (store: IfcDataStore): string | null => {
      if (!fingerprintChosen) {
        const prepassKey = readPrepassFingerprint(data.sourceFingerprint, sourceByteLength);
        publishedContentKey = prepassKey ?? store.source.contentKey;
        fingerprintChosen = true;
        // Report the actual choice, not readiness observed later on the host.
        parseLiteLog.debug(`source fingerprint: origin=${prepassKey === undefined ? 'parser' : 'prepass'} bytes=${sourceByteLength}`);
      }
      return publishedContentKey ?? null;
    };
    let georeferencing: IfcDataStore['georeferencing'];
    const dataStore: IfcDataStore = await scanAndBuildColumnarStore(sourceInput, {
      // Inside a worker, spawning another worker for scan is wasteful.
      disableWorkerScan: true,
      wasmApi,
      yieldIntervalMs,
      deferPropertyAtomIndex,
      // The host opts in to lazy indexes by requesting the transport that carries them.
      lazyIndexes: transport === 'columns-by-type-v1',
      preScannedEntityIndex: preScanned ?? undefined,
      onProgress: (progress) => {
        trace.step(columnarPhaseSpan(progress.phase));
        postOutput({ type: 'progress', id, progress });
      },
      onDiagnostic: (message) => {
        postOutput({ type: 'diagnostic', id, message });
      },
      onSpatialReady: (partialStore) => {
        try {
          const { payload, transfers } = trace.span('parser.spatialReady.serialize', () => {
            const serialized = indexPublisher.serialize(partialStore, false);
            // #3983: overlays and Cesium availability read these during React
            // rendering. Do the full-source/hash and property-set walks here.
            serialized.payload.sourceContentKey = chooseContentKey(partialStore);
            if (!deferPropertyAtomIndex) {
              addGeoreference(serialized.payload, partialStore); // The load reports its refusals later.
              georeferencing = serialized.payload.georeferencing;
            }
            return serialized;
          });
          // The packed byType snapshot is worker-independent; primary numeric
          // columns still clone because parsing continues to read them.
          postOutput({ type: 'partial-store', id, payload }, transfers);
          indexPublisher.publishedPartial(partialStore);
          trace.flush();
        } catch (err) {
          postOutput({
            type: 'error',
            id,
            message: `partial-store serialization failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      },
    });
    trace.step(null);
    const { payload, transfers, transportBytes } = trace.span('parser.transport.serialize', () => {
      const serialized = indexPublisher.serialize(dataStore, true);
      serialized.payload.sourceContentKey = chooseContentKey(dataStore);
      if (georeferencing === undefined) {
        const refused = addGeoreference(serialized.payload, dataStore);
        if (refused !== undefined) postOutput({ type: 'diagnostic', id, message: refused });
      } else serialized.payload.georeferencing = georeferencing;
      return serialized;
    });
    // CRITICAL: every field here MUST be synchronous. Do NOT await on this path —
    // it gates the 'complete' message (the full data store) reaching the main thread.
    // This previously `await`ed performance.measureUserAgentSpecificMemory(); in a
    // cross-origin-isolated context (always true here — SAB requires COI) Chrome
    // defers that probe until the next major GC, which right after a large parse
    // stalled 'complete' by multiple seconds (Holter Tower: ~3.8s of the load). The
    // value (uaMemoryBytes) was never read by any consumer, so it is simply dropped.
    const memory: ParserMemorySnapshot = {
      jsHeapBytes: readJsHeapBytes(),
      transportBytes,
      sourceBytes: sourceByteLength,
      parseTimeMs: performance.now() - startedAt,
    };
    finishParseTrace(trace, parseSpan, { entities: dataStore.entityCount });
    postOutput({ type: 'complete', id, payload, memory }, transfers);
  } catch (err) {
    finishParseTrace(trace, parseSpan, { error: true });
    // #2527 follow-up: forward this realm's panic-location stash (set by the
    // Rust panic hook if this failure was a wasm trap) so the main thread can
    // re-plant it on ITS global for `attachWasmPanicLocation`.
    const panic = takeWasmPanicStash(self);
    postOutput({
      type: 'error',
      id,
      message: err instanceof Error ? err.message : String(err),
      ...(panic ? { wasmPanicLocation: panic.location, wasmPanicAt: panic.at } : {}),
    });
  }
};
