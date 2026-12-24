/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storage failures of a streamed model that the user can act on (#14704).
 *
 * Without persistent storage the browser may drop the site's files at any time: when the disk is nearly full, or when
 * the user clears the site data. Chrome then lets the files that are open be read and written, but new ones fail with
 * `NotFoundError`; in a private window the open ones fail with `InvalidStateError`.
 */

import type { UnboundedStorageFailureReason } from './opfs-quota-guard.js';

const LOST = new Set(['NotFoundError', 'InvalidStateError', 'NotReadableError', 'UnknownError']);

/** A stored file is shorter than what was written to it. */
export function shortRead(what: string, got: number, wanted: number): Error {
  return Object.assign(new Error(`${what} (${got}/${wanted})`), { name: 'NotReadableError' });
}

/**
 * A write that took less than it was given: the disk is full. With a count that cannot be one, such as Chromium's
 * -4 for a file that is gone, the file is lost.
 */
export function shortWrite(what: string, written: number, wanted: number): Error {
  const name = written >= 0 && written < wanted ? 'QuotaExceededError' : 'NotReadableError';
  return Object.assign(new Error(`${what} (${written}/${wanted})`), { name });
}

/** The browser no longer has the file, or can no longer read it. */
export function isLostStorageError(error: unknown): boolean {
  return LOST.has((error as { name?: string } | null)?.name ?? '');
}

/** A failed request to the storage worker, with the name of the browser's error. */
export class OpfsRequestError extends Error {
  constructor(message: string, readonly request: string, name = 'Error') {
    super(message);
    this.name = name;
  }

  /** The stored files cannot be read. A failed write alone does not count: what it would have saved is on screen. */
  get storageLost(): boolean { return this.request !== 'writeCachedTile' && isLostStorageError(this); }
}

/** The storage worker gives no sign of life any more. */
export class OpfsSilenceError extends OpfsRequestError {
  constructor(seconds: number) { super(`The OPFS worker has not answered for ${seconds} s`, 'worker', 'TimeoutError'); }
  override get storageLost(): boolean { return true; }
}

/**
 * The script of a worker, or one that it imports, could not be loaded. Worded as the engine words it for its own
 * workers, so that the viewer's one rule for its missing files applies (`isStaleDeploymentError`, #14702).
 */
export class MissingWorkerScriptError extends Error {
  constructor(worker: string) {
    super(`${worker} failed: worker script failed to load (possibly a stale deployment)`);
    this.name = 'MissingWorkerScriptError';
  }
}

/** Why a worker stopped. A browser fires a plain event for a missing script, and one with a `message` for code that failed. */
export function workerFailure(event: Event, worker: string): Error {
  return 'message' in event ? new Error(String(event.message || `${worker} failed`)) : new MissingWorkerScriptError(worker);
}

function requestError(error: unknown): OpfsRequestError | undefined {
  // The scan driver adds a failed rollback to the error that caused it.
  const cause: unknown = error instanceof AggregateError ? error.errors[0] : error;
  return cause instanceof OpfsRequestError ? cause : undefined;
}

export function isStorageLost(error: unknown): boolean {
  return requestError(error)?.storageLost ?? false;
}

/** Which message and code a failure of a running session gets, or none when it is not about storage. */
export function storageFailure(error: unknown) {
  if (isStorageLost(error)) return { key: 'unboundedStreaming.error.storageLost', code: 'unbounded_storage_lost' } as const;
  if (requestError(error)?.name === 'QuotaExceededError') return { key: 'unboundedStreaming.error.storageFull', code: 'unbounded_storage_full' } as const;
  return undefined;
}

/** The same for a load refused before it starts, when no file can be lost yet. What the browser cannot do at all is not worth a retry. */
export function storageRefusal(reason: UnboundedStorageFailureReason) {
  switch (reason) {
    case 'quota-unavailable': case 'storage-failed':
      return { key: 'unboundedStreaming.error.storageCheckFailed', code: 'unbounded_storage_check_failed', retry: true } as const;
    case 'storage-full':
      return { key: 'unboundedStreaming.error.storageFull', code: 'unbounded_storage_full', retry: true } as const;
    case 'insufficient-disk-quota': case 'private-browsing-or-tiny-quota':
      return { key: 'unboundedStreaming.error.storageTooSmall', code: 'unbounded_storage_too_small', retry: true } as const;
    case 'opfs-unsupported': case 'sync-access-unsupported':
      return { key: 'unboundedStreaming.error.storageUnsupported', code: 'unbounded_storage_unsupported', retry: false } as const;
  }
}
