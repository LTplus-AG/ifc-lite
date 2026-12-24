/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GeometryProcessor } from '@ifc-lite/geometry';
import { readPerfFlag } from '../lib/perf/flags.js';
import { recordAppliedPerfFlag } from '../lib/perf/flags-applied.js';
import { isPerfFlagOn } from './hugeGeometryConfig.js';

/**
 * The explicit `processor.outOfCore` override for one load: `true` when the global or `?perf.ooc` turns it on,
 * otherwise `undefined`, so the pool reads the explicit global and URL param itself. Out-of-core ingest is off unless
 * something turns it on.
 */
export function resolveOutOfCoreSetting(): true | undefined {
  // Only an "on" is handed over: unset, the pool reads the explicit flag itself when the load starts.
  return isPerfFlagOn(readPerfFlag('outOfCore')) ? true : undefined;
}

/**
 * Out-of-core geometry ingest (`@ifc-lite/geometry` geometry-parallel-sparse.ts), OFF by default, for one exact
 * load's processor.
 *
 * The primary records whether its pool meshed out of core as the telemetry arm (one per session), while it is still
 * the current load (`isCurrent`), so a superseded load cannot label the next one. {@link resetOutOfCoreArm} starts
 * every primary load from the default, so a small file (fast path), a cache reopen, a server load or a file the arena
 * cannot serve reports off.
 */
export function configureOutOfCore(
  processor: Pick<GeometryProcessor, 'outOfCore' | 'onOutOfCoreDecision'>,
  { primary, isCurrent }: { primary: boolean; isCurrent: () => boolean },
): void {
  processor.outOfCore = resolveOutOfCoreSetting();
  processor.onOutOfCoreDecision = primary ? (ran) => { if (isCurrent()) recordAppliedPerfFlag('outOfCore', ran); } : undefined;
}

/** A primary load starts from the default arm until its pool reports. */
export function resetOutOfCoreArm(): void {
  recordAppliedPerfFlag('outOfCore', false);
}
