// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The verdict on one sweep row: the single reason it is not ready (the shapes
 * in ./pr-green-sweep.mjs's header, plus not-open, failing, unreviewed and
 * pending), how it ranks, and the report built from those. Pure: no `gh`, no
 * I/O, no imports. ./pr-green-sweep.mjs builds the rows and re-exports
 * everything here.
 */

export const DEFAULT_REPO = 'LTplus-AG/ifc-lite';

/**
 * Severity ranks, worst-actionable first. `NOT_OURS` is deliberately the
 * LOWEST rank even though it takes precedence as a disqualifier: it is the one
 * verdict that is not a task, so it sorts to the bottom of the report while
 * still suppressing every other column's claim about that row.
 */
export const SEVERITY = {
  DIRTY: 100,
  NO_RUNS: 90,
  STALE_RUN: 80,
  FAILING: 70,
  UNREVIEWED: 60,
  PENDING: 20,
  GREEN: 10,
  // Not a task, like NOT_OURS, and ranked separately from it ON PURPOSE: at a
  // shared rank the two verdicts alias under `===`, so a test asserting
  // NOT_OPEN would pass on a NOT_OURS row and pin nothing.
  NOT_OPEN: 1,
  NOT_OURS: 0,
};

/**
 * @typedef {{
 *   number: number,
 *   branch: string,
 *   head: string,
 *   headRepo: string,
 *   mergeable: string | null,
 *   mergeStateStatus: string | null,
 *   state: string | null,
 *   runCount: number,
 *   testLaneCount: number,
 *   newestRunSha: string | null,
 *   fail: number,
 *   pending: number,
 *   pass: number,
 *   crState: string,
 *   crReviewed: boolean,
 *   threads: number,
 * }} SweepRow
 */

/** Is the newest run on the branch against something other than the PR head? */
export function isStaleRun(row) {
  return Boolean(row.newestRunSha) && row.newestRunSha !== row.head;
}

/**
 * The single reason this PR is not ready, worst first, or null when it is.
 *
 * Order matters and is not arbitrary: each earlier reason invalidates the
 * later ones as evidence. A fork's check counts are not ours to read; a DIRTY
 * base means the green checks ran on a merge that cannot be formed; zero runs
 * means the `fail`/`pending` counts are empty rather than passing; a stale run
 * means they describe a commit that is no longer the head.
 *
 * @param {SweepRow} row
 * @param {string} repo `owner/name` of the repository we own.
 * @returns {{ severity: number, reason: string } | null}
 */
