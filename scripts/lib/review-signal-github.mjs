/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The GitHub reads behind `scripts/check-pr-review-signal.mjs`, split out of it:
 * the PR's head and rollup, commit statuses, check runs, the head commit time
 * and the review events. Every read goes through `gh`, which fails closed, so
 * an unreadable answer is a named error and never an empty result.
 */

import { spawnSync } from 'node:child_process';

import { ReviewSignalError, flattenCheckRunPages, flattenReviewPages } from './pr-review-signal.mjs';
import { isCommitTime } from './review-provenance.mjs';

/**
 * `gh` with fail-closed error handling. Anything other than a clean exit and
 * parseable JSON is an error with its own reason, never an empty result.
 *
 * @param {string[]} args
 * @param {string} what - what was being fetched, for the error text.
 */
function gh(args, what) {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (r.error) {
    throw new ReviewSignalError(
      'GH_UNAVAILABLE',
      `Could not spawn \`gh\` to fetch ${what}: ${r.error.message}. Without it this gate cannot ` +
        'see the rollup, and an unseen rollup is not a clean one.',
    );
  }
  if (r.status !== 0) {
    throw new ReviewSignalError(
      'GH_ERROR',
      `\`gh ${args.join(' ')}\` exited ${r.status} while fetching ${what}: ` +
        `${(r.stderr || '').trim() || '(no stderr)'}. A permissions failure and a clean PR are ` +
        'indistinguishable from the exit code alone, so this fails.',
    );
  }
  try {
    return JSON.parse(r.stdout);
  } catch (err) {
    throw new ReviewSignalError(
      'GH_BAD_JSON',
      `\`gh ${args.join(' ')}\` returned unparseable output while fetching ${what}: ${err.message}`,
    );
  }
}

/**
 * The PR's head SHA, fork flag, and rollup lane names.
 *
 * `repo` is REQUIRED, and is the same resolved value the commit-status reads
 * use. Leaving it optional is what let this read fall back to `gh`'s cwd remote
 * while the status reads used `--repo`: two reads, two repositories, one
 * verdict. There is no caller that legitimately wants that, so there is no
 * longer a way to ask for it.
 *
 * @param {{ pr: string, repo: string, selfName: string }} opts
 */
export function fetchPrState(opts) {
  const data = gh(
    [
      'pr',
      'view',
      opts.pr,
      '--json',
      'headRefOid,isCrossRepository,statusCheckRollup,baseRefName',
      '--repo',
      opts.repo,
    ],
    `PR #${opts.pr}`,
  );

  const sha = data.headRefOid;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new ReviewSignalError(
      'NO_HEAD_SHA',
      `PR #${opts.pr} returned no usable head SHA (\`${sha}\`). Every check below is keyed to that ` +
        'commit; without it nothing here means anything.',
    );
  }

  const rollup = Array.isArray(data.statusCheckRollup) ? data.statusCheckRollup : [];
  return {
    sha,
    isFork: data.isCrossRepository === true,
    baseRefName: typeof data.baseRefName === 'string' ? data.baseRefName : undefined,
    // This job's own lane is dropped. It is `in_progress` for as long as it is
    // asking the question, so leaving it in would make `rollupSettled` false
    // forever and turn every run into a full-budget wait ending in a timeout.
    lanes: rollup
      .map((c) => ({
        name: c.name ?? c.context ?? '',
        // `||`, not `??`: a check run that has not finished carries `conclusion: ""`.
        state: String(c.conclusion || c.state || c.status || '').toLowerCase(),
        workflow: c.workflowName,
        runId: Number(/\/actions\/runs\/(\d+)\//.exec(c.detailsUrl ?? '')?.[1]),
      }))
      .filter((c) => c.name !== opts.selfName),
  };
}

/**
 * Commit statuses WITH their descriptions. `gh pr view --json statusCheckRollup`
 * does not expose `description` for a `StatusContext`, which is exactly the
 * field the whole of part 2 turns on -- so this reads the commit-status API
 * directly rather than inferring a verdict from the state it does expose.
 *
 * @param {{ repo: string, sha: string }} opts
 */
export function fetchStatusDescriptions(opts) {
  const data = gh(
    ['api', `repos/${opts.repo}/commits/${opts.sha}/status`, '--jq', '.statuses'],
    `commit statuses for ${opts.sha}`,
  );
  if (!Array.isArray(data)) {
    throw new ReviewSignalError(
      'NO_STATUSES',
      `The commit-status API returned a non-array for ${opts.sha}. Refusing to read that as ` +
        '"no reviewer said anything".',
    );
  }
  return data.map((s) => ({
    name: s.context ?? '',
    state: String(s.state ?? '').toLowerCase(),
    description: s.description ?? null,
  }));
}

