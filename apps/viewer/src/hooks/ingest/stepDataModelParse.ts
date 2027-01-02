/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFile`'s STEP data-model parse, which runs IN PARALLEL with geometry
 * streaming: in the parser worker over the shared source, falling back to the
 * main thread. Also claims the small-file fast path and wires the entity-index
 * handoff the geometry stream feeds. Moved out of `useIfcLoader.ts`
 * (module-size budget); behaviour is unchanged.
 */

import type { GeometryProcessor } from '@ifc-lite/geometry';
import { isCompactCellSize } from '@ifc-lite/geometry/compact';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { WorkerParser } from '@ifc-lite/parser/browser';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import type { ModelDataWriters } from './modelDataWriters.js';
import { toast } from '../../components/ui/toast.js';
import { memoryAccounting } from '../../lib/perf/memoryAccounting.js';
import { calculateStoreyHeights } from '../../utils/localParsingUtils.js';
import { createSourceFingerprintCell, forwardEntityIndexTo, handOverEntityIndex, type EntityIndexSink } from '../entityIndexHandoff.js';
import type { LoadTarget } from '../useIfcLoader.js';
import { claimFastGeometry, type GeometryKernelLoad } from './geometryEventSource.js';
import type { GeometryProcessorDisposer } from './geometryHandleDisposal.js';
import type { createModelLoadCompletion } from './modelLoadCompletion.js';
import type { createStepScanOutcome } from './stepScanOutcome.js';
import type { StreamingFileOocSession } from './streamingFileOoc.js';

/** The parse's milestones; the load telemetry reads `metadataCompleteMs`. */
export interface DataModelMarks {
  metadataStartMs: number | null;
  spatialReadyMs: number | null;
  metadataCompleteMs: number | null;
  metadataFailedMs: number | null;
}

export interface StepDataModelParseContext {
  file: File;
  target: LoadTarget;
  fileSizeMB: number;
  trace: LoadTrace;
  isStale(): boolean;
  metadataAbort: AbortController;
  streamingFileOoc: boolean;
  oocSession: StreamingFileOocSession;
  geometryKernel: GeometryKernelLoad;
  geometryProcessor: GeometryProcessor;
  geometryHandle: GeometryProcessorDisposer;
  parserBrowser: typeof import('@ifc-lite/parser/browser') | null;
  useParserWorker: boolean;
  loadedBufferByteLength: number;
  /** The engine's pool decision (ingest/geometryEngineSetup.ts): only a pool run emits the entity index. */
  willUseWorkerPool: boolean;
  /** The load's source buffer and its shared copy, read when the parse runs. */
  sourceBuffer(): ArrayBuffer | SharedArrayBuffer;
  sharedSource(): SharedArrayBuffer | null;
  scanOutcome: ReturnType<typeof createStepScanOutcome>;
  modelCompletion: ReturnType<typeof createModelLoadCompletion> | undefined;
  setIfcDataStore: ModelDataWriters['setIfcDataStore'];
}

/** Starts the parse (or schedules it behind an out-of-core source) and returns what the geometry stream needs. */
export function startStepDataModelParse(ctx: StepDataModelParseContext) {
  const {
    file, target, fileSizeMB, trace, isStale, metadataAbort, streamingFileOoc, oocSession, geometryKernel, geometryProcessor, geometryHandle,
    parserBrowser, useParserWorker, loadedBufferByteLength, willUseWorkerPool, sourceBuffer, sharedSource, scanOutcome, modelCompletion, setIfcDataStore,
  } = ctx;
  const marks: DataModelMarks = { metadataStartMs: null, spatialReadyMs: null, metadataCompleteMs: null, metadataFailedMs: null };
  // Without the parser worker a parse goes on after its load has failed. By then the model owns only the ids it had
  // drawn, and other models may follow them, so what arrives late is dropped, as the worker's result is (#14847).
  const isOver = () => isStale() || metadataAbort.signal.aborted;
  const onPartialDataStore = (partialStore: IfcDataStore) => {
    if (isOver()) return;
    if (marks.spatialReadyMs === null) {
      marks.spatialReadyMs = trace.milestone('parser.spatialReady');
      console.log(`[useIfc] Spatial tree ready for ${file.name} at ${marks.spatialReadyMs.toFixed(0)}ms`);
    }
    if (partialStore.spatialHierarchy && partialStore.spatialHierarchy.storeyHeights.size === 0 && partialStore.spatialHierarchy.storeyElevations.size > 1) {
      const calculatedHeights = calculateStoreyHeights(partialStore.spatialHierarchy.storeyElevations);
      for (const [storeyId, height] of calculatedHeights) {
        partialStore.spatialHierarchy.storeyHeights.set(storeyId, height);
      }
    }
    // PRIMARY only: a federated add has no record yet — it wires its own
    // store via finalizeModel → addModel once dataStorePromise resolves.
    if (target.kind === 'primary') setIfcDataStore(partialStore);
  };

  const onFullDataStore = (dataStore: IfcDataStore) => {
    if (isOver()) return;
    marks.metadataCompleteMs = trace.milestone('parser.complete');
    if (dataStore.spatialHierarchy && dataStore.spatialHierarchy.storeyHeights.size === 0 && dataStore.spatialHierarchy.storeyElevations.size > 1) {
      const calculatedHeights = calculateStoreyHeights(dataStore.spatialHierarchy.storeyElevations);
      for (const [storeyId, height] of calculatedHeights) {
        dataStore.spatialHierarchy.storeyHeights.set(storeyId, height);
      }
    }
    // PRIMARY only; federated wires via finalizeModel.
    if (target.kind === 'primary') setIfcDataStore(dataStore);
    console.log(`[useIfc] Data model parsing complete for ${file.name}: ${marks.metadataCompleteMs.toFixed(0)}ms`);
    memoryAccounting.endPhase('parser-worker');
    memoryAccounting.recordPhase({ phase: 'parser-complete' });
    modelCompletion?.setMetadata(dataStore);
  };

  const runMainThreadParser = async (): Promise<IfcDataStore> => {
    if (!geometryProcessor.getApi()) await geometryProcessor.init();
    if (metadataAbort.signal.aborted || isStale()) throw new DOMException('Metadata load cancelled', 'AbortError');
    const parserWasmApi = geometryProcessor.getApi();
    const source = streamingFileOoc ? await oocSession.resolveMainThreadSource(file) : sourceBuffer();
    if (metadataAbort.signal.aborted || isStale()) throw new DOMException('Metadata load cancelled', 'AbortError');
    const { parseStepColumnarOnMainThread } = await import('./stepDataModelParse.mainThread.js');
    if (metadataAbort.signal.aborted || isStale()) throw new DOMException('Metadata load cancelled', 'AbortError');
    return trace.span('parser.mainThread', () => parseStepColumnarOnMainThread(source, {
      wasmApi: parserWasmApi ?? undefined, preScannedEntityIndex: parserEntityIndexHandoff.getLatest(),
      onSpatialReady: onPartialDataStore, onDiagnostic: scanOutcome.onDiagnostic,
    }));
  };

  let workerParserInstance: (WorkerParser & EntityIndexSink) | null = null;
  const parserWaitBudgetMs = Math.min(10_000, Math.max(1_000, fileSizeMB * 8));
  // File geometry can publish an index before it hands over the shared source.
  const parserEntityIndexHandoff = forwardEntityIndexTo(() => workerParserInstance,
    streamingFileOoc || (useParserWorker && fileSizeMB >= 32), streamingFileOoc ? null : parserWaitBudgetMs,
    () => {
      if (!geometryWillEmitEntityIndex) return;
      // No index can follow. A live worker rejects into the existing parser
      // fallback. A parser that has not started yet can scan immediately.
      geometryWillEmitEntityIndex = false;
      workerParserInstance?.terminate();
    });
  const sourceFingerprint = createSourceFingerprintCell(sharedSource(), useParserWorker);
  const fastRun = geometryKernel.kind === 'exact' && !streamingFileOoc ? claimFastGeometry(file, geometryProcessor.meshingSettings(), { target: target.kind, sourceIsFile: loadedBufferByteLength === file.size, compactRecords: isCompactCellSize(geometryProcessor.compactCellSize) }) : null;
  if (fastRun) trace.milestone('geometry.fastPathClaim'); // the benchmark's fast-path wait starts here
  let geometryWillEmitEntityIndex = !fastRun && useParserWorker && willUseWorkerPool;

  const startDataModelParsing = () => {
    if (metadataAbort.signal.aborted || isStale()) { geometryHandle?.parseSettled(); return; }
    marks.metadataStartMs = trace.milestone('parser.start');
    console.log(`[useIfc] Data model parsing start for ${file.name}: ${marks.metadataStartMs.toFixed(0)}ms (${useParserWorker ? 'worker' : 'main-thread'})`);
    memoryAccounting.beginPhase('parser-worker');
    memoryAccounting.recordPhase({ phase: 'parser-start' });

    const workerAttempt = (): Promise<IfcDataStore> => {
      const parserSource = oocSession.getBlockedSource() ?? sharedSource();
      if (!useParserWorker || !parserSource || !parserBrowser) return Promise.reject(new Error('parser worker disabled (no SAB / native file)'));
      // Keep the existing non-deferred atom policy while qualifying source ownership.
      const worker = new parserBrowser.WorkerParser();
      workerParserInstance = worker;
      parserEntityIndexHandoff.connect();
      if (streamingFileOoc) parserEntityIndexHandoff.release();
      // A fast run has usually built the index by now. Sent ahead of the parse, it saves the parser its own scan.
      // `waitForEntityIndex` stays off for these loads, so without an index the parser scans at once.
      const fastIndex = fastRun?.takeEntityIndex();
      if (fastIndex) handOverEntityIndex(worker, fastIndex);
      return worker.parseColumnar(parserSource, {
        signal: metadataAbort.signal,
        trace,
        sourceFingerprint, lazyIndexes: geometryProcessor.outOfCore === true, // lazy parser indexes only where out-of-core is armed
        onSpatialReady: onPartialDataStore, onDiagnostic: scanOutcome.onDiagnostic,
        waitForEntityIndex: geometryWillEmitEntityIndex,
        onMemorySnapshot: (snapshot) => {
          if (snapshot.jsHeapBytes !== undefined) {
            memoryAccounting.recordWorkerMemory('parser', snapshot.jsHeapBytes);
          }
          memoryAccounting.recordPhase({
            phase: 'parser-transport',
            transportBytes: snapshot.transportBytes,
          });
        },
      });
    };

    workerAttempt()
      .catch((err) => {
        if (metadataAbort.signal.aborted || isStale()) throw err;
        console.warn('[useIfc] Parser worker failed, falling back to main-thread parse:', err);
        memoryAccounting.recordPhase({ phase: 'parser-worker-fallback' });
        return runMainThreadParser();
      })
      .then(dataStore => { if (!isOver()) scanOutcome.settle(dataStore, toast.info); onFullDataStore(dataStore); })
      .catch((err) => {
        if (metadataAbort.signal.aborted || isStale()) return;
        marks.metadataFailedMs = trace.milestone('parser.failed');
        console.log(`[useIfc] Data model parsing failed for ${file.name}: ${marks.metadataFailedMs.toFixed(0)}ms`);
        memoryAccounting.recordPhase({ phase: 'parser-failed' });
        modelCompletion?.failMetadata(err);
      })
      .finally(() => { parserEntityIndexHandoff.clear(); geometryHandle?.parseSettled(); });
  };

  const fallbackIdentity = () => placementSourceIdentity(file, () => isStale());
  const handleBlockedSource = (blocked: Parameters<StreamingFileOocSession['onBlockedSource']>[0], identity: string | undefined) => { if (!isStale() && !metadataAbort.signal.aborted) oocSession.onBlockedSource(blocked, identity, fallbackIdentity, startDataModelParsing); };
  const triggerOocParserFallback = () => { if (streamingFileOoc && !isStale() && !metadataAbort.signal.aborted && oocSession.isParserPending()) oocSession.onFallbackToDirectFile(fallbackIdentity, startDataModelParsing); };

  geometryHandle.parseScheduled();
  if (!streamingFileOoc) setTimeout(startDataModelParsing, 0);
  return { marks, parserEntityIndexHandoff, sourceFingerprint, fastRun, handleBlockedSource, triggerOocParserFallback };
}