export function disqualify(row, repo = DEFAULT_REPO) {
  // FIRST, ahead of even NOT_OURS: a PR that is not open is not a merge
  // candidate, and every count below it describes history rather than a
  // merge. Measured on the #3315 row shape: `mergeable:'UNKNOWN'` with 39
  // passing runs disqualifies to `null` and scores SEVERITY.GREEN, because
  // `mergeable` reads UNKNOWN on a MERGED PR exactly as it does on one GitHub
  // has not finished computing. Today only `--state open` on the `gh pr list`
  // call in ./pr-green-sweep.mjs keeps that row out of the report, which is
  // the filter any `--pr N` entry point would bypass.
  if (typeof row.state !== 'string' || row.state === '') {
    // ABSENCE IS NOT OPENNESS. A truthiness guard here (`row.state && ...`)
    // scores a row with no state GREEN, which is the fail-open this branch
    // exists to close, one level up: the producer always sets the field, so the
    // caller that arrives without it is the hand-built one this branch was
    // written for. Same bucket as an unreadable run count -- unknown is not
    // green.
    return { severity: SEVERITY.NO_RUNS, reason: 'state is missing - cannot show this PR is open' };
  }
  if (row.state.toUpperCase() !== 'OPEN') {
    return { severity: SEVERITY.NOT_OPEN, reason: `state=${row.state} - not an open merge candidate` };
  }
  if (row.headRepo !== repo) {
    return { severity: SEVERITY.NOT_OURS, reason: `not ours (head repo ${row.headRepo})` };
  }
  if (row.mergeable === 'CONFLICTING' || row.mergeStateStatus === 'DIRTY') {
    // Note "with runs present" is NOT a precondition for reporting this. A
    // DIRTY base is disqualifying whether or not anything ran; runs present is
    // merely what makes it LOOK green, which is why it is worth its own row.
    return { severity: SEVERITY.DIRTY, reason: 'mergeStateStatus=DIRTY - base no longer merges' };
  }
  if (row.runCount < 0) {
    // The runs API could not be read. Unknown is not green.
    return { severity: SEVERITY.NO_RUNS, reason: 'workflow-run count could not be read' };
  }
  if (row.runCount === 0) {
    return {
      severity: SEVERITY.NO_RUNS,
      reason: 'zero workflow runs at head - an empty rollup, not a passing one',
    };
  }
  // `runCount` counts ANY workflow at the head, and the merge gate is one
  // specific workflow. Measured on #3315 at 66c8886b: five runs present
  // (ifcopenshell-parity x2, python-wheels, server-binaries, xmatch-fixture)
  // and test.yml among them ZERO times, so `runCount > 0` was true over a head
  // the test suite never examined. That is the #3294 shape wearing a non-zero
  // count.
  if (typeof row.testLaneCount !== 'number') {
    // `undefined === 0` is false, so an absent count sailed straight past the
    // branch below while the production path went dead. Measured: deleting
    // `testLaneCount` from the row constructor in ./pr-green-sweep.mjs left 29
    // of 29 green. The sibling `state` field had the identical hole and was
    // fixed one field at a time instead of as a class, which is how this one
    // survived.
    return { severity: SEVERITY.NO_RUNS, reason: 'Test-lane count could not be read' };
  }
  if (row.testLaneCount === 0) {
    return {
      severity: SEVERITY.NO_RUNS,
      reason: 'no lane from the Test workflow at this head - the other workflows are not the merge gate',
    };
  }
  if (isStaleRun(row)) {
    return {
      severity: SEVERITY.STALE_RUN,
      reason: `newest run is against ${row.newestRunSha}, not the head ${row.head}`,
    };
  }
  if (row.fail > 0) return { severity: SEVERITY.FAILING, reason: `failing checks=${row.fail}` };
  if (!row.crReviewed) return { severity: SEVERITY.UNREVIEWED, reason: `CodeRabbit ${row.crState}` };
  if (row.pending > 0) return { severity: SEVERITY.PENDING, reason: `pending=${row.pending}` };
  return null;
}

/**
 * Rank a row for the report: worse sorts first, `not ours` sorts last.
 * @param {SweepRow} row
 */
export function severityOf(row, repo = DEFAULT_REPO) {
  return disqualify(row, repo)?.severity ?? SEVERITY.GREEN;
}

/** Render the sweep as a Markdown table, worst-first. */
export function formatSweep(rows, repo = DEFAULT_REPO) {
  const lines = [
    '| PR | branch | head | mergeable/state | runs@head | stale? | fail | pend | CodeRabbit(threads) | DISQUALIFIER |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const row of rows) {
    const bad = disqualify(row, repo);
    lines.push(
      `| #${row.number} | ${row.branch} | ${row.head.slice(0, 8)} | ` +
        `${row.mergeable}/${row.mergeStateStatus} | ${row.runCount} | ` +
        `${isStaleRun(row) ? 'STALE ' + String(row.newestRunSha).slice(0, 8) : 'no'} | ` +
        `${row.fail} | ${row.pending} | ${row.crState}(${row.threads}) | ${bad?.reason ?? '-'} |`,
    );
  }
  return lines.join('\n');
}

/**
 * Rows that are ours AND disqualified -- the ones a "these are all green"
 * claim would be wrong about. A fork's row is neither green nor a task.
 */
export function actionable(rows, repo = DEFAULT_REPO) {
  return rows.filter((row) => {
    const bad = disqualify(row, repo);
    // NOT_OPEN joins NOT_OURS as a verdict that is not a TASK: a merged or
    // closed PR needs nothing done to it. Both still suppress every other
    // column's claim about the row, which is why they disqualify rather than
    // being filtered earlier.
    return bad !== null && bad.severity !== SEVERITY.NOT_OURS && bad.severity !== SEVERITY.NOT_OPEN;
  });
}
