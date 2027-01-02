/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Question 1 of `scripts/check-pr-review-signal.mjs`, split out of
 * `pr-review-signal.mjs`: did the lanes that compile and test this code
 * actually run? Which required lanes are absent from the rollup, when an
 * absence is proof rather than a lane still on its way, and the poll that
 * waits for one or the other.
 */

import { ReviewSignalError } from './pr-review-signal-error.mjs';

/**
 * Templates present in the rollup with conclusion `skipped` -- GitHub saying it
 * decided the whole job before expanding it.
 *
 * `skipped` AND NOTHING ELSE. The template name appearing at `success` would
 * mean a job really is publishing under a literal `${{ ... }}` name, which is a
 * broken workflow, not a skip; at `queued` it would mean the decision is not
 * made yet, and treating that as covered would let the poll stop early on a
 * matrix that is still about to fan out.
 *
 * @param {Array<{ name: string, state?: string }>} rollup
 * @param {Map<string, string>} aliases
 * @returns {Set<string>}
 */
export function wholesaleSkippedTemplates(rollup, aliases) {
  const templates = new Set(aliases.values());
  const out = new Set();
  // NO `Array.isArray` GUARD. Every caller reaches here past `missingLanes`,
  // which throws NO_ROLLUP on a non-array first, so the guard could not fire --
  // and if it ever did, returning an empty set would invert pr-review-signal's
  // fail-closed doctrine: an unreadable rollup reported as "nothing was
  // skipped". Iterating a non-array throws, which is the loud answer.
  for (const c of rollup) {
    if (templates.has(c.name) && String(c.state ?? '').toLowerCase() === 'skipped') {
      out.add(c.name);
    }
  }
  return out;
}

/**
 * Which required lanes are absent from the rollup.
 *
 * "Present" means the name appears AT ALL -- queued, in progress, skipped or
 * finished. The question is whether the workflow fired, and a lane that is
 * still spawning has fired. This is what keeps the check from false-failing on
 * the `opened`/`synchronize` race, where the caller polls until this returns
 * empty or the budget runs out.
 *
 * A required name is ALSO present when its job was skipped wholesale before the
 * matrix expanded -- see `matrixSkipAliases`. That is not a weakening of the
 * presence rule, it is the same rule read off the check run GitHub actually
 * published: a skipped plain job satisfies its own name, and this lets a skipped
 * matrix job satisfy the names it would have published. Absence with NO check
 * run of either kind still fails, which is the case the gate exists for.
 *
 * @param {string[]} required
 * @param {Array<{ name: string, state?: string }>} rollup
 * @param {Map<string, string>} [aliases] - from `matrixSkipAliases`; empty means
 *   the strict name-for-name rule, which is what every caller had before.
 * @returns {string[]} sorted missing names.
 */
export function missingLanes(required, rollup, aliases = new Map()) {
  if (!Array.isArray(rollup) || rollup.length === 0) {
    throw new ReviewSignalError(
      'NO_ROLLUP',
      'The status-check rollup for this commit came back empty. That is indistinguishable from ' +
        '"every lane is missing" and must never be read as "nothing to check": the API may have ' +
        'failed, the token may lack `checks: read`, or the head SHA may be wrong.',
    );
  }
  const present = new Set(rollup.map((c) => c.name));
  const skipped = wholesaleSkippedTemplates(rollup, aliases);
  return required.filter((n) => !present.has(n) && !skipped.has(aliases.get(n))).sort();
}

