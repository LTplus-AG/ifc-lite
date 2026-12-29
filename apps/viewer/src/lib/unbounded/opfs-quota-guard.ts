/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Upfront OPFS `FileSystemSyncAccessHandle` and estimated origin storage quota
 * check before streaming multi-gigabyte local IFC files.
 *
 * Refuses private/Incognito tiny-quota contexts, missing sync-access handles,
 * and low-quota environments with an actionable error before starting a scan.
 * Because `navigator.storage.estimate()` reports an origin quota estimate
 * rather than guaranteed free disk space, callers must still handle write
 * errors (`QuotaExceededError`) during streaming.
 *
 * Persistent storage is asked for, never required (#14704): Chrome refuses it to every site the user has not visited
 * often, with the same quota in a normal and a private window, so a refusal says nothing about either.
 */

import { WASM_SOURCE_BYTE_LIMIT } from '@ifc-lite/parser';
import { MissingWorkerScriptError } from './opfs-storage-error.js';

export type UnboundedStorageFailureReason =
  | 'opfs-unsupported'
  | 'sync-access-unsupported'
  | 'storage-failed'
  | 'storage-full'
  | 'already-open'
  | 'quota-unavailable'
  | 'private-browsing-or-tiny-quota'
  | 'insufficient-disk-quota';

export interface UnboundedStorageCheckResult {
  supported: boolean;
  reason?: UnboundedStorageFailureReason;
  message?: string;
  requiredBytes: number;
  availableBytes: number | null;
  quotaBytes: number | null;
  usageBytes: number | null;
}

export interface StorageProbeEnv {
  hasOpfsDirectory: () => boolean;
  estimateStorage: () => Promise<{ quota?: number; usage?: number } | null>;
  probeSyncAccessHandle?: () => Promise<boolean>;
}

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** Minimum headroom needed for OPFS block/rel SSTs, transient sort runs, and initial tile ring. */
const MIN_REQUIRED_OPFS_BYTES = 512 * MIB;
/** Cap required estimate at 8 GiB (verified <= 6.4 GiB peak disk at 100 GiB IFC). */
const MAX_REQUIRED_OPFS_BYTES = 8 * GIB;
/** Chromium Incognito RAM-backed OPFS typically reports a tiny quota (< 512 MiB). */
const SUSPECTED_INCOGNITO_QUOTA_BYTES = 512 * MIB;
const PROBE_FILE_NAME = '__ifc_lite_sync_probe__';
const SYNC_PROBE_TIMEOUT_MS = 3_000;
/** As long as each step of the first test of the storage may take. */
const ESTIMATE_TIMEOUT_MS = 30_000;

/**
 * Estimate required origin OPFS headroom for streaming an IFC file of `fileBytes`.
 * Keeps a ~8% budget for SST index runs + tile cache, clamped to `[512 MiB, 8 GiB]`.
 */
export function estimateRequiredOpfsBytes(fileBytes: number): number {
  if (!Number.isFinite(fileBytes) || fileBytes <= 0) return MIN_REQUIRED_OPFS_BYTES;
  const scaled = Math.ceil(fileBytes * 0.08);
  return Math.max(MIN_REQUIRED_OPFS_BYTES, Math.min(MAX_REQUIRED_OPFS_BYTES, scaled));
}

export function formatSize(bytes: number): string {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(2)} GiB`;
  return `${Math.round(bytes / MIB)} MiB`;
}

async function probeSyncAccessHandleDirect(): Promise<boolean> {
  type SyncHandleCapable = FileSystemFileHandle & {
    createSyncAccessHandle?: () => Promise<{ close(): void }>;
  };
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
    return false;
  }
  const root = await navigator.storage.getDirectory();
  const fh = await root.getFileHandle(PROBE_FILE_NAME, { create: true }) as SyncHandleCapable;
  if (typeof fh.createSyncAccessHandle !== 'function') return false;
  let handle: { close(): void } | null = null;
  try {
    handle = await fh.createSyncAccessHandle();
    return true;
  } finally {
    try { handle?.close(); } catch { /* swallow-ok: probe handle cleanup */ }
    await root.removeEntry(PROBE_FILE_NAME).catch(() => { /* swallow-ok: probe file cleanup */ });
  }
}

async function probeSyncAccessHandleViaWorker(): Promise<boolean> {
  if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
    return false;
  }
  const src = `self.onmessage = async () => {
    let h = null, root = null;
    try {
      root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(${JSON.stringify(PROBE_FILE_NAME)}, { create: true });
      if (typeof fh.createSyncAccessHandle !== 'function') { self.postMessage(false); return; }
      h = await fh.createSyncAccessHandle();
      self.postMessage(true);
    } catch { self.postMessage(false); }
    finally {
      try { h && h.close(); } catch {}
      try { root && await root.removeEntry(${JSON.stringify(PROBE_FILE_NAME)}); } catch {}
    }
  };`;
  let url = '';
  let worker: Worker | null = null;
  try {
    url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    worker = new Worker(url);
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), SYNC_PROBE_TIMEOUT_MS);
      worker!.onmessage = (ev: MessageEvent) => { clearTimeout(timer); resolve(ev.data === true); };
      worker!.onerror = () => { clearTimeout(timer); resolve(false); };
      worker!.postMessage(null);
    });
  } catch {
    // swallow-ok: blocked Worker/blob URL fails closed as sync-access-unsupported
    return false;
  } finally {
    try { worker?.terminate(); } catch { /* swallow-ok: worker teardown */ }
    if (url) { try { URL.revokeObjectURL(url); } catch { /* swallow-ok: url teardown */ } }
  }
}

async function defaultProbeSyncAccessHandle(): Promise<boolean> {
  // The method exists only in some browsers and in workers, so the DOM types omit it here.
  const proto: unknown = typeof FileSystemFileHandle !== 'undefined' ? FileSystemFileHandle.prototype : null;
  const createSyncAccessHandle: unknown = typeof proto === 'object' && proto !== null
    ? Reflect.get(proto, 'createSyncAccessHandle')
    : undefined;
  if (typeof createSyncAccessHandle === 'function') {
    return probeSyncAccessHandleDirect();
  }
  return probeSyncAccessHandleViaWorker();
}

export function browserStorageProbeEnv(probeSyncAccessHandle = defaultProbeSyncAccessHandle): StorageProbeEnv {
  return {
    hasOpfsDirectory: () =>
      typeof navigator !== 'undefined'
      && typeof navigator.storage?.getDirectory === 'function',
    estimateStorage: async () => {
      if (typeof navigator === 'undefined' || typeof navigator.storage?.estimate !== 'function') {
        return null;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const silence = new Promise<null>(resolve => { timer = setTimeout(resolve, ESTIMATE_TIMEOUT_MS, null); });
        return await Promise.race([navigator.storage.estimate(), silence]);
      } catch {
        // swallow-ok: blocked storage estimate surfaces as quota-unavailable below
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    probeSyncAccessHandle,
  };
}

/** The storage worker could not even be created. */
export function storageWorkerRefusal(fileBytes: number, error: unknown): UnboundedStorageCheckResult {
  return {
    supported: false,
    // Files can be opened directly only in a worker, so without workers the browser cannot do it at all.
    reason: typeof Worker === 'function' ? 'storage-failed' : 'sync-access-unsupported',
    message: error instanceof Error ? error.message : String(error),
    requiredBytes: estimateRequiredOpfsBytes(fileBytes), availableBytes: null, quotaBytes: null, usageBytes: null,
  };
}

/**
 * Ask the browser to keep the stored index of a file that can only be streamed. Do not wait for it: Firefox asks the
 * user, and answers when they do. Without it the browser may drop the index when the disk fills, and the file is
 * indexed again.
 */
export function requestPersistentStorage(fileBytes: number): void {
  if (fileBytes < WASM_SOURCE_BYTE_LIMIT || typeof navigator.storage?.persist !== 'function') return;
  navigator.storage.persist().catch((error: unknown) => console.debug('[opfs-storage] persistence request failed:', error));
}

/**
 * Probe browser OPFS, `FileSystemSyncAccessHandle`, and estimated origin
 * storage headroom before starting an unbounded streaming load.
 */
export async function checkUnboundedStorageSupport(
  fileBytes: number,
  env: StorageProbeEnv = browserStorageProbeEnv(),
): Promise<UnboundedStorageCheckResult> {
  const requiredBytes = estimateRequiredOpfsBytes(fileBytes);

  if (!env.hasOpfsDirectory()) {
    return {
      supported: false,
      reason: 'opfs-unsupported',
      message: 'Origin Private File System (OPFS) is unavailable in this browser. Use a modern Chromium, Firefox, or Safari browser to open IFC files of 2 GiB or more.',
      requiredBytes,
      availableBytes: null,
      quotaBytes: null,
      usageBytes: null,
    };
  }

  const estimate = await env.estimateStorage();
  const quotaBytes = typeof estimate?.quota === 'number' && Number.isFinite(estimate.quota) && estimate.quota > 0
    ? estimate.quota
    : null;
  const usageBytes = typeof estimate?.usage === 'number' && Number.isFinite(estimate.usage) && estimate.usage >= 0
    ? estimate.usage
    : null;

  if (quotaBytes === null || usageBytes === null) {
    return {
      supported: false,
      reason: 'quota-unavailable',
      message: 'Unable to determine estimated origin storage quota. Streaming IFC files of 2 GiB or more requires a storage estimate. Allow site storage in a regular browser window and retry.',
      requiredBytes,
      availableBytes: null,
      quotaBytes,
      usageBytes,
    };
  }

  const availableBytes = Math.max(0, quotaBytes - usageBytes);
  if (quotaBytes < SUSPECTED_INCOGNITO_QUOTA_BYTES) {
    return {
      supported: false,
      reason: 'private-browsing-or-tiny-quota',
      message: `Estimated origin storage quota is only ${formatSize(quotaBytes)} (typical of Private/Incognito RAM-backed storage). Open in a normal window with at least ${formatSize(requiredBytes)} available origin quota to stream this file.`,
      requiredBytes,
      availableBytes,
      quotaBytes,
      usageBytes,
    };
  }

  if (availableBytes < requiredBytes) {
    return {
      supported: false,
      reason: 'insufficient-disk-quota',
      message: `Insufficient estimated origin storage quota: ${formatSize(availableBytes)} available, need at least ${formatSize(requiredBytes)} to stream this ${formatSize(fileBytes)} IFC file. Clear cached models for this origin and retry.`,
      requiredBytes,
      availableBytes,
      quotaBytes,
      usageBytes,
    };
  }

  let syncOk = false;
  if (typeof env.probeSyncAccessHandle === 'function') {
    try {
      syncOk = await env.probeSyncAccessHandle();
    } catch (error) {
      // That says nothing about the browser. The file of the viewer is missing (#14928).
      if (error instanceof MissingWorkerScriptError) throw error;
      // An error or silence can pass. Only the answer `false` means that the browser has no such files.
      const message = error instanceof Error ? error.message : String(error);
      const reason = error instanceof Error && error.name === 'QuotaExceededError' ? 'storage-full' : 'storage-failed';
      return { supported: false, reason, message, requiredBytes, availableBytes, quotaBytes, usageBytes };
    }
  }
  if (!syncOk) {
    return {
      supported: false,
      reason: 'sync-access-unsupported',
      message: 'OPFS synchronous file handles (FileSystemSyncAccessHandle) are unavailable in this browsing context. Open in a normal Chromium/Firefox/Safari window to stream files of 2 GiB or more.',
      requiredBytes,
      availableBytes,
      quotaBytes,
      usageBytes,
    };
  }

  return {
    supported: true,
    requiredBytes,
    availableBytes,
    quotaBytes,
    usageBytes,
  };
}
