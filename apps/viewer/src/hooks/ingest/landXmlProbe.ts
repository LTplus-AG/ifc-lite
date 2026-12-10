/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LandXmlSourceBuffer } from './landXmlIngest.js';
import type { LandXmlAlignmentInspectionResult, LandXmlAlignmentProbeResult } from './landXmlAlignmentWasm.js';
import { oneShotWorkerRun } from '@/lib/workers/one-shot-worker';

export interface LandXmlAlignmentProbeRequest {
  alignmentSourceId: string;
  mode: 'distance' | 'station';
  value: number;
  offsetRight: number;
}

export interface LandXmlAlignmentProbeResponse {
  probes: LandXmlAlignmentProbeResult[];
  inspection: LandXmlAlignmentInspectionResult;
}

type ProbeWorkerResponse =
  | { ok: true; probes: LandXmlAlignmentProbeResult[]; inspection: LandXmlAlignmentInspectionResult }
  | { ok: false; error: string };

/**
 * Run source reparsing and displayed-station expansion off the UI thread.
 * Terminating this per-request worker makes an abandoned probe cancellable even
 * while synchronous WASM is executing.
 */
export function probeLandXmlAlignmentInWorker(
  buffer: LandXmlSourceBuffer,
  request: LandXmlAlignmentProbeRequest,
  signal: AbortSignal,
): Promise<LandXmlAlignmentProbeResponse> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new Error('LandXML alignment probing requires a worker-capable browser.'));
  }
  const transferable = typeof SharedArrayBuffer === 'undefined' || !(buffer instanceof SharedArrayBuffer);
  return oneShotWorkerRun<Worker, ProbeWorkerResponse, LandXmlAlignmentProbeResponse>({
    createWorker: () => new Worker(new URL('./landXmlProbe.worker.ts', import.meta.url), { type: 'module' }),
    signal,
    createAbortError: () => new Error('LandXML alignment probe cancelled'),
    createStartError: (cause) => cause,
    createCrashError: (event) => new Error(event.message || 'LandXML alignment probe worker failed'),
    createPostError: (cause) => cause,
    onMessage: (data, { resolve, reject }) => {
      if (data.ok) resolve({ probes: data.probes, inspection: data.inspection });
      else reject(new Error(data.error));
    },
    post: (worker) => worker.postMessage({ buffer, ...request }, transferable ? [buffer] : []),
  });
}
