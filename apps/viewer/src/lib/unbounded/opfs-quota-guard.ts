/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Upfront OPFS `FileSystemSyncAccessHandle` and persistent disk quota check
 * before streaming multi-gigabyte local IFC files.
 *
 * Refuses private/Incognito RAM-backed OPFS and low-quota environments with an
 * actionable error rather than silently exhausting RAM or failing mid-scan.
 */

export type UnboundedStorageFailureReason =
  | 'opfs-unsupported'
  | 'sync-access-unsupported'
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

/**
 * Estimate required persistent OPFS disk headroom for streaming an IFC file of `fileBytes`.
 * Keeps a ~8% budget for SST index runs + tile cache, clamped to `[512 MiB, 8 GiB]`.
 */
export function estimateRequiredOpfsBytes(fileBytes: number): number {
  if (!Number.isFinite(fileBytes) || fileBytes <= 0) return MIN_REQUIRED_OPFS_BYTES;
  const scaled = Math.ceil(fileBytes * 0.08);
  return Math.max(MIN_REQUIRED_OPFS_BYTES, Math.min(MAX_REQUIRED_OPFS_BYTES, scaled));
}

function formatSize(bytes: number): string {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(2)} GiB`;
  return `${Math.round(bytes / MIB)} MiB`;
}

function defaultStorageProbeEnv(): StorageProbeEnv {
  return {
    hasOpfsDirectory: () =>
      typeof navigator !== 'undefined'
      && typeof navigator.storage?.getDirectory === 'function',
    estimateStorage: async () => {
      if (typeof navigator === 'undefined' || typeof navigator.storage?.estimate !== 'function') {
        return null;
      }
      try {
        return await navigator.storage.estimate();
      } catch {
        // swallow-ok: blocked storage estimate surfaces as quota-unavailable below
        return null;
      }
    },
  };
}

/**
 * Probe browser OPFS + persistent storage headroom before starting an unbounded
 * streaming load. Pass `probeSyncAccessHandle` from the storage worker when
 * verifying worker-side `createSyncAccessHandle()` support at runtime.
 */
export async function checkUnboundedStorageSupport(
  fileBytes: number,
  env: StorageProbeEnv = defaultStorageProbeEnv(),
): Promise<UnboundedStorageCheckResult> {
  const requiredBytes = estimateRequiredOpfsBytes(fileBytes);

  if (!env.hasOpfsDirectory()) {
    return {
      supported: false,
      reason: 'opfs-unsupported',
      message: 'Origin Private File System (OPFS) is unavailable in this browser. Use a modern Chromium, Firefox, or Safari browser to open IFC files over 2 GiB.',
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
    : 0;

  if (quotaBytes === null) {
    return {
      supported: false,
      reason: 'quota-unavailable',
      message: 'Unable to determine persistent browser disk quota. Streaming IFC files over 2 GiB requires verifiable persistent OPFS storage.',
      requiredBytes,
      availableBytes: null,
      quotaBytes: null,
      usageBytes: null,
    };
  }

  const availableBytes = Math.max(0, quotaBytes - usageBytes);
  if (quotaBytes < SUSPECTED_INCOGNITO_QUOTA_BYTES) {
    return {
      supported: false,
      reason: 'private-browsing-or-tiny-quota',
      message: `Browser storage quota is only ${formatSize(quotaBytes)} (typical of Private/Incognito RAM-backed storage). Open in a normal window with at least ${formatSize(requiredBytes)} free disk space to stream this file.`,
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
      message: `Insufficient browser disk quota: ${formatSize(availableBytes)} available, need at least ${formatSize(requiredBytes)} to stream this ${formatSize(fileBytes)} IFC file. Free disk space or clear cached models and retry.`,
      requiredBytes,
      availableBytes,
      quotaBytes,
      usageBytes,
    };
  }

  if (env.probeSyncAccessHandle) {
    let syncOk = false;
    try {
      syncOk = await env.probeSyncAccessHandle();
    } catch {
      // swallow-ok: probe failure surfaces as sync-access-unsupported below
      syncOk = false;
    }
    if (!syncOk) {
      return {
        supported: false,
        reason: 'sync-access-unsupported',
        message: 'OPFS synchronous file handles (FileSystemSyncAccessHandle) are unavailable in this browsing context. Open in a normal Chromium/Firefox/Safari window to stream files over 2 GiB.',
        requiredBytes,
        availableBytes,
        quotaBytes,
        usageBytes,
      };
    }
  }

  return {
    supported: true,
    requiredBytes,
    availableBytes,
    quotaBytes,
    usageBytes,
  };
}
