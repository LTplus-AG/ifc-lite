/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared 64 MiB stripe-fingerprint helpers for unbounded cold scan and
 * background warm-reopen freshness revalidation.
 *
 * Both the streaming scanner and the warm-reopen verifier hash the exact same
 * first `STRIPE_SAMPLE_BYTES` (64 KiB) of each 64 MiB stripe so warm
 * revalidation checks up to `MAX_WARM_REVALIDATE_STRIPES` stratified offsets
 * (<= 4 MiB total I/O even on a 100 GiB file) without reading full 8 MiB chunks.
 */

export const STRIPE_INTERVAL_BYTES = 64 * 1024 * 1024;
export const STRIPE_SAMPLE_BYTES = 64 * 1024;
export const MAX_WARM_REVALIDATE_STRIPES = 64;

const FNV32_OFFSET_A = 0x811c9dc5;
const FNV32_PRIME_A = 0x01000193;
const FNV32_OFFSET_B = 0x9e3779b9;
const FNV32_PRIME_B = 0x85ebca6b;

/** Compute the expected number of 64 MiB stripes for a file of `fileSize` bytes. */
export function expectedStripeCount(fileSize: number): number {
  if (!Number.isFinite(fileSize) || fileSize <= 0) return 0;
  return Math.ceil(fileSize / STRIPE_INTERVAL_BYTES);
}

/**
 * Deterministic 64-bit dual-lane FNV-1a hash over every byte of the first
 * `STRIPE_SAMPLE_BYTES` of a stripe buffer (or the whole buffer when shorter).
 */
export function hashStripeSample(bytes: Uint8Array): string {
  const len = Math.min(bytes.length, STRIPE_SAMPLE_BYTES);
  let ha = Math.imul(FNV32_OFFSET_A ^ len, FNV32_PRIME_A);
  let hb = Math.imul(FNV32_OFFSET_B ^ len, FNV32_PRIME_B);
  for (let i = 0; i < len; i++) {
    const b = bytes[i]!;
    ha = Math.imul(ha ^ b, FNV32_PRIME_A);
    hb = Math.imul(hb ^ (b ^ (i & 0xff)), FNV32_PRIME_B);
  }
  return `${(ha >>> 0).toString(16).padStart(8, '0')}${(hb >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Select up to `maxChecks` deterministic stripe indices covering index 0, the
 * final stripe, and evenly distributed interior stripes across the entire file.
 */
export function selectStratifiedStripeIndices(
  stripeCount: number,
  maxChecks = MAX_WARM_REVALIDATE_STRIPES,
): number[] {
  if (!Number.isFinite(stripeCount) || !Number.isFinite(maxChecks)) return [];
  const total = Math.floor(stripeCount);
  const limit = Math.floor(maxChecks);
  if (total <= 0 || limit <= 0) return [];
  if (total <= limit) {
    return Array.from({ length: total }, (_, i) => i);
  }
  if (limit === 1) return [0];
  const out: number[] = [];
  const last = total - 1;
  for (let i = 0; i < limit; i++) {
    const idx = Math.round((i * last) / (limit - 1));
    if (out.length === 0 || out[out.length - 1] !== idx) out.push(idx);
  }
  return out;
}

export type StripeRevalidationResult =
  | { ok: true; checkedCount: number }
  | { ok: false; reason: 'count_mismatch'; expectedCount: number; actualCount: number }
  | { ok: false; reason: 'hash_mismatch'; stripeIndex: number; expected: string; actual: string }
  | { ok: false; reason: 'cancelled' };

/**
 * Revalidate an OPFS manifest's `stripeHashes` against a live `Blob`/`File`
 * without blocking first paint. Reads only `STRIPE_SAMPLE_BYTES` per checked
 * stripe and stops immediately on cancellation or first mismatch.
 */
export async function verifyFileStripeHashes(
  file: Pick<Blob, 'size' | 'slice'>,
  expectedHashes: readonly string[],
  isCancelled: () => boolean = () => false,
  maxChecks = MAX_WARM_REVALIDATE_STRIPES,
): Promise<StripeRevalidationResult> {
  if (!Number.isFinite(maxChecks) || Math.floor(maxChecks) < 1) {
    throw new RangeError(`verifyFileStripeHashes: maxChecks must be >= 1, got ${maxChecks}`);
  }
  if (!Number.isFinite(file.size) || file.size < 0) {
    return {
      ok: false,
      reason: 'count_mismatch',
      expectedCount: -1,
      actualCount: expectedHashes.length,
    };
  }
  const expectedCount = expectedStripeCount(file.size);
  if (expectedHashes.length !== expectedCount) {
    return {
      ok: false,
      reason: 'count_mismatch',
      expectedCount,
      actualCount: expectedHashes.length,
    };
  }
  const indices = selectStratifiedStripeIndices(expectedCount, maxChecks);
  for (const idx of indices) {
    if (isCancelled()) return { ok: false, reason: 'cancelled' };
    const start = idx * STRIPE_INTERVAL_BYTES;
    const end = Math.min(file.size, start + STRIPE_SAMPLE_BYTES);
    const expectedLen = end - start;
    const buf = await file.slice(start, end).arrayBuffer();
    if (isCancelled()) return { ok: false, reason: 'cancelled' };
    const actual = hashStripeSample(new Uint8Array(buf));
    const expected = expectedHashes[idx] ?? '';
    if (buf.byteLength !== expectedLen || actual !== expected) {
      return { ok: false, reason: 'hash_mismatch', stripeIndex: idx, expected, actual };
    }
  }
  return { ok: true, checkedCount: indices.length };
}
