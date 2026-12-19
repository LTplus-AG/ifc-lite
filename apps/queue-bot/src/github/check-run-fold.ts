/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Folding of one head's check contexts (check runs and commit statuses) into
 * one state per required name. Pure, so every rule is unit-tested on plain
 * objects; `read-world-query.ts` feeds it the GraphQL rollup nodes.
 *
 * Rules, all fail-closed:
 * - A required name can report through two sources: check runs and commit
 *   statuses (`StatusContext`, which the rollup holds once per context, the
 *   latest). ifc-lite's `CLA` is a commit status set by `cla.yml`; the same
 *   job's check runs named `CLA` are often only `skipped` (issue_comment
 *   events), and on 102 of 276 heads Mergify merged in 2026-11-24..12-01 the
 *   status was the only green `CLA`. Each source is folded on its own, then
 *   the two are combined (`combineSources`): a failure in either is red, then
 *   pending in either waits, then a success in either is green. Red wins over
 *   a green from the other source on purpose: GitHub branch protection would
 *   accept either green, but a red `CLA` status is the signature check
 *   saying no, and the queue never merges on a contradiction.
 * - A check run that has a conclusion is finished, whatever its `status`
 *   says. GitHub can leave `status: IN_PROGRESS` next to `conclusion:
 *   SUCCESS` and a `completed_at` (ifc-lite #12410, `CLA` at 0c0bcd2, read
 *   2026-12-04 by both GraphQL and REST); GitHub's ruleset and Mergify took
 *   that run as green, and reading it as pending held the PR for good.
 * - A CANCELLED check run is dropped only when a non-cancelled run with the
 *   same name is provably newer (`supersededCancel`): a workflow's
 *   `concurrency` cancelled it for the
 *   newer run, which is the one GitHub's required-check rule and Mergify's
 *   `check-success` read (#12441: `PR review signal` cancelled at 23:33:59,
 *   re-run green at 23:42:45). A cancelled run with nothing newer still fails,
 *   and two cancelled runs never cancel each other out.
 * - Other duplicate check runs with one name (reruns, two workflows) fold to the
 *   worst state: failure > pending > success > skipped. A skipped duplicate
 *   never hides a success (`CLA`: one skipped and one successful run on most
 *   heads, which GitHub's required-check rule passes). Only skipped alone
 *   stays `skipped`, which readiness does not count as green, and neither
 *   does a name with no check run and no status (`missing`).
 */

import { RELEASE_FRESHNESS } from '../core/readiness.js';
import type { CheckState } from '../core/world.js';

export type RawContext =
  | { __typename: 'CheckRun'; name: string; status: string; conclusion: string | null; databaseId?: number | null; startedAt?: string | null; completedAt?: string | null }
  | { __typename: 'StatusContext'; context: string; state: string; description?: string | null; creator?: { login: string; __typename?: string; databaseId?: number | null } | null };

const RANK: Record<CheckState, number> = { skipped: 0, success: 1, missing: 2, pending: 3, failure: 4 };

function worst(a: CheckState | undefined, b: CheckState): CheckState {
  return a === undefined || RANK[b] > RANK[a] ? b : a;
}

export function checkRunState(status: string, conclusion: string | null): CheckState {
  // A conclusion is final even when GitHub left the status behind (see the header).
  if (status !== 'COMPLETED' && conclusion === null) return 'pending';
  switch (conclusion) {
    case 'SUCCESS':
    case 'NEUTRAL':
      return 'success';
    case 'SKIPPED':
      return 'skipped';
    case null:
      return 'pending';
    default:
      // FAILURE, TIMED_OUT, CANCELLED, ACTION_REQUIRED, STARTUP_FAILURE, STALE
      return 'failure';
  }
}

export function statusContextState(state: string): CheckState {
  if (state === 'SUCCESS') return 'success';
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
  return 'failure';
}

/**
 * One required name's state from its check runs and its commit status, each
 * already folded within its source. Fail-closed: failure in either source is
 * red, then pending in either waits, then a success in either is green, then
 * skipped, then missing (neither source reported).
 */
export function combineSources(runs: CheckState | undefined, status: CheckState | undefined): CheckState {
  const both = [runs, status];
  for (const s of ['failure', 'pending', 'success', 'skipped'] as const) if (both.includes(s)) return s;
  return 'missing';
}

type RawCheckRun = Extract<RawContext, { __typename: 'CheckRun' }>;

/**
 * Whether check run `a` is provably newer than `b`. GitHub numbers check runs
 * in creation order, so `databaseId` decides when both carry one (it also
 * orders a run that was queued or cancelled before it ever started). Without
 * it, the first time both runs report (`startedAt`, else `completedAt`) must
 * be strictly later. A missing time never beats a real one, and a tie is not
 * newer: unprovable means not newer.
 */
export function provablyNewer(a: RawCheckRun, b: RawCheckRun): boolean {
  if (typeof a.databaseId === 'number' && typeof b.databaseId === 'number') return a.databaseId > b.databaseId;
  const time = (r: RawCheckRun): number | null => {
    const t = r.startedAt ?? r.completedAt ?? null;
    return t === null ? null : Date.parse(t);
  };
  const ta = time(a);
  const tb = time(b);
  return ta !== null && tb !== null && ta > tb;
}

/**
 * A CANCELLED run that a provably newer, non-cancelled run of the same name
 * replaced. Two cancelled runs never drop each other, a tie keeps the cancel,
 * and the outcome never depends on node order.
 */
export function supersededCancel(run: RawCheckRun, all: readonly RawCheckRun[]): boolean {
  if (run.conclusion !== 'CANCELLED') return false;
  return all.some((o) => o !== run && o.name === run.name && o.conclusion !== 'CANCELLED' && provablyNewer(o, run));
}

/** One head's rollup nodes (check runs and commit statuses) → state per name. */
export function foldContexts(raw: ReadonlyArray<RawContext | Record<string, never> | null>): Record<string, CheckState> {
  const runs: Record<string, CheckState> = {};
  const statuses: Record<string, CheckState> = {};
  const nodes = raw.filter((n): n is RawContext => n !== null && '__typename' in n);
  const checkRuns = nodes.filter((n): n is RawCheckRun => n.__typename === 'CheckRun');
  for (const node of nodes) {
    if (node.__typename === 'CheckRun') {
      // Only the fence-aware workflow commit status can certify a release train.
      if (node.name === RELEASE_FRESHNESS) continue;
      if (supersededCancel(node, checkRuns)) continue;
      runs[node.name] = worst(runs[node.name], checkRunState(node.status, node.conclusion));
    } else {
      const untrusted = node.context === RELEASE_FRESHNESS && (node.creator?.__typename !== 'Bot' ||
        node.creator.login !== 'github-actions' || node.creator.databaseId !== 41898282);
      statuses[node.context] = worst(statuses[node.context], untrusted ? 'failure' : statusContextState(node.state));
    }
  }
  const out: Record<string, CheckState> = {};
  for (const name of new Set([...Object.keys(runs), ...Object.keys(statuses)])) out[name] = combineSources(runs[name], statuses[name]);
  return out;
}

// foldChecks already verified the head and creator. Reject ambiguous or abbreviated bindings.
export function freshnessBase(nodes: ReadonlyArray<RawContext | Record<string, never> | null>): string | null {
  let base: string | null = null;
  for (const node of nodes) {
    if (node?.__typename !== 'StatusContext' || node.context !== RELEASE_FRESHNESS) continue;
    const match = /^Base ([0-9a-f]{40})$/.exec(node.description ?? '');
    if (base || !match) return null;
    base = match[1];
  }
  return base;
}
