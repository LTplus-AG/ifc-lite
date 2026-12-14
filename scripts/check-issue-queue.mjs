#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Steering gate: a PR from outside the maintainer must be work the maintainer
 * ASKED FOR, or must say out loud that it is not.
 *
 * THE MEASURED PROBLEM, because this gate is a policy and a policy without evidence is a
 * preference. This repository takes roughly half its commits from one AI-driven external
 * contributor. Of his 743 commits, 608 -- 82% -- carry NO linked issue. That is not
 * carelessness: the backlog is empty (19 open, 698 all-time), so an agent told to be useful
 * has nothing to be useful ABOUT, and manufactures its own work queue by sweeping the tree
 * for defects. The correlation runs the other way too, and it is the important half: when
 * a filed issue directed him he built FEATURES; undirected, he swept, endlessly, at 27.7
 * PRs/day. The bottleneck is not throughput and never was. It is that setting direction
 * currently costs one review per PR, and there is no channel that costs less.
 *
 * So this gate makes the cheap channel the only one: a label on an issue.
 *
 * THE RULE, in one sentence. A PR passes when it closes at least one issue
 * carrying `readyLabel`, or when the PR itself carries `escapeLabel`, or when
 * its author is exempt. Everything else fails.
 *
 * ---------------------------------------------------------------------------
 * PART 1 -- LINKED ISSUES COME FROM `closingIssuesReferences`, NEVER FROM THE
 * BODY, AND THIS REPO HAS ALREADY PAID FOR THAT LESSON.
 *
 *   #2978: the PR body said `Closes ... #2934` on line 1 and, on line 37, "this
 *   PR does not close #2934 on its own". Merging would have closed an issue
 *   that stays open. Changing line 1 to `Addresses` was NOT enough --
 *   `closingIssuesReferences` still returned 2934, because GitHub's keyword
 *   scanner matched `close #2934` INSIDE THE SENTENCE DENYING IT. The scanner
 *   has no notion of negation. Only rewording the disclaimer to "#2934 stays
 *   open after this PR" cleared the link.
 *
 *   The direction of that failure is what matters here. A body regex and the real link
 *   DISAGREE, in both directions: the body can name an issue that is not linked (a disclaimer,
 *   a "see also", a changelog quote), and the link can name an issue the body does not
 *   (a closing keyword in a BRANCH COMMIT MESSAGE, or a maintainer's manual sidebar link,
 *   neither of which appears in the body at all). A gate built on a body regex would therefore
 *   both pass work nobody queued and fail work the maintainer linked by hand.
 *   `closingIssuesReferences` is the field GitHub itself acts on at merge time, so it is the
 *   only field whose answer is the same answer.
 *
 *   `userLinkedOnly: true` -- which would restrict the read to manual sidebar links -- is
 *   deliberately NOT set. A manual link is if anything the STRONGER steering signal, since
 *   only someone with write access can make one, and excluding body- and commit-derived
 *   links would fail the ordinary "Closes #N" PR this gate is trying to encourage.
 *
 *   AND `gh pr list --search "<n>"` IS NOT AN ALTERNATIVE. AGENTS.md says so under "Claiming
 *   work", in the same words: it "is a TEXT search: it matches comment bodies, so it
 *   both misses linked PRs that never mention the number and returns unrelated ones
 *   that happen to contain it." Nothing below uses it.
 *
 * ---------------------------------------------------------------------------
 * PART 2 -- WHO APPLIED THE LABEL IS CHECKED, BECAUSE IT IS CHECKABLE.
 *
 *   The obvious hole in "a label only the maintainer applies" is that nothing
 *   makes it so. The contributor this gate is aimed at is a COLLABORATOR
 *   (`authorAssociation` on #3540, measured), which means he can apply labels,
 *   which means he can label his own PR `unqueued` and walk straight through.
 *   Writing that up as a stated hole would have been the easy move.
 *
 *   It is not a hole, because GitHub's timeline carries `LabeledEvent.actor`.
 *   Verified live before this gate was written: issue #3503's `bug` label comes
 *   back as actor `louistrue`, and #3333's `dependencies` and `javascript`
 *   labels come back as actor `dependabot` -- self-applied, on the bot's own
 *   PR, which is exactly the shape being rejected. So `labelAuthorities` in the
 *   config names who may steer, `requireLabelAuthority` turns the rule on, and
 *   a self-applied label is a NAMED FAILURE rather than a silent pass.
 *
 *   THE COST OF READING IT, stated: one extra selection in one GraphQL round
 *   trip, and two new fail-closed paths (an unreadable actor, and a label
 *   history longer than one page). Both are in ./lib/issue-queue-verdict.mjs.
 *
 * ---------------------------------------------------------------------------
 * PART 3 -- WHO IS EXEMPT, AND WHY THAT IS NOT A LOOPHOLE.
 *
 *   The maintainer's own PRs pass unconditionally. He sets direction by
 *   definition; requiring him to file an issue, label it, and close it with his
 *   own PR is ceremony that steers nobody. Bots pass for the opposite reason:
 *   dependabot and the changeset release PR close no issue and never will, and
 *   a gate that reddens every dependency bump is a gate that gets turned off.
 *
 *   THE LOGIN IS NOT ONE STRING, AND THIS BIT ALREADY. On PR #3333, `gh pr list --json
 *   author` says `app/dependabot`, GraphQL's `author { login }` says `dependabot`, and
 *   REST says `dependabot[bot]`. Three spellings, one actor. `normaliseLogin` folds case,
 *   strips a leading `app/` and a trailing `[bot]`, and the config lists all three anyway
 *   so that the file can be audited by reading it rather than by trusting this paragraph.
 *
 * ---------------------------------------------------------------------------
 * THE TEETH, by failure class, each with its own remedy. Every one of these
 * exits non-zero and names itself.
 *
 *   NO_LINKED_ISSUE   -- the PR closes nothing and carries no escape label.
 *       REMEDY: file the issue, get it labelled `ready`, and add `Closes #N`.
 *       If it genuinely should not wait, ask a maintainer for `unqueued`.
 *
 *   UNQUEUED_WORK     -- the PR closes issues, but none carries `ready`.
 *       REMEDY: ask the maintainer to label one of them. This is the common
 *       case for self-filed sweep issues and it is the case the gate is FOR:
 *       filing an issue for your own sweep and then closing it does not make
 *       the sweep requested.
 *
 *   SELF_APPLIED_LABEL -- the deciding label was applied by someone who is not
 *       a `labelAuthority`.
 *       REMEDY: a maintainer applies it. Re-applying it yourself will produce
 *       this same failure with your login in it.
 *
 *   UNKNOWN_LABEL_APPLIER -- the label is present but no LabeledEvent explains
 *       it (actor deleted, or the event predates what the timeline returns).
 *       REMEDY: remove the label and have a maintainer re-apply it, which
 *       writes a fresh event. Do not "fix" this by turning
 *       `requireLabelAuthority` off in the same PR.
 *
 *   LABELS_TRUNCATED / ISSUES_TRUNCATED / LABEL_HISTORY_TRUNCATED -- the read
 *       hit a page boundary and the answer is therefore not known.
 *       REMEDY: none available to a contributor; this is a gate bug and should
 *       be filed. It is a failure and not a pass because a partial read that
 *       reports success is the defect class this repo keeps rediscovering.
 *
 *   NO_LABELS / NO_TIMELINE / NO_CLOSING_ISSUES -- a read came back without the field
 *       it must have. All three are REACHABLE and all three are gate bugs rather than
 *       contributor errors, so they carry the same remedy as the truncation reasons
 *       above: file it against this gate and re-run the job. Named here because a
 *       refusal with no next action teaches people to ignore refusals.
 *
 *   GH_UNAVAILABLE / GH_ERROR / GH_BAD_JSON / GRAPHQL_ERRORS / NO_PULL_REQUEST
 *   / NO_AUTHOR / BAD_CONFIG / NO_CONFIG / BAD_ARGS / NO_REPO -- something
 *       between here and GitHub did not answer.
 *       REMEDY: re-run the job. There is deliberately no branch that prints a
 *       pass over data this gate did not read.
 *
 * ---------------------------------------------------------------------------
 * STATED HOLES. Not caveats -- the things this gate is known not to do, written
 * down so nobody has to discover them by trusting it.
 *
 *   1. IT CANNOT TELL AN URGENT DRIVE-BY FIX FROM UNWANTED WORK. Main is red, a release is
 *      half-published, a crash lands in production: none of that is visible in
 *      `closingIssuesReferences`, and this gate will fail all three exactly as hard as it fails
 *      a cosmetic sweep. THAT IS WHAT `escapeLabel` IS FOR, and the escape hatch is not an
 *      admission of weakness -- a gate with no escape gets disabled the first time it is wrong,
 *      and a disabled gate steers nothing. The cost is that the escape is a human decision taken
 *      per PR, which is the very cost this gate exists to reduce. It is a smaller cost than
 *      reviewing 27.7 PRs a day, not zero.
 *
 *   2. THE ESCAPE LABEL IS ONLY AS STRONG AS `requireLabelAuthority`. With it ON (the shipped
 *      default) a contributor cannot self-escape: the actor is read from the timeline and a
 *      non-authority is SELF_APPLIED_LABEL. With it OFF the gate is advisory, because anyone with
 *      write access can apply the label to their own PR. The knob is in the config so that turning
 *      it off is a reviewable act rather than a discovery.
 *
 *      AND IT IS STILL DEFEATABLE BY A COLLABORATOR, one level up: someone who can apply labels
 *      can also add themselves to `labelAuthorities`, in this file, in a PR. What stops that
 *      is not this gate -- it is that the edit is a visible line in a diff, and that
 *      `.github/workflows/issue-queue.yml` has no `paths:` filter, so the PR making the edit
 *      is a PR this gate runs on. A gate cannot outrank the people who can edit it. It can
 *      refuse to let them do it quietly.
 *
 *   3. IT SAYS NOTHING ABOUT WHETHER THE WORK IS ANY GOOD. A `ready` issue
 *      closed by a bad patch passes. This is a routing check, not a review.
 *
 *   4. IT CANNOT SEE THE COMMIT-MESSAGE HALF OF THE LINK UNTIL IT EXISTS.
 *      `closingIssuesReferences` is computed by GitHub from the body AND the branch's commit
 *      messages, so it is correct the moment either exists -- but on a PR opened before the
 *      linking commit is pushed, the answer is legitimately empty and the gate legitimately fails.
 *      Re-running after the push is the remedy, and `synchronize` in the workflow's trigger
 *      list means the re-run is automatic.
 *
 *   5. AN ISSUE CAN BE LABELLED `ready` AND THEN UNLABELLED. The gate reads the
 *      CURRENT label set, so an issue whose label was removed stops passing,
 *      including for a PR that was already green. That is intended -- the
 *      maintainer withdrawing direction should be able to withdraw it -- but it
 *      means green here is a statement about now, not a permanent grant.
 *
 *   6. THE 100-EVENT TIMELINE WINDOW IS A WINDOW. `labelApplier` reads the
 *      newest 100 LabeledEvents. Past that it fails closed
 *      (LABEL_HISTORY_TRUNCATED) rather than guessing, and the busiest issue in
 *      this repository has ONE. If that ever changes, the fix is pagination,
 *      not a wider guess.
 *
 * ---------------------------------------------------------------------------
 * WIRED BY `.github/workflows/issue-queue.yml`, which carries no `paths:` filter for
 * the reason that workflow's own header sets out at length, copied from
 * `.github/workflows/pr-review-signal.yml`: a gate whose input can be filtered out
 * of its own trigger is the defect it is trying to catch. Its regression harness is
 * `scripts/check-issue-queue.test.mjs`, run in the same job, before the gate.
 *
 * Usage:
 *   node scripts/check-issue-queue.mjs --pr 3540 --repo LTplus-AG/ifc-lite
 *   node scripts/check-issue-queue.mjs --pr 3540 --dump /tmp/pr.json
 *   node scripts/check-issue-queue.mjs --state-file /tmp/pr.json   # offline
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { fetchRefIssuesIfNeeded } from './lib/ref-issues-fetch.mjs';
import { IssueQueueError, fetchPayload, readConfig } from './lib/issue-queue-inputs.mjs';
import { evaluate, normalisePullRequest } from './lib/issue-queue-verdict.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = join(SCRIPTS_DIR, 'issue-queue.config.json');

// ------------------------------------------------------------------- args

/** @param {string[]} argv */
export function parseArgs(argv) {
  const out = { pr: null, repo: null, config: DEFAULT_CONFIG, stateFile: null, dump: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[(i += 1)];
    if (a === '--pr') out.pr = next();
    else if (a === '--repo') out.repo = next();
    else if (a === '--config') out.config = next();
    else if (a === '--state-file') out.stateFile = next();
    else if (a === '--dump') out.dump = next();
    else throw new IssueQueueError('BAD_ARGS', `Unknown argument \`${a}\`.`);
  }
  return out;
}

// -------------------------------------------------------------------- main

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = readConfig(args.config);
  // PRINTED AS EARLY AS IT CAN BE, which is after readConfig -- the mode is read
  // FROM that config, so `parseArgs` and `readConfig` refusals (BAD_ARGS,
  // BAD_CONFIG, NO_CONFIG) necessarily print no mode line. That is a stated
  // limit, not a closed hole: those two are broken-invocation errors, not
  // verdicts on a PR, and a contributor never triggers them.
  // CONTRIBUTING.md and the PR template point readers at this line instead of
  // restating the mode, so it has to survive the fail-closed paths too: every
  // throw in normalisePullRequest (NO_AUTHOR on a deleted account,
  // ISSUES_TRUNCATED, NO_CLOSING_ISSUES, a truncated label page) exits 1 even in
  // advisory mode. Printed later, a contributor hitting one of those saw a red
  // check, no mode line, and no document left saying the gate is advisory.
  console.log(
    `Mode: ${cfg.mode}${
      cfg.mode === 'advisory'
        ? ' (a failing VERDICT prints but does not fail this job; a REFUSAL still does)'
        : ''
    }`,
  );

  let payload;
  if (args.stateFile) {
    // Offline mode: a captured GraphQL payload standing in for the read. It
    // goes through the SAME `normalisePullRequest` and the SAME `evaluate` as
    // a live run, so the harness exercises the parser too -- a policy tested
    // over a hand-rolled shape the parser never produces is a policy tested
    // against itself.
    payload = JSON.parse(readFileSync(args.stateFile, 'utf8'));
  } else {
    if (!args.pr) {
      throw new IssueQueueError('BAD_ARGS', 'Pass `--pr <number>` (or `--state-file` for tests).');
    }
    const repo = args.repo ?? process.env.GITHUB_REPOSITORY;
    if (!repo) {
      throw new IssueQueueError(
        'NO_REPO',
        'Pass `--repo owner/name` or set GITHUB_REPOSITORY. Guessing it would mean adjudicating ' +
          'a repository this gate never confirmed.',
      );
    }
    payload = fetchPayload({ repo, pr: args.pr });
    // #4147: a second round trip, taken only when the first could not already pass.
    const fail = (reason, message) => { throw new IssueQueueError(reason, message); };
    payload.refIssues = fetchRefIssuesIfNeeded({ payload, repo, spawn: spawnSync, fail });
  }
  if (args.dump) writeFileSync(args.dump, JSON.stringify(payload, null, 2));

  const pr = normalisePullRequest(payload);
  console.log(`PR #${pr.number} by \`${pr.author}\` — ${pr.title}`);
  console.log(`PR labels: ${pr.labels.length > 0 ? pr.labels.join(', ') : '(none)'}`);
  console.log(
    `Closing issue references: ${
      pr.issues.length > 0 ? pr.issues.map((i) => `#${i.number}`).join(', ') : '(none)'
    }`,
  );
  console.log(
    `Label authority required: ${cfg.requireLabelAuthority} (authorities: ${
      [...cfg.labelAuthorities].join(', ') || '(none)'
    })`,
  );
  console.log('');

  const { ok, lines } = evaluate({ pr, cfg });
  for (const l of lines) console.log(l);

  // ADVISORY GATES THE EXIT CODE AND NOTHING ELSE. The verdict above is printed
  // identically in both modes, so the rollout cannot quietly change what the gate
  // SAYS -- only whether saying it fails the job. That matters because advisory
  // is a transition state: it shipped that way so 30 in-flight PRs from an active
  // contributor did not all turn red on the day the rule arrived, and the flip to
  // enforcing is a one-word config edit reviewed like any other.
  if (!ok && cfg.mode === 'advisory') {
    console.log('');
    console.log(
      'ADVISORY MODE: the finding above does not fail this job. Set `mode` to ' +
        '"enforcing" in scripts/issue-queue.config.json once the queue is stocked.',
    );
    process.exit(0);
  }
  process.exit(ok ? 0 : 1);
}

if (isMainEntry(import.meta.url)) {
  try {
    main();
  } catch (err) {
    if (err instanceof IssueQueueError) {
      console.error(`❌ ${err.reason}: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
