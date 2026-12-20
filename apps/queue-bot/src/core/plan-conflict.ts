/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PlanContext } from './plan-context.js';
import { signalReadiness } from './readiness.js';
import type { BatchMemory, PrState } from './world.js';

/** A clean PR (ignoring a pending provenance check) with a 409 after an unmerged prefix can wait for that prefix to change. */
export function deferSpeculativeConflict(
  ctx: PlanContext,
  preceding: readonly BatchMemory[],
  batch: BatchMemory,
  index: number,
): boolean {
  const entry = batch.entries[index];
  const pr = entry && ctx.prs.get(entry.pr);
  // An unverified queue label (#13196) still defers: admission and merge stay blocked until it is verified.
  if (!pr || !signalReadiness(pr, ctx.policy, ctx.world.base.sha).ready) return false;

  const prefix = [...preceding.flatMap((b) => b.entries), ...batch.entries.slice(0, index)]
    .filter((e) => !e.merged)
    .map(({ pr, headSha }) => ({ pr, headSha }));
  const memory = ctx.mem.entries[String(entry.pr)];
  if (!memory || prefix.length === 0) return false;

  memory.speculativeConflict = { baseSha: ctx.world.base.sha, prefix };
  return true;
}

/** Called in queue order after readiness and admission have been evaluated. */
export function speculativeConflictTitle(ctx: PlanContext, pr: PrState, ahead: ReadonlySet<number>): string | null {
  const entry = ctx.mem.entries[String(pr.number)];
  const conflict = entry.speculativeConflict;
  if (!conflict) return null;

  const prefixStillAhead = conflict.baseSha === ctx.world.base.sha && conflict.prefix.every(
    (e) => ahead.has(e.pr) && ctx.prs.get(e.pr)?.headSha === e.headSha,
  );
  if (!prefixStillAhead) {
    delete entry.speculativeConflict;
    return null;
  }

  const prefix = conflict.prefix.map((e) => `#${e.pr}`).join(', ');
  return `Waiting: merge conflict with queue prefix (${prefix})`;
}
