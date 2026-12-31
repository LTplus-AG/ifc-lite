/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Humanisation of model-load failures: the user-facing half of
 * ./load-errors.ts.
 *
 * Split out from it so the classifier stays under the ~400-line module rule.
 * The two halves have different audiences and different blast radii — the
 * classifier feeds analytics grouping and the severity/drop decisions in
 * ./analytics-scrub.ts, this file only ever produces a toast string — so the
 * diff that changes matching semantics is worth being able to read on its own.
 */

import { WASM_SOURCE_BYTE_LIMIT, WasmSourceSizeError } from '@ifc-lite/parser';
import { resolve as translate } from '../i18n/registry.js';
import { fileOpeningRefusal, fileOpeningText } from './file-opening-text.js';
import { RefusalError, shownRefusal } from './refusal.js';
import { ifcxIntakeReason } from './invalid-input-errors.js';

import { isDamagedArchiveError } from './invalid-archive-errors.js';
import { isStaleDeploymentError } from './stale-deployment.js';
import {
  classifyLoadError,
  messageOf,
  WASM_RUNTIME_UNRECOVERABLE_MARKER,
} from './load-errors.js';

/**
 * Produce a user-facing message for a load failure. Known failure modes get
 * actionable guidance; everything else falls back to the raw error text so we
 * never hide useful detail.
 *
 * @param fileName Optional file name to attribute the failure to.
 * @param context  The capture site's `context`, where the caller has one. Only
 *   one WebKit wording depends on it (see `isFileNotFoundMessage` in
 *   ./file-not-found-errors.ts); omitting it costs that string its guidance and nothing
 *   else. A caller that is NOT a model load should omit it rather than invent
 *   one, because that is precisely the case the gate exists to exclude.
 */
export function formatLoadError(err: unknown, fileName?: string, context?: unknown): string {
  if (err instanceof WasmSourceSizeError) {
    return translate('viewportLighting.container.loadErrorCard.sourceTooLarge', { limit: `${WASM_SOURCE_BYTE_LIMIT / (1024 ** 3)} GiB` });
  }
  // No advice to reload: that helps only when a newer version is live, which its own notice says (#14702).
  if (isStaleDeploymentError(err)) return translate('viewerShell.missingFile.message');
  if (err instanceof RefusalError && err.refusal.message) return shownRefusal(err.refusal);
  const kind = classifyLoadError(err, context);
  const subject = fileName ? `"${fileName}"` : 'the model';
  const params = { subject: fileName ? `"${fileName}"` : fileOpeningRefusal('theModel') };
  switch (kind) {
    case 'wasm_engine_load':
    case 'chunk_load_failed':
      return translate('viewerShell.missingFile.message');
    case 'wasm_simd_unsupported':
      return translate('viewportLighting.container.loadErrorCard.wasmSimdUnsupported');
    case 'out_of_memory':
      return fileOpeningText('error.outOfMemory', params);
    case 'geometry_worker_crash':
      return fileOpeningText('error.workerCrash', params);
    case 'geometry_stream_stalled':
      return fileOpeningText('error.stalled', params);
    case 'invalid_input': {
      const invalid = translate('viewportLighting.container.loadErrorCard.invalidInput');
      const reason = ifcxIntakeReason(messageOf(err));
      return reason ? `${invalid} IFCX: ${reason}.` : invalid;
    }
    case 'invalid_archive':
      if (isDamagedArchiveError(messageOf(err))) {
        return (
          `Couldn't open ${subject}: the .ifcZIP archive is damaged, so the model in it can't be trusted. ` +
          `Copy or download the file again, or ask for a new export.`
        );
      }
      return (
        `Couldn't open ${subject} as an .ifcZIP archive. ` +
        `It must contain exactly one .ifc/.ifcxml model within the extraction size limit. ` +
        `Extract and open a single model directly, or export a smaller model and create a new archive.`
      );
    case 'file_unreadable':
      return fileOpeningText('error.unreadable', params);
    case 'wasm_runtime_crashed':
      // Two sub-cases, and the difference matters to the user: a trap taken by
      // one operation costs only that operation (the engine rebuilds itself on
      // the next one), while a trap taken while the engine was starting cannot
      // be undone without a new document. Never show the raw engine text here —
      // the reported occurrence put an internal sentence about "recreating the
      // worker process" in front of a user (#1898).
      return messageOf(err).includes(WASM_RUNTIME_UNRECOVERABLE_MARKER)
        ? fileOpeningText('error.engineGone')
        : fileOpeningText('error.engineCrash', params);
    case 'cancelled':
      return fileOpeningText('error.cancelled', params);
    case 'network_unavailable':
      return fileOpeningText('error.network', params);
    default:
      return fileOpeningText('error.failed', { ...params, reason: messageOf(err) });
  }
}