/**
 * Terminal conclusions for a rollup entry. GitHub publishes a downstream job's
 * check run only once its `needs` have completed, so the aggregate lane
 * (`Build + WASM + Rust + Node`) is legitimately ABSENT while anything upstream
 * is still running. Measured on PR #3305 mid-run: 15 of the 16 derived names
 * present, the aggregate missing purely because the census was `IN_PROGRESS`.
 *
 * That is why presence alone cannot decide the question. The settle rule is:
 * while any lane that HAS appeared is still moving, more lanes may yet appear,
 * so absence proves nothing.
 *
 * BUT "EVERY PRESENT LANE IS TERMINAL" IS NOT, ON ITS OWN, PROOF OF ABSENCE,
 * AND THAT WAS A REAL DEFECT IN THIS RULE. A downstream job's check run is
 * created only when its `needs` complete, so at EVERY fan-out boundary there is
 * an instant where every published lane is terminal and more are still coming.
 * Replaying all 71 completed `test.yml` PR runs of 2026-08-25/26 at one-second
 * resolution, 31 of them contain such an instant -- 36 windows in total, EVERY
 * ONE EXACTLY 1 s WIDE. Run 32930088375 (green) has three, at t=266/415/1386 s
 * from run creation; a single read at t=266 s sees `Detect changes` alone,
 * terminal, and the un-held rule reads that as "13 of the 14 required lanes
 * will never appear" on a run that went on to pass everything.
 *
 * SO THE VERDICT MUST HOLD, NOT MERELY OCCUR: see `SETTLE_HOLD_SECONDS`.
 */
const TERMINAL = new Set([
  'success',
  'failure',
  'cancelled',
  'timed_out',
  'skipped',
  'neutral',
  'action_required',
  'stale',
  'startup_failure',
  'error',
]);

/**
 * Whether the rollup has stopped moving, i.e. whether an absence is now proof.
 *
 * @param {Array<{ state: string }>} lanes
 * @returns {boolean}
 */
export function rollupSettled(lanes) {
  if (!Array.isArray(lanes) || lanes.length === 0) return false;
  return lanes.every((l) => TERMINAL.has(String(l.state ?? '').toLowerCase()));
}

/** Outcomes that mean a run was cancelled or has failed, so its missing lanes may never come. */
const BROKEN = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'stale', 'startup_failure', 'error']);

/**
 * The unfinished job each missing lane waits for, or null unless EVERY missing
 * lane waits for one in the newest run of `workflow`.
 *
 * GitHub publishes a job's check run when its `needs` finish. So a missing lane
 * behind a job that is queued or running is on its way, and waiting out the
 * budget could only end in the same "unknown". One missing lane without such a
 * job is the absence this gate exists for, and keeps the poll going.
 *
 * ONE RUN, STILL WHOLE. A commit can carry several runs of the workflow, and
 * another workflow can use the same job name, so only the newest run counts.
 * Once one of its jobs failed or was cancelled, nothing ends early: a cancelled
 * run leaves lanes that never appear, and that has to stay red.
 *
 * @param {string[]} missing
 * @param {Array<{ name: string, state?: string, workflow?: string, runId?: number }>} lanes
 * @param {Map<string, string[]>} upstream - from `upstreamLanes`.
 * @param {string | null} workflow - the workflow's own name, from `workflowName`.
 * @returns {Map<string, string> | null} missing lane -> unfinished job.
 */
export function lanesBehindUnfinishedJobs(missing, lanes, upstream, workflow) {
  if (!workflow) return null;
  const ours = lanes.filter((l) => l.workflow === workflow && Number.isFinite(l.runId));
  if (ours.length === 0) return null;
  const newest = Math.max(...ours.map((l) => l.runId));
  const run = ours
    .filter((l) => l.runId === newest)
    .map((l) => ({ name: l.name, state: String(l.state ?? '').toLowerCase() }));
  if (run.some((l) => BROKEN.has(l.state))) return null;
  const unfinished = new Set(
    run.filter((l) => l.state === 'in_progress' || l.state === 'queued').map((l) => l.name),
  );
  const out = new Map();
  for (const name of missing) {
    const behind = (upstream.get(name) ?? []).find((n) => unfinished.has(n));
    if (behind === undefined) return null;
    out.set(name, behind);
  }
  return out.size > 0 ? out : null;
}

