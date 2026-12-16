/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A stretch of failing ticks pages the control issue once it lasts `STOP_PAGE_MS` (#13724). While ticks fail nothing
 * new is planned and no decision default applies, so the page also counts the decisions whose deadline passed. The
 * status page shows when the stretch began. A page GitHub refuses is tried again on the next failing tick.
 */

import type { DoMemory, Millis } from '../core/world.js';
import { executeAction, type ExecuteContext } from '../github/apply.js';
import type { StatusSnapshot } from './state.js';

export const STOP_PAGE_MS = 30 * 60_000;
/** The page has its own requests: a tick that failed on its budget has none left (#13724 review). */
const STOP_PAGE_BUDGET = 3;

export type StopFields = Pick<StatusSnapshot, 'failingSince' | 'stopPaged'>;

export async function trackStop(ctx: ExecuteContext, prev: StatusSnapshot | null, tick: { ok: boolean; error: string | null; at: Millis }, memory: DoMemory): Promise<StopFields> {
  if (tick.ok) return { failingSince: null, stopPaged: false };
  const since = prev?.ok === false ? (prev.failingSince ?? prev.at) : tick.at;
  const paged = prev?.ok === false && prev.stopPaged === true;
  if (paged || tick.at - since < STOP_PAGE_MS || ctx.controlIssue <= 0) return { failingSince: since, stopPaged: paged };
  const overdue = memory.decisions.filter((d) => d.answer === null && d.deadline !== null && d.deadline <= tick.at).length;
  const text =
    `Every tick since ${new Date(since).toISOString()} failed, the last with: ${tick.error}. Nothing new is planned until a tick reads GitHub in full.` +
    (overdue > 0 ? ` ${overdue} decision(s) passed the deadline meanwhile: an answer written before it still counts; otherwise the default applies once ticks resume.` : '');
  try {
    const outcome = await ctx.client.withBudget(STOP_PAGE_BUDGET, () => executeAction({ key: null, action: { kind: 'alert', severity: 'page', text } }, ctx));
    return { failingSince: since, stopPaged: outcome.status === 'done' };
  } catch {
    /* swallow-ok: the tick already failed; the page is tried again next tick */
    return { failingSince: since, stopPaged: false };
  }
}
