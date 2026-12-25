/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How ONE `loadFile` call reports a failure. Every failure the user sees goes
 * through `loadFailureReporter` (#5618): the error card, its Retry fixed to
 * this call, and the load's own `onLoadError` (#9497), so a caller such as a
 * federated `addModel` learns THIS load's reason even after another load has
 * rewritten the store's global `error`. A retained-kernel refusal reports
 * itself before any work; `settleKernelRefusal` forwards its message the same way.
 */

import { useViewerStore } from '@/store';
import { instancedShardsSince } from '@/store/instancedShardModels';
import { showLoadError as reportLoadError } from '@/lib/analytics';
import { classifyLoadError } from '@/lib/load-errors';
import { formatLoadError } from '@/lib/load-error-message';
import { surfaceStaleDeployment } from '@/lib/missing-file';
import { isStaleDeploymentLoadFailure, noteStaleDeploymentLoadFailure } from '@/lib/reload-resume';
import { instancedShardRevision } from '@/store/instancedShardModels';
import { getUnboundedStreamingModel, UNBOUNDED_FEDERATION_REASON } from '@/store/unboundedStreaming';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';

/** The card says why the open streamed model failed. An add beside it is refused, and leaves that message and its Retry in place (#14726). */
export function streamedFailureShown(): boolean {
  const { models, error } = useViewerStore.getState();
  return error !== null && getUnboundedStreamingModel(models)?.loadError === error;
}

/** Failures that clearing the stored models may end (#14851). */
const STORAGE_FULL: ReadonlySet<string> = new Set(['unbounded_storage_full', 'unbounded_storage_too_small']);

/**
 * Show `message` as this load's failure; `retry` defaults to re-running this
 * load. A browser without WebAssembly SIMD (#10784) gets the translated
 * explanation and no Retry, since it fails the same way. That holds also when a
 * format branch passed the raw engine text under its own code.
 */
export type LoadFailureReporter = (message: string, code: string, retry?: (() => void) | null) => void;

export function loadFailureReporter(
  /** The source to offer with an error report; absent when there are no bytes here (a processed model). */
  file: File | undefined,
  activity: { fail(message: string): string },
  retryThisLoad: (() => void) | null,
  onLoadError: ((message: string) => void) | undefined,
  /** Surroundings report in their own panel: the card would say the model failed while it is open (#14702). */
  surroundings = false,
): LoadFailureReporter {
  return (message, code, retry = retryThisLoad) => {
    const rawSimd = code !== 'wasm_simd_unsupported' && classifyLoadError(message) === 'wasm_simd_unsupported';
    const noSimd = rawSimd || code === 'wasm_simd_unsupported';
    const shown = activity.fail(rawSimd ? formatLoadError(message) : message);
    if (surroundings) { onLoadError?.(shown); return; }
    if (code === 'unbounded_federation_unsupported' && streamedFailureShown()) {
      onLoadError?.(shown);
      toast.error(translate(UNBOUNDED_FEDERATION_REASON));
      return;
    }
    reportLoadFailure(shown, noSimd ? 'wasm_simd_unsupported' : code, noSimd ? null : retry, onLoadError, file);
  };
}

/** Present a load failure without requiring a load activity or local source file. */
export function reportLoadFailure(
  message: string,
  code: string,
  retry: (() => void) | null,
  onLoadError: ((message: string) => void) | undefined,
  file?: File,
): void {
  onLoadError?.(message);
  const { setError, setLastLoadRetry } = useViewerStore.getState();
  reportLoadError(setError, setLastLoadRetry, message, code, retry, file);
  if (STORAGE_FULL.has(code)) useViewerStore.setState(({ loadErrorSeq }) => ({ storageFullErrorSeq: loadErrorSeq }));
}

/**
 * End a failed load with the reload notice when one applies, and with `showCard` otherwise.
 * `resumable` is the file to reopen after that reload; a composition has none and gets the card.
 * False when the load was replaced during the check (#14702): it has nothing more to report.
 */
export async function announceOrShowFailure(
  err: unknown, resumable: File | undefined, isStale: () => boolean, showCard: () => void,
): Promise<boolean> {
  const announced = await surfaceStaleDeployment(err);
  if (isStale()) return false;
  if (announced && resumable) noteStaleDeploymentLoadFailure(resumable);
  else showCard();
  return true;
}

/** Wait out a kernel refusal (already on the error card) and hand its message, if any, to `onLoadError`. */
export async function settleKernelRefusal(
  refused: Promise<string | null>,
  onLoadError: ((message: string) => void) | undefined,
): Promise<void> {
  const refusal = await refused;
  if (refusal) onLoadError?.(refusal);
}

/**
 * A primary load of `file` registers a placeholder model before it knows the
 * file is loadable. When the load fails having published nothing (no geometry,
 * no data store, no instanced shards), that row is a phantom: an "IFC Model"
 * with 0 entities. Drop it; the error card already carries the refusal, and a
 * size prompt the user declined needs none (`loadError: 'declined'`). Kept:
 * a stale-deployment failure (reload-resume reopens it), a cancel (callers
 * read `loadError: 'cancelled'` to tell it from a failure) and a processed
 * model, which has no `sourceFile` and whose host start view reads the record.
 * A composed IFCX load has no `sourceFile` either (#12217): its placeholder is
 * matched by id, since its load did start from `file`.
 *
 * Call as the load starts: shards are counted from then, since a model id can
 * be reused and the shard registry remembers every id that ever had shards.
 * Those of a stored scene that was withdrawn do not count.
 */
export function failedPlaceholderDiscard(modelId: string): (file: File | undefined, placeholderFile?: File) => void {
  const shardsAtStart = instancedShardRevision(modelId);
  return (file, placeholderFile = file) => {
    const state = useViewerStore.getState();
    const model = state.models.get(modelId);
    const ownsRow = model !== undefined && (placeholderFile !== file ? model.sourceFile === placeholderFile : (model.sourceFile ?? file) === file);
    if (!file || !ownsRow || model.loadState !== 'error') return;
    if (model.geometryResult || model.ifcDataStore || instancedShardsSince(modelId, shardsAtStart)) return;
    if (model.loadError === 'cancelled' || (model.sourceFile && isStaleDeploymentLoadFailure(file))) return; // reload-resume reopens only a model with its own file
    state.removeModel(modelId);
  };
}