/**
 * How long a settled-but-incomplete rollup must STAY settled, unchanged, before
 * its absence is accepted as proof.
 *
 * WHY AN ELAPSED INTERVAL AND NOT "TWO CONSECUTIVE READS". Two reads is really
 * "one `--poll-seconds`", so the guarantee it buys is whatever that flag
 * happens to be -- `--poll-seconds 1` silently shrinks it back to the width of
 * the race, and `--poll-seconds 0` deletes it. An interval in seconds is
 * denominated in the same unit as the thing being raced, so it stays a fixed
 * guarantee no matter how the poll cadence is tuned; the cadence then only
 * decides how many reads land inside it.
 *
 * THE ASSUMPTION IT RESTS ON, STATED RATHER THAN LEFT IMPLICIT: the gap between
 * the last already-published lane of a `test.yml` run reaching a terminal state
 * and GitHub creating the check run for the next fan-out wave never exceeds
 * SETTLE_HOLD_SECONDS. Measured maximum over the 36 windows found in those 71
 * runs: 1 s. 60 s is a 60x margin on that maximum.
 *
 * WHAT HAPPENS IF THE ASSUMPTION IS EVER VIOLATED. The window becomes visible
 * again and the gate false-FAILS with the missing-lane remedy -- exactly what it
 * does today, only 60x rarer. There is no configuration of this rule under which
 * a violation turns into a false PASS, because the hold only ever DELAYS the
 * "absent for good" verdict; it never manufactures one.
 *
 * WHY NOT RELY ON THE MASKING. In practice unrelated in-flight workflows in the
 * same rollup (`Viewer benchmark (advisory)`, the Vercel deploys) usually keep
 * one lane non-terminal across the window. That safety is INCIDENTAL -- it rests
 * on an advisory benchmark being slow, and nothing pins it -- so it is not a
 * reason to leave the rule un-held.
 *
 * COST. 60 s off the poll budget, paid only on the genuine-absence path (#3294's
 * shape), which otherwise decides on the first read. The lane-presence path is
 * unaffected: it returns the moment the last required name appears.
 */
export const SETTLE_HOLD_SECONDS = 60;

/**
 * Identity of a rollup for hold purposes: any lane appearing, disappearing or
 * changing state restarts the hold, because each of those is the rollup moving.
 *
 * @param {Array<{ name?: string, state?: string }>} lanes
 * @returns {string}
 */
function laneSignature(lanes) {
  return lanes
    .map((l) => `${String(l.name ?? '')}\x00${String(l.state ?? '').toLowerCase()}`)
    .sort()
    .join('\x01');
}

/**
 * The poll loop, as a pure function over injected time and I/O.
 *
 * WHY THIS IS NOT INLINE IN `main()`. It used to be, and that made it the one
 * branch of this gate with no test: `--state-file` mode hardcodes
 * `timedOut: false` and jumps straight to `evaluate`, so the harness drove the
 * verdict and never the wait. The wait is where the budget defect lived -- the
 * 420 s default could not cover a `Build + WASM + Rust + Node` that APPEARED
 * (`created_at`, from its own run's creation -- NOT `started_at`, which is not
 * what a presence poll waits for) 509 to 2067 s in, across 68 runs -- so the
 * untested branch was the broken one. The clock, the sleep and the re-read are
 * all parameters, so the harness drives the timeout path in microseconds, and
 * the fan-out race below is replayed from a real run's timestamps rather than
 * argued about.
 *
 * The four stopping conditions, in the order they are checked:
 *   1. every required lane has appeared -- the question is answered `yes`;
 *   2. the rollup has SETTLED AND STAYED SETTLED, unchanged, for
 *      `settleHoldSeconds` -- every lane that has appeared is terminal and no
 *      new one arrived in that window, so a name still absent is absent for
 *      good -- answered `no`, fast. The HOLD is what keeps a 1 s fan-out window
 *      from being read as proof; see `SETTLE_HOLD_SECONDS`;
 *   3. every absent lane waits for an unfinished job of the newest, unbroken run
 *      (`lanesBehindUnfinishedJobs`) -- answered `unknown`, at once: `behind`
 *      names those jobs;
 *   4. the deadline passed -- answered `unknown`, after the whole budget.
 *
 * @param {object} opts
 * @param {string[]} opts.required - lane names that must appear.
 * @param {Map<string, string[]>} [opts.upstream] - from `upstreamLanes`. Empty
 *   means condition 3 never holds, i.e. the poll waits longer, never shorter.
 * @param {string | null} [opts.workflow] - from `workflowName`; null likewise.
 * @param {{ lanes: Array<{ name: string, state: string }>, sha: string }} opts.initialState
 * @param {() => { lanes: Array<{ name: string, state: string }>, sha: string }} opts.fetchState
 * @param {number} opts.deadline - epoch ms after which the wait is over.
 * @param {number} opts.pollSeconds - seconds between re-reads.
 * @param {number} [opts.settleHoldSeconds] - how long a settled rollup must stay
 *   settled and unchanged before absence counts as proof.
 * @param {() => number} [opts.now] - injected clock.
 * @param {(ms: number) => void} opts.sleep - injected wait.
 * @param {(line: string) => void} [opts.log]
 * @returns {{ state: object, timedOut: boolean, behind?: Map<string, string> }}
 */