/**
 * Check runs WITH their output titles -- the reviewers that publish as a check
 * run rather than a commit status. Same fail-closed contract.
 *
 * @param {{ repo: string, sha: string }} opts
 */
export function fetchCheckRunDescriptions(opts) {
  // `--paginate --slurp`, for the same reason as the reviews walk and one that
  // is worse here: a truncated check-run read drops a reviewer CONTEXT, and a
  // dropped context is adjudicated by silence, not by a failure. `--jq` is not
  // available alongside `--slurp`, so the `.check_runs` projection moves into
  // `flattenCheckRunPages`, where the partial-walk refusal is testable.
  const pages = gh(
    [
      'api',
      '--paginate',
      '--slurp',
      `repos/${opts.repo}/commits/${opts.sha}/check-runs?per_page=100`,
    ],
    `check runs for ${opts.sha}`,
  );
  const data = flattenCheckRunPages(pages, `check runs for ${opts.sha}`);
  return data.map((c) => ({
    name: c.name ?? '',
    state: String(c.conclusion ?? '').toLowerCase(),
    description: c.output?.title ?? null,
  }));
}

/**
 * WHEN THE HEAD COMMIT WAS MADE -- the clock part 3 states its findings against
 * (#3729; see scripts/lib/review-provenance.mjs for why a clock is needed at
 * all). `commit.committer.date`, NOT `author.date`: a rebase rewrites the
 * committer date and leaves the author date at the original authoring time, and
 * it is the moment the commit CAME INTO EXISTENCE that bounds what read it.
 *
 * `git/commits/{sha}`, NOT `commits/{sha}`. The latter ships the commit's whole
 * file list with patches, and `--jq` filters CLIENT-side, so the body crosses
 * the wire regardless: measured on this repo 2026-09-03, 242,817 bytes against
 * 2,585 for the same field. Both resolve a FORK PR's head from the base repo --
 * checked on #2931, which returned the identical timestamp from either.
 *
 * Projected to an OBJECT rather than a bare `--jq '.committer.date'`, which
 * prints a raw string that is not JSON.
 *
 * `git/commits` TAKES A FULL 40-HEX SHA AND NOTHING ELSE -- it 404s on an
 * abbreviated one where `commits/{ref}` would resolve it. `state.sha` is
 * `headRefOid`, always 40 hex, so that is safe here and is the reason this must
 * not be repointed at a branch name or a short SHA.
 *
 * @param {{ repo: string, sha: string }} opts
 * @returns {string}
 */
export function fetchHeadCommittedAt(opts) {
  const data = gh(
    ['api', `repos/${opts.repo}/git/commits/${opts.sha}`, '--jq', '{committedAt:.committer.date}'],
    `commit ${opts.sha}`,
  );
  const at = data?.committedAt;
  if (!isCommitTime(at)) {
    throw new ReviewSignalError(
      'NO_HEAD_COMMIT_TIME',
      `The commit API returned ${JSON.stringify(at)} for ${opts.sha}'s committer date. Part 3 ` +
        'compares review evidence to that moment; without it a stale review and a current one ' +
        `are the same row. REMEDY: inspect git/commits/${opts.sha} (committer.date) and update ` +
        'fetchHeadCommittedAt if its shape changed; a re-run alone cannot fix a value that persists.',
    );
  }
  return at;
}

/**
 * Every review EVENT on the PR, across every page.
 *
 * PAGINATION IS NOT OPTIONAL HERE and is not left to a `per_page` guess. Part 3
 * asks which review is NEWEST, and the newest review is on the LAST page: a
 * single unpaginated read of a busy PR returns the oldest 30 and would compare
 * a stale `commit_id` on a PR whose newest review names the head exactly --
 * a false finding, in the one direction a gate must never fail. `--paginate`
 * follows the Link headers; `--slurp` keeps the page boundaries visible so a
 * short page cannot be mistaken for the end of a truncated walk.
 *
 * @param {{ repo: string, pr: string }} opts
 * @returns {Array<object>}
 */
export function fetchReviews(opts) {
  const pages = gh(
    [
      'api',
      '--paginate',
      '--slurp',
      `repos/${opts.repo}/pulls/${opts.pr}/reviews?per_page=100`,
    ],
    `reviews for PR #${opts.pr}`,
  );
  return flattenReviewPages(pages, `\`repos/${opts.repo}/pulls/${opts.pr}/reviews\``);
}
