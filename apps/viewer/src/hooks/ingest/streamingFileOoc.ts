/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Eligibility check and deferred placement-identity bridge for the zero-whole-file-SAB
 * out-of-core streaming path (`>= 200 MiB` uncached plain IFC files, out-of-core ingest armed, and only when the
 * caller opts in with `allowStreaming`: no load does until the sparse stage carries affinity).
 */

import {
  canRunWorkerPool,
  planLoadWorkerCount,
  readOutOfCoreBudgetBytes,
  type SharedSourceBacking,
} from '@ifc-lite/geometry';
import { detectFormat, sourceBytesFromTransferable, type IfcSourceBytes } from '@ifc-lite/parser';
import { headIsZip } from './sourceBuffers.js';
import { planCacheWrite } from '../cacheTier.js';
import { getGeomWorkerOverride, isMeshOnlyCacheEnabled } from '../../store/constants.js';
import { isGlobalInstancingEnabled } from '../../utils/gpuInstancingConfig.js';
import { resolveOutOfCoreSetting } from '../../utils/outOfCoreConfig.js';
import { CACHE_MAX_SOURCE_SIZE, CACHE_MESH_ONLY_MAX_SIZE, CACHE_SIZE_THRESHOLD } from '../../utils/ifcConfig.js';
import type { GeometryKernelLoad } from './geometryEventSource.js';

/** Smallest file that streams from `File` (when opted in) instead of reading one whole-file buffer. */
export const STREAMING_FILE_OOC_MIN_BYTES = 200 * 1024 * 1024;

