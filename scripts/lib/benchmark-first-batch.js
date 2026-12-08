/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** @typedef {'geometry-pool' | 'fast-path-claim' | 'not-applicable' | null} FirstBatchWaitSource */

/** A baseline written before route provenance was introduced measured the normal pool. */
export function legacySource(metrics) {
  return typeof metrics?.firstBatchWaitMs === 'number' ? 'geometry-pool' : null;
}

/** Default legacy numeric payloads to the pool epoch, including an invalid null tag beside a number. */
export function firstBatchSource(result) {
  if (Object.prototype.hasOwnProperty.call(result ?? {}, 'firstBatchWaitSource')) {
    if (result.firstBatchWaitSource !== null || typeof result.metrics?.firstBatchWaitMs !== 'number') {
      return result.firstBatchWaitSource;
    }
  }
  return legacySource(result?.metrics);
}

/**
 * Missing current provenance stays comparable so a lost baseline metric remains a fault.
 * A baseline that never recorded the metric has no route; the row falls through to the
 * ordinary missing-baseline handling instead of reading as a route mismatch.
 */
export function firstBatchComparable(currentSource, baselineSource) {
  return currentSource === null || baselineSource === null || currentSource === baselineSource;
}
