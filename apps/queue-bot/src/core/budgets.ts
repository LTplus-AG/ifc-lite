/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Grok Bot budgets (build plan G-5), counted from commits that carry a
 * `Grok-Bot-Run:` trailer (`PrState.grokCommits`). Pure. Over budget, the
 * plan puts the PR on `queue:hold` with one comment; only an unmarked
 * `/queue release` by a writer lifts a budget hold (`plan-commands.ts`).
 *
 * - `max_pushes_per_pr_per_day`: Grok commits on the PR in the last 24 h,
 *   rolling. Commits, not pushes, are counted: GitHub does not say which
 *   commits arrived together, and over-counting holds early rather than late.
 * - `max_attempts_per_finding`: distinct Grok runs that committed for one
 *   finding (the `Grok-Bot-Finding:` trailer). Commits without that trailer
 *   count only towards the other two budgets.
 * - `max_concurrent_fixes`: PRs with a Grok commit in the last
 *   `ACTIVE_FIX_WINDOW_MS`. The fixes that started first keep going; the
 *   later ones are held.
 *
 * "Over" means strictly more than the limit: with 5 pushes a day, the sixth
 * puts the PR on hold.
 */

import type { QueuePolicy } from './policy.js';
import type { GrokCommit, GrokMemory, Millis, PrState } from './world.js';

export const DAY_MS = 24 * 60 * 60_000;
/** A PR counts as an active Grok fix while its last Grok commit is younger than this. */
export const ACTIVE_FIX_WINDOW_MS = 60 * 60_000;

export type BudgetRule = 'pushes_per_day' | 'attempts_per_finding' | 'concurrent_fixes';

export interface BudgetBreach {
  pr: number;
  rule: BudgetRule;
  reason: string;
}

const TRAILER_RE = /^grok-bot-run:[ \t]*(\S+)[ \t]*$/im;
const FINDING_RE = /^grok-bot-finding:[ \t]*(\S.*?)[ \t]*$/im;

/** Reads the `Grok-Bot-Run` / `Grok-Bot-Finding` trailers from a commit message (for the GitHub layer). */
export function parseGrokTrailers(message: string): { grokRun: string | null; finding: string | null } {
  return { grokRun: TRAILER_RE.exec(message)?.[1] ?? null, finding: FINDING_RE.exec(message)?.[1] ?? null };
}

/** Grok commits that still count: not in the future, and after a maintainer's release (ack), if any. */
export function countedCommits(pr: PrState, grok: GrokMemory, now: Millis): GrokCommit[] {
  const ack = grok.budgetAcks[String(pr.number)] ?? Number.NEGATIVE_INFINITY;
  return (pr.grokCommits ?? []).filter((c) => c.at > ack && c.at <= now);
}

/** Every PR over a budget, with the first rule it breaks (in the order above). */
export function evaluateBudgets(
  prs: readonly PrState[],
  policy: QueuePolicy,
  grok: GrokMemory,
  now: Millis,
): Map<number, BudgetBreach> {
  const limits = policy.grok;
  const out = new Map<number, BudgetBreach>();
  const active: { pr: number; startedAt: Millis }[] = [];

  for (const pr of [...prs].sort((a, b) => a.number - b.number)) {
    const commits = countedCommits(pr, grok, now);
    if (commits.length === 0) continue;

    const today = commits.filter((c) => now - c.at < DAY_MS);
    if (today.length > limits.maxPushesPerPrPerDay) {
      out.set(pr.number, {
        pr: pr.number,
        rule: 'pushes_per_day',
        reason: `${today.length} Grok Bot commits in the last 24 h (limit ${limits.maxPushesPerPrPerDay})`,
      });
    }

    if (!out.has(pr.number)) {
      const runsByFinding = new Map<string, Set<string>>();
      for (const c of commits) {
        if (c.finding === null) continue;
        const runs = runsByFinding.get(c.finding) ?? new Set<string>();
        runs.add(c.grokRun);
        runsByFinding.set(c.finding, runs);
      }
      const worst = [...runsByFinding.entries()]
        .filter(([, runs]) => runs.size > limits.maxAttemptsPerFinding)
        .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))[0];
      if (worst) {
        out.set(pr.number, {
          pr: pr.number,
          rule: 'attempts_per_finding',
          reason: `${worst[1].size} Grok Bot attempts at finding "${worst[0].slice(0, 80)}" (limit ${limits.maxAttemptsPerFinding})`,
        });
      }
    }

    const recent = commits.filter((c) => now - c.at < ACTIVE_FIX_WINDOW_MS);
    if (recent.length > 0) active.push({ pr: pr.number, startedAt: Math.min(...recent.map((c) => c.at)) });
  }

  active.sort((a, b) => a.startedAt - b.startedAt || a.pr - b.pr);
  active.slice(limits.maxConcurrentFixes).forEach(({ pr }) => {
    if (out.has(pr)) return;
    out.set(pr, {
      pr,
      rule: 'concurrent_fixes',
      reason: `${active.length} Grok Bot fixes running at once (limit ${limits.maxConcurrentFixes}); this one started last`,
    });
  });
  return out;
}

/** May a marker-carrying `/queue retry` run again at this head? Counts against `max_attempts_per_finding`. */
export function grokRetryAllowed(grok: GrokMemory, pr: number, headSha: string, policy: QueuePolicy): boolean {
  const r = grok.retries[String(pr)];
  const used = r && r.headSha === headSha ? r.count : 0;
  return used < policy.grok.maxAttemptsPerFinding;
}
