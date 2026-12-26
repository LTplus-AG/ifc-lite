/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve } from '@/i18n/registry';
import { getLocale, formatLocaleNumber, localeCount } from '@/i18n';
import type { CaptureFailureCode } from '@/lib/analytics-capture-events';
import { captureValidationRefusal } from '@/lib/capture-validation-refusals';
import type { LoadPhase } from '@/lib/file-opening-text';
import { shownRefusal, type Refusal } from '@/lib/refusal';
import {
  formatGaussianFailure, GAUSSIAN_DECODE_FAILURE, GAUSSIAN_FAILURE, GaussianFailure,
  type GaussianCoreFailureCode, type GaussianDecodeFailureCode, type GaussianFailureCode, type GaussianFailureParams,
} from './gaussianFailure.js';
import { GLTF_SPLAT_FAILURE, GltfSplatError, type GltfSplatFailureCode, type GltfSplatFailureParams } from './gaussianGltfFailure.js';
import { GAUSSIAN_LAUNCH_LIMITS, type GaussianLimitBreach } from './gaussianLaunchLimits.js';

/** A capture refused before decoding: the user's translated reason and its fixed diagnostic id. */
export interface CaptureRefusal {
  message: string;
  code: CaptureFailureCode;
}

export type CaptureRefusalReason =
  | { kind: 'disabled' }
  | { kind: 'webgpu' }
  | { kind: 'renderer'; state: 'initializing' | 'lost' | 'disposed' | 'blocked' }
  | { kind: 'limit'; breach: GaussianLimitBreach }
  | { kind: 'scene'; total: number; limit: number };

export type GaussianLoadPhaseKey = 'decodingSplat' | 'decodingPly' | 'decodingGltf' | 'uploading';

const number = (value: number) => formatLocaleNumber(getLocale(), value);
const megabytes = (bytes: number) => formatLocaleNumber(getLocale(), bytes / 1_000_000,
  { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 });

/** Progress phase for Gaussian capture loading, kept in the lazy capture catalogue (#14777). */
export function gaussianLoadPhase(key: GaussianLoadPhaseKey): LoadPhase {
  const { reason, message } = captureValidationRefusal(`gaussian.${key}`);
  return { phase: reason, message };
}

/** Resolved in the active locale at refusal time; the code never depends on it. */
export function captureRefusal(reason: CaptureRefusalReason): CaptureRefusal {
  switch (reason.kind) {
    case 'disabled': return { message: resolve('gaussianCapture.error.disabled'), code: 'gaussian_disabled' };
    case 'webgpu': return { message: resolve('gaussianCapture.error.webgpu'), code: 'gaussian_webgpu_unavailable' };
    case 'renderer': return {
      message: resolve(reason.state === 'lost' ? 'gaussianCapture.error.deviceLost'
        : reason.state === 'initializing' ? 'gaussianCapture.error.rendererNotStarted' : 'gaussianCapture.error.rendererUnavailable'),
      code: `gaussian_renderer_${reason.state}`,
    };
    case 'scene': return {
      message: resolve('gaussianCapture.error.sceneSplats', { total: number(reason.total), limit: number(reason.limit) }),
      code: 'gaussian_limit_scene_splats',
    };
    case 'limit': {
      const { breach } = reason;
      switch (breach.limit) {
        case 'capture-bytes': return {
          message: resolve('gaussianCapture.error.captureBytes', { size: megabytes(breach.bytes), limit: megabytes(GAUSSIAN_LAUNCH_LIMITS.maxCaptureBytes) }),
          code: 'gaussian_limit_capture_bytes',
        };
        case 'capture-splats': return {
          message: resolve('gaussianCapture.error.captureSplats', { count: number(breach.count), limit: number(GAUSSIAN_LAUNCH_LIMITS.maxSceneSplats) }),
          code: 'gaussian_limit_capture_splats',
        };
        case 'sh-degree': return {
          message: resolve('gaussianCapture.error.shDegree', { degree: number(breach.degree), limit: number(GAUSSIAN_LAUNCH_LIMITS.maxShDegree) }),
          code: 'gaussian_limit_sh_degree',
        };
      }
    }
  }
}

const GROUPED_GLTF_NUMBERS = new Set(['declared', 'size', 'expected', 'row', 'index', 'degree']);

function formatGltfParams(
  code: GltfSplatFailureCode,
  params?: GltfSplatFailureParams,
): Readonly<Record<string, string | number | Refusal>> | undefined {
  if (!params) return undefined;
  const locale = getLocale();
  const out: Record<string, string | number | Refusal> = {};
  for (const [key, value] of Object.entries(params)) {
    if (key === 'valueType' && typeof value === 'string') {
      out.value = captureValidationRefusal('gltf.valueOfType', { type: value });
    } else if (key === 'count' && typeof value === 'number') {
      Object.assign(out, localeCount(locale, value));
    } else if (typeof value === 'number' && GROUPED_GLTF_NUMBERS.has(key)) {
      out[key] = formatLocaleNumber(locale, value);
    } else {
      out[key] = value;
    }
  }
  if ((code === 'headerTooLarge' || code === 'headerBeforeJson') && typeof params.declared === 'number') {
    out.count = params.declared;
  }
  return out;
}

/** What was wrong with the file: its code in the user's language, else the decoder's or renderer's own words. */
export function captureFailureText(
  reason: string,
  code?: GaussianFailureCode,
  gltfCode?: GltfSplatFailureCode,
  params?: GaussianFailureParams | GltfSplatFailureParams,
): string {
  if (gltfCode && Object.hasOwn(GLTF_SPLAT_FAILURE, gltfCode)) {
    return shownRefusal(captureValidationRefusal(`gltf.${gltfCode}`, formatGltfParams(gltfCode, params)));
  }
  if (!code) return reason;
  if (Object.hasOwn(GAUSSIAN_FAILURE, code)) {
    return shownRefusal({
      reason: formatGaussianFailure(code, params),
      message: { labelKey: `featureRefusal.gaussian.${code as GaussianCoreFailureCode}` },
    });
  }
  if (Object.hasOwn(GAUSSIAN_DECODE_FAILURE, code)) {
    return shownRefusal(captureValidationRefusal(`gaussian.${code as GaussianDecodeFailureCode}`, params));
  }
  return reason;
}

/** A failure after decoding started. */
export function captureLoadFailure(error: unknown): string {
  const reason = error instanceof GaussianFailure
    ? captureFailureText(error.message, error.code, undefined, error.params)
    : error instanceof GltfSplatError
      ? captureFailureText(error.message, undefined, error.code, error.params)
      : captureFailureText(error instanceof Error ? error.message : String(error));
  return resolve('gaussianCapture.error.loadFailed', { reason });
}
