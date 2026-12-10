/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread client for the IDS validation worker.
 *
 * Spawns the worker per run (validation is infrequent and the worker
 * re-parses the model, so a long-lived instance would only pin memory),
 * streams progress back to the caller, and resolves with the report.
 * The caller falls back to in-process validation when `isSupported()`
 * is false or the worker rejects.
 */

import type {
  IDSDocument,
  IDSValidationReport,
  ValidationProgress,
  SupportedLocale,
} from '@ifc-lite/ids';
import type { IfcSourceTransfer } from '@ifc-lite/parser';

import type {
  PropertyOverlaySnapshot,
  EntityVisibilitySnapshot,
} from '@/lib/ids/property-overlay-snapshot';

import type {
  IdsWorkerRequest,
  IdsWorkerResponse,
} from '@/workers/idsValidation.worker';
import { oneShotWorkerRun } from '@/lib/workers/one-shot-worker';

export function idsWorkerSupported(): boolean {
  return typeof Worker !== 'undefined';
}

export interface RunInWorkerArgs {
  /** Raw IFC/STEP bytes from the loaded model's data store. */
  /**
   * The source as an envelope rather than bytes (#2183).
   *
   * A resident source's envelope carries its underlying view, and a
   * SharedArrayBuffer survives structured clone by reference, so on the paths
   * that matter this is the same zero-copy handoff it always was.
   *
   * For a NON-shared buffer this is a simplification rather than a saving:
   * structured clone serializes on the sending thread, so the main thread pays
   * an O(N) write either way. It drops the explicit `slice()`, not the copy.
   *
   * A compressed source crosses as its blocks, so the worker inflates on its
   * own thread. Materializing on this one would allocate the whole file on the
   * render thread, which is the allocation #2183 exists to remove.
   */
  source: IfcSourceTransfer;
  document: IDSDocument;
  schemaVersion: string;
  modelId: string;
  locale: SupportedLocale;
  includePassingEntities: boolean;
  entityIds?: readonly number[];
  /**
   * The model's pending property edits as plain, clonable data (#3946).
   *
   * The worker validates the RE-PARSED source bytes, which do not carry
   * in-memory corrections, so without this a model with edits pending had
   * to be validated on the main thread instead. Snapshotting is
   * O(pending edits); a model with none passes `undefined` and takes the
   * unchanged no-overlay path.
   */
  propertyOverlay?: PropertyOverlaySnapshot;
  /**
   * The model's pending tombstones and surviving overlay-created entity
   * ids, as plain clonable data (#5184) — see `IdsWorkerRequest`'s own
   * field doc in the worker for why the worker needs this separately from
   * `propertyOverlay`.
   */
  entityVisibility?: EntityVisibilitySnapshot;
  onProgress?: (progress: ValidationProgress) => void;
  signal?: AbortSignal;
}

/**
 * Hand the model bytes + parsed IDS document to the worker and resolve
 * with the validation report. The source crosses as an envelope (#2183); a
 * SharedArrayBuffer-backed source is
 * shared zero-copy; a plain ArrayBuffer is copied and transferred so
 * the main-thread store is never detached.
 */
export function runValidationInWorker(
  args: RunInWorkerArgs
): Promise<IDSValidationReport> {
  const id = Date.now();
  return oneShotWorkerRun<Worker, IdsWorkerResponse, IDSValidationReport>({
    createWorker: () => new Worker(new URL('../../workers/idsValidation.worker.ts', import.meta.url), { type: 'module' }),
    signal: args.signal,
    createAbortError: () => args.signal?.reason ?? new DOMException('Validation cancelled', 'AbortError'),
    createStartError: (err) => new Error(`Failed to spawn IDS worker: ${err instanceof Error ? err.message : String(err)}`),
    createCrashError: (event) => new Error(event.message || 'IDS worker crashed'),
    createMessageError: () => new Error('IDS worker message deserialization failed'),
    onMessage: (msg, { resolve, reject }) => {
      if (!msg || msg.id !== id) return;
      switch (msg.type) {
        case 'progress':
          args.onProgress?.(msg.progress);
          return;
        case 'complete':
          resolve(msg.report);
          return;
        case 'error':
          reject(new Error(msg.message));
      }
    },
    post: (worker) => {
      const request: IdsWorkerRequest = {
        type: 'validate',
        id,
        source: args.source,
        document: args.document,
        schemaVersion: args.schemaVersion,
        modelId: args.modelId,
        locale: args.locale,
        includePassingEntities: args.includePassingEntities,
        entityIds: args.entityIds,
        propertyOverlay: args.propertyOverlay,
        entityVisibility: args.entityVisibility,
      };
      worker.postMessage(request);
    },
  });
}