export function pollForLanes({
  required,
  aliases,
  upstream = new Map(),
  workflow = null,
  initialState,
  fetchState,
  deadline,
  pollSeconds,
  settleHoldSeconds = SETTLE_HOLD_SECONDS,
  now = Date.now,
  sleep,
  log = () => {},
}) {
  // NOT DEFAULTED, for the same reason `mode` is not defaulted in the config: a
  // missing value here is a refusal. `aliases = new Map()` reads as harmless and
  // is not -- it silently restores the pre-#3581 rule, failing every config-only
  // PR with an unactionable remedy, and no test of this function can notice
  // because every test builds its own map. Caught in review: the tests added
  // with the alias map pinned the OFFLINE call site and left both LIVE ones
  // deletable while the whole suite stayed green.
  if (!(aliases instanceof Map)) {
    throw new ReviewSignalError(
      'MISSING_ALIASES',
      'pollForLanes was called without a matrix alias Map. Pass the map from ' +
        '`matrixSkipAliases` over the same workflow text `required` came from; pass an empty ' +
        'Map only to mean "this workflow has no matrix jobs", and mean it.',
    );
  }
  let state = initialState;
  // A non-finite hold falls back to the shipped default rather than to the
  // weaker rule: an unreadable guard must never be a disabled guard.
  const hold = Number.isFinite(settleHoldSeconds) ? settleHoldSeconds : SETTLE_HOLD_SECONDS;
  /** When the current unchanged settled rollup was first seen, or null. */
  let settledSince = null;
  let settledSignature = null;
  for (;;) {
    let stillMissing;
    try {
      stillMissing = missingLanes(required, state.lanes, aliases);
    } catch {
      stillMissing = required; // NO_ROLLUP: treat as "nothing has appeared yet".
    }
    if (stillMissing.length === 0) return { state, timedOut: false };

    if (rollupSettled(state.lanes)) {
      // `hold <= 0` is the PRE-FIX rule: accept the first settled read as proof.
      // It exists only so the regression test can drive the old behaviour and
      // show it getting run 32930088375 wrong; nothing ships it.
      if (hold <= 0) return { state, timedOut: false };
      const signature = laneSignature(state.lanes);
      if (settledSince === null || signature !== settledSignature) {
        // First sighting, or the rollup moved under us: restart the hold.
        settledSince = now();
        settledSignature = signature;
        log(
          `… every one of the ${state.lanes.length} published lane(s) is terminal but ` +
            `${stillMissing.length}/${required.length} required lane(s) are still absent; ` +
            `confirming across ${hold}s before calling that absence final.`,
        );
      } else if (now() - settledSince >= hold * 1000) {
        return { state, timedOut: false };
      }
    } else {
      settledSince = null;
      settledSignature = null;
    }

    const behind = lanesBehindUnfinishedJobs(stillMissing, state.lanes, upstream, workflow);
    if (behind) return { state, timedOut: true, behind };

    if (now() >= deadline) return { state, timedOut: true };
    log(
      `… ${stillMissing.length}/${required.length} required lane(s) not yet published for ` +
        `${state.sha}; re-reading in ${pollSeconds}s ` +
        `(${Math.round((deadline - now()) / 1000)}s of budget left).`,
    );
    sleep(pollSeconds * 1000);
    state = fetchState();
  }
}
