/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { compareQueued, isQueueLabelled } from './order.js';
import type { PlanContext } from './plan-context.js';
import { readiness } from './readiness.js';
import type { BatchMemory, EntryMemory, PrState } from './world.js';

/** A clean PR with a 409 after an unmerged prefix can wait for that prefix to change. */
export function deferSpeculativeConflict(
  ctx: PlanContext,
  preceding: readonly BatchMemory[],
  batch: BatchMemory,
  index: number,
): boolean {
  const entry = batch.entries[index];
  const pr = entry && ctx.prs.get(entry.pr);
  if (!pr || !readiness(pr, ctx.policy).ready) return false;

  const prefix = [...preceding.flatMap((b) => b.entries), ...batch.entries.slice(0, index)]
    .filter((e) => !e.merged)
    .map(({ pr, headSha }) => ({ pr, headSha }));
  const memory = ctx.mem.entries[String(entry.pr)];
  if (!memory || prefix.length === 0) return false;

  memory.speculativeConflict = { baseSha: ctx.world.base.sha, prefix };
  return true;
}

export function speculativeConflictTitle(ctx: PlanContext, pr: PrState, entry: EntryMemory): string | null {
  const conflict = entry.speculativeConflict;
  if (!conflict) return null;

  const { mem, policy } = ctx;
  const prefixStillAhead = conflict.baseSha === ctx.world.base.sha && conflict.prefix.every((e) => {
    const other = ctx.prs.get(e.pr);
    const memory = mem.entries[String(e.pr)];
    if (!other || other.headSha !== e.headSha || !isQueueLabelled(other, policy) || memory?.ejectedHead === e.headSha) {
      return false;
    }
    if (mem.batches.some((batch) => batch.entries.some((slot) => slot.pr === e.pr && !slot.merged))) return true;
    return readiness(other, policy).ready && compareQueued(other, pr, policy, mem) < 0;
  });

  if (!prefixStillAhead) {
    delete entry.speculativeConflict;
    return null;
  }

  const prefix = conflict.prefix.map((e) => `#${e.pr}`).join(', ');
  return `Waiting: merge conflict with queue prefix (${prefix})`;
}