/** `WorkerParser.isSupported()` without importing the lazily loaded `@ifc-lite/parser/browser` chunk. */
const parserWorkerAvailable = (): boolean =>
  (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== false;

export interface StreamingFileOocCheck {
  fileSize: number;
  headBuf: ArrayBuffer;
  pointCloudFormat: string | null;
  mergeLayers: boolean;
  kernel: GeometryKernelLoad;
  primary?: boolean;
  /** The server is tried before local geometry: it, not this check, decides whether the file is read. */
  serverFirst?: boolean;
  retry?: boolean;
  readFeatureFlag?: (key: string) => unknown;
  workerCountOverride?: number;
  /**
   * Opt in to streaming. No load passes it yet: a streamed load's sparse pre-pass emits no affinity key, so repeated
   * geometry is not co-located per batch and loses per-batch instancing. On an instancing-heavy model that is fatal
   * (mixed-campus-1M: 31 M -> 98 M triangles, tab killed). Until the sparse stage carries affinity, an out-of-core load
   * reads one whole-file buffer like any other load, and the sharded pre-pass routes its jobs with affinity.
   */
  allowStreaming?: boolean;
}

/**
 * True when a plain `.ifc` file can stream directly from `File` across the
 * parallel shard workers into one shared block-compressed SAB without ever
 * allocating a contiguous whole-file `SharedArrayBuffer` on the main thread.
 */
export function canStreamFileOutOfCore(input: StreamingFileOocCheck): boolean {
  if (input.allowStreaming !== true) return false;
  // A federated add never streams, explicit flag or not; a server-first load reads no ramp before the server answers.
  if (input.primary === false || input.serverFirst) return false;
  if (input.pointCloudFormat || headIsZip(input.headBuf)) return false;
  if (detectFormat(input.headBuf) !== 'ifc') return false;
  if (input.fileSize < STREAMING_FILE_OOC_MIN_BYTES) return false;
  if (!canRunWorkerPool() || !parserWorkerAvailable()) return false;
  if (input.kernel.kind !== 'exact' || input.mergeLayers) return false;
  const fileSizeMB = input.fileSize / (1024 * 1024);
  const plannedWorkers = planLoadWorkerCount(
    fileSizeMB,
    input.workerCountOverride ?? getGeomWorkerOverride(),
    true,
    readOutOfCoreBudgetBytes(input.fileSize) / (1024 * 1024),
  ).count;
  // geometry-parallel.ts gates file-shard scanning on `workers.length >= 2`.
  if (plannedWorkers < 2) return false;
  const cache = input.kernel.cachePlan(planCacheWrite(input.fileSize, {
    meshOnlyEnabled: isMeshOnlyCacheEnabled(),
    minSize: CACHE_SIZE_THRESHOLD,
    maxSourceSize: CACHE_MAX_SOURCE_SIZE,
    maxMeshOnlySize: CACHE_MESH_ONLY_MAX_SIZE,
  }));
  if (cache.shouldCache) return false;
  // PostHog ramps last, so a load these local checks rule out (a cache reopen, a small pool) reads none, as on main.
  // Only a primary load out-of-core ingest is armed for (global, `?perf.ooc`, or the `perf-ooc` ramp on a first
  // attempt) streams; everything else reads the whole file as before.
  const armed = resolveOutOfCoreSetting({ primary: true, retry: input.retry ?? false }, input.readFeatureFlag);
  return armed === true && !isGlobalInstancingEnabled(input.readFeatureFlag);
}

interface DeferredPlacementIdentity {
  promise: Promise<string | undefined>;
  resolve: (value: string | undefined | PromiseLike<string | undefined>) => void;
}

function createDeferredPlacementIdentity(): DeferredPlacementIdentity {
  let settled = false;
  let resolveFn: (value: string | undefined | PromiseLike<string | undefined>) => void = () => {};
  const promise = new Promise<string | undefined>((resolve) => { resolveFn = resolve; });
  return {
    promise,
    resolve(value) { if (!settled) { settled = true; resolveFn(value); } },
  };
}

function safeFallbackIdentity(fallback: () => Promise<string | undefined>): Promise<string | undefined> {
  try {
    return Promise.resolve(fallback()).catch((err) => {
      console.warn('[useIfc] OOC fallback placement identity failed:', err);
      return undefined;
    });
  } catch (err) {
    console.warn('[useIfc] OOC fallback placement identity threw:', err);
    return Promise.resolve(undefined);
  }
}

export interface StreamingFileOocSession {
  readonly active: boolean;
  bindPlacementIdentity(publish: (identity: string) => void, isStale: () => boolean): Promise<string | undefined> | null;
  /** The shared source geometry handed over: compressed blocks, or the SAB a fallback read from the file. */
  getBlockedSource(): SharedSourceBacking | null;
  isParserPending(): boolean;
  onBlockedSource(
    blocked: SharedSourceBacking,
    identity: string | undefined,
    fallbackIdentity: () => Promise<string | undefined>,
    startParser: () => void,
  ): void;
  /** Launch the parser from the direct File when geometry falls off the blocked-source path without calling `onBlockedSource`. */
  onFallbackToDirectFile(
    fallbackIdentity: () => Promise<string | undefined>,
    startParser: () => void,
  ): void;
  /** Resolve deferred identity from File when a server load handles the model instead of local geometry. */
  resolveServerIdentity(fallbackIdentity: () => Promise<string | undefined>): void;
  resolveMainThreadSource(file: File): Promise<ArrayBuffer | IfcSourceBytes>;
  /** Settle a parser that never launched; `release` (at the load's end) also drops the shared source. */
  cleanup(onUnlaunchedParser: () => void, release?: boolean): void;
}

/**
 * Coordinates the deferred placement identity, blocked source handoff, and
 * parser-launch lifecycle for a `streamingFileOoc` load, ensuring abort/stale
 * exits cleanly resolve the identity promise and settle the geometry handle.
 */
export function createStreamingFileOocSession(active: boolean): StreamingFileOocSession {
  const deferred = active ? createDeferredPlacementIdentity() : null;
  let blockedSource: SharedSourceBacking | null = null;
  let parserLaunchPending = active;
  return {
    active,
    bindPlacementIdentity(publish, isStale) {
      if (!deferred) return null;
      return deferred.promise.then((identity) => {
        if (!identity || isStale()) return undefined;
        publish(identity);
        return identity;
      });
    },
    getBlockedSource: () => blockedSource,
    isParserPending: () => parserLaunchPending,
    onBlockedSource(blocked, identity, fallbackIdentity, startParser) {
      if (!parserLaunchPending) return;
      parserLaunchPending = false;
      blockedSource = blocked;
      deferred?.resolve(identity ?? safeFallbackIdentity(fallbackIdentity));
      startParser();
    },
    onFallbackToDirectFile(fallbackIdentity, startParser) {
      if (!parserLaunchPending) return;
      parserLaunchPending = false;
      deferred?.resolve(safeFallbackIdentity(fallbackIdentity));
      startParser();
    },
    resolveServerIdentity(fallbackIdentity) {
      if (!parserLaunchPending) return;
      parserLaunchPending = false;
      deferred?.resolve(safeFallbackIdentity(fallbackIdentity));
    },
    async resolveMainThreadSource(file) {
      if (blockedSource instanceof SharedArrayBuffer) return new Uint8Array(blockedSource).slice().buffer; // main thread: never a SAB (#7632)
      return blockedSource ? sourceBytesFromTransferable(blockedSource) : file.arrayBuffer();
    },
    cleanup(onUnlaunchedParser, release = false) {
      deferred?.resolve(undefined);
      if (release) blockedSource = null; // #2183: a surviving closure must not pin the compressed source
      if (parserLaunchPending) {
        parserLaunchPending = false;
        onUnlaunchedParser();
      }
    },
  };
}
