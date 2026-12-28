/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tiny eager bridge connecting `useIfcLoader` to the lazy `opfsReopen` chunk.
 *
 * Preloaded at idle boot by `warmOpfsCache()` so re-opening a previously
 * visited model runs synchronously with zero dynamic-import stall, while
 * keeping the entire OPFS cache subsystem out of the eager JS bundle.
 */

import type { GeometryResult, TessellationQuality } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { LoadTarget } from './useIfcLoader.js';
import type { ServedCacheHit } from './ingest/cacheRevalidation.js';
import { readPerfFlag } from '../lib/perf/flags.js';

export interface OpfsFastReopenLoadOptions {
  tierOverride?: TessellationQuality;
  ifcxOverlays?: unknown[];
  isResourceRetry?: boolean;
}

export interface OpfsFastReopenHookParams {
  file: File;
  target: LoadTarget;
  modelId: string;
  fileSizeMB: number;
  options?: OpfsFastReopenLoadOptions;
  totalStartTime: number;
  wasHidden: () => boolean;
  isResourceRetryLoad: boolean;
  isStale: () => boolean;
  trace: LoadTrace;
  preflightReplacement: () => boolean | Promise<boolean>;
  keepStoredCopy?: () => void;
  beginLoad: (skipPickStart?: boolean) => void;
  setProgress: (p: { phase: string; percent: number } | null) => void;
  setGeometryResult: (g: GeometryResult | null) => void;
  updateModel: (id: string, patch: { sourceFingerprint?: string }) => void;
  finalizeModel: (
    dataStore: IfcDataStore | null,
    geometryResult: GeometryResult | null,
    schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5',
    patch: {
      loadState: 'complete';
      cacheState: 'hit';
      loadPath: 'cache';
      tessellationTier?: TessellationQuality;
      skipSmallCuts?: boolean;
      publishIf?: () => boolean;
      publishWith?: (publish: () => void) => void;
      maxExpressId?: number;
    },
    instancedShards?: ArrayBuffer[],
  ) => Promise<void>;
  settleLoadUi: (progress?: { phase: string; percent: number } | null) => void;
  revalidateServedCacheHit: (params: ServedCacheHit) => Promise<void>;
  watchLoadSupersession: (kind: 'any') => { signal: AbortSignal; stop(): void };
}

export type OpfsFastReopenHandler = (params: OpfsFastReopenHookParams) => Promise<'served' | 'stale' | 'miss'>;

let handler: OpfsFastReopenHandler | null = null;

export function registerOpfsFastReopen(fn: OpfsFastReopenHandler | null): void {
  handler = fn;
}

export function getOpfsFastReopen(): OpfsFastReopenHandler | null {
  return handler;
}

/** True unless `?perf.opfsCache=0` explicitly disables the OPFS instant-reopen tier. */
export function isOpfsCacheEnabled(): boolean {
  const raw = readPerfFlag('opfsCache');
  if (raw === undefined || raw === null) return true;
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    return norm !== '0' && norm !== 'false' && norm !== 'off';
  }
  return raw !== 0 && raw !== false;
}
