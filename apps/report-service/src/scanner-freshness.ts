/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Resolver } from "node:dns/promises";
import { open } from "node:fs/promises";
import { join } from "node:path";

export const SIGNATURE_FALLBACK_AGE_MS = 24 * 60 * 60 * 1000;
const SIGNATURE_MAX_AGE_MS = 7 * SIGNATURE_FALLBACK_AGE_MS;
const VERSION = /^[1-9]\d{0,11}$/;

/**
 * One log line naming why signature preparation failed. Only our own fixed
 * `scanner_*` codes and a numeric FreshClam exit status are printed, never raw
 * subprocess output. Model scans keep their single opaque failure line.
 */
export function describeSignatureFailure(error: unknown): string {
  const code = error instanceof Error && /^scanner_[a-z_]{1,64}$/.test(error.message)
    ? error.message
    : "scanner_operation_failed";
  const exit = error instanceof Error && "freshclamExit" in error ? error.freshclamExit : undefined;
  return Number.isSafeInteger(exit) ? `${code} freshclam_exit=${exit}` : code;
}

export function isDailySignatureFresh(
  ageMs: number,
  dailyVersion: string,
  publishedVersion: string | undefined,
): boolean {
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > SIGNATURE_MAX_AGE_MS || !VERSION.test(dailyVersion))
    return false;
  return publishedVersion === undefined
    ? ageMs <= SIGNATURE_FALLBACK_AGE_MS
    : dailyVersion === publishedVersion;
}

export function parsePublishedDailyVersion(records: string[][]): string | undefined {
  if (records.length !== 1) return undefined;
  // FreshClam's record starts with engine version, main version, daily version, and update timestamp.
  const [engine, main, daily, epoch] = records[0]!.join("").split(":");
  return /^\d+\.\d+\.\d+(?:[.-][a-zA-Z0-9.-]+)?$/.test(engine ?? "") &&
    VERSION.test(main ?? "") && VERSION.test(daily ?? "") && /^\d{1,12}$/.test(epoch ?? "")
    ? daily
    : undefined;
}

export async function getPublishedDailyVersion(): Promise<string | undefined> {
  const resolver = new Resolver({ tries: 1 });
  const timeout = setTimeout(() => resolver.cancel(), 2000);
  try {
    return parsePublishedDailyVersion(await resolver.resolveTxt("current.cvd.clamav.net"));
  } catch {
    console.warn("scanner_published_daily_version_unavailable");
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

export async function readDailySignatureHeader(directory: string) {
  const file = await open(join(directory, "daily.cvd"), "r");
  const header = Buffer.alloc(512);
  try {
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const [magic, , version, , , , , , epoch] = header.toString("latin1").trim().split(":");
    if (bytesRead !== header.length || magic !== "ClamAV-VDB" ||
        !version || !VERSION.test(version) || !epoch || !/^\d{1,12}$/.test(epoch))
      throw new Error("scanner_signatures_invalid");
    return { version, timestampMs: Number(epoch) * 1000 };
  } finally {
    await file.close();
  }
}
