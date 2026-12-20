#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Assemble exactly what the reviewer is allowed to see, and record what it was
 * NOT shown.
 *
 * WHY THIS IS ITS OWN STEP. The reviewer runs as a pure function: delimited text
 * in, strict JSON out, no tools, no shell, no repository access. That is the
 * whole injection defence (a bash instruction planted in a PR was executed
 * against Anthropic's own review action, CVSS 9.4; CodeRabbit had an RCE via a
 * `rubocop.yml` in a PR). A model with no engine cannot be made to fire one. The
 * cost of that choice is that the prompt is the entire world the reviewer has,
 * so building it is a step with its own rules rather than a line in a workflow.
 *
 * WHAT IT REFUSES TO INCLUDE:
 *
 *   - THE PR TITLE. Attacker-controlled free text, and the exact field the
 *     CVSS 9.4 exploit used. The diff has to be included because it is the
 *     subject; the title does not, so it is not.
 *
 *     THE BODY IS NOW INCLUDED, deliberately, and this paragraph used to say it
 *     was refused. It is passed with `--body-file`, capped, fenced with a nonce,
 *     and labelled in the prompt as a claim to check rather than an instruction
 *     -- because "the description says X, the diff does Y" is a defect class the
 *     rubric now names, and one that is invisible without it. The title is still
 *     refused: it carries no such claim and buys nothing.
 *
 *     A safety comment that was true when written and quietly became false is
 *     the thing that gets a later reader to skip the guard it describes.
 *   - GENERATED AND VENDORED FILES. Measured on this repo, excluding them moves
 *     the mean diff by about 5%, so this is not a cost lever -- it is an
 *     attention lever. A lockfile in the prompt is 40k tokens of noise competing
 *     with the code under review.
 *
 * `unreviewable` carries {path, reason} OBJECTS rather than annotated strings.
 * That is not cosmetic: validate-findings.mjs refuses an input where a path
 * appears in BOTH `files` and `unreviewable`, and against annotated strings that
 * check can never match, so it would be an inert guard that reads as a live one.
 *
 * WHAT IT RECORDS RATHER THAN DROPS. GitHub omits `patch` on very large files.
 * Those files are listed by name in `unreviewable` instead of being silently
 * absent, because a reviewer that was never shown a file must not be able to
 * report it clean, and a downstream reader must be able to see the difference.
 * That is the same absence-reads-as-success rule the review gate enforces one
 * layer up.
 *
 * `addedLineRanges` is the load-bearing output. It is parsed from the hunk
 * headers (lib/patch-lines.mjs) and is what makes a finding's anchor
 * CHECKABLE: validate-findings.mjs refuses any finding whose line falls outside
 * an added range, which is how a hallucinated line number gets caught before
 * it reaches the PR.
 *
 * FAILURE CLASSES:
 *
 *   NO_FILES          The PR has no reviewable files. Exits non-zero: a review
 *                     of nothing is not a clean review, and the caller must
 *                     decide, not this script.
 *                     REMEDY: nothing to do; the lane should skip this PR.
 *   REVIEW_TOO_LARGE  Total patch text over MAX_PATCH_BYTES.
 *                     REMEDY: split the PR. Below the cap the lane DEGRADES
 *                     instead (see `fitFilesToPrompt` in lib/prompt-fit.mjs):
 *                     it reviews the highest-priority files that fit and
 *                     records the rest as unreviewable, so a near-cap PR gets a
 *                     partial review with a marker instead of a MODEL_ERROR red
 *                     that no re-run can clear (#3679).
 *   NOTHING_FITS      Nothing at all fits the model prompt: one file's patch is
 *                     bigger than the whole prompt, or the paths alone fill it.
 *                     A SKIP, not a failure, and that is the distinction from
 *                     REVIEW_TOO_LARGE: no re-run can clear it, so failing the
 *                     job here would leave a red that only splitting the PR
 *                     removes while the gate tells you to re-run. The lane
 *                     posts `nothing-to-review` instead, which leaves the head
 *                     covered for dedup and NOT full, so CodeRabbit still reads
 *                     the PR. Same handling as NO_FILES, same reason.
 *   GH_*              Propagated from lib/gh.mjs. All fail closed.
 *
 * STATED HOLES:
 *
 *   1. The reviewer sees a DIFF, not the repository. It cannot know that a
 *      symbol removed here is used elsewhere. The rubric forbids claims that
 *      depend on unseen files for exactly this reason, and the deterministic
 *      gates own the cross-file questions.
 *   2. The exclude list is a fixed list, not a `.gitattributes` read. A newly
 *      generated artifact is included until someone adds it here.
 *   3. Renames and deletions carry no `patch` for the old path, so a defect
 *      whose evidence is what USED to be there is invisible to this reviewer.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { isExcluded } from './input-exclusions.mjs';
export { EXCLUDED, isExcluded } from './input-exclusions.mjs';
import {
  buildPack,
  retrievalFailed,
  retrievalFailedMessage,
  SHALLOW_CHECKOUT_REMEDY,
} from './build-context-pack.mjs';
import { MAX_PROMPT_BYTES } from './lib/prompt-budget.mjs';
import { gh, GhError } from '../lib/gh.mjs';
import { addedLineRanges } from './lib/patch-lines.mjs';
import { fitFilesToPrompt } from './lib/prompt-fit.mjs';
import {
  OMITTED_FOR_PROMPT_REASON,
  UNREVIEWABLE_NO_CONTENT,
  UNREVIEWABLE_UNREAD,
  isUnread,
} from './lib/unreviewable-rows.mjs';
// The review-posted gate's pager, not a second copy of it. An earlier version here duplicated
// it MINUS the one thing it exists for: the probe past a full final page. A PR
// with exactly MAX_PAGES x PER_PAGE files was therefore fully read and then
// refused as truncated -- the permanent unclearable refusal pageAll's own
// comment says was moved rather than fixed.
import { pageAll } from '../lib/review-posted-github.mjs';
import { omittedByTier } from './lib/review-priority.mjs';

/**
 * 600 KB of patch text; the largest PR observed on this repo is ~427 KB. This is
 * the REFUSAL bound, not the review bound: a diff under it that still cannot fit
 * the model prompt (MAX_PROMPT_BYTES is smaller than this, measured at ~1.95
 * bytes per token -- #3679) is DEGRADED by `fitFilesToPrompt`
 * (lib/prompt-fit.mjs) rather than refused. Do not lower this to "fix" a prompt
 * overrun: that makes the lane refuse PRs it used to review, the trade already
 * made and reverted once here.
 *
 * "DEGRADED, NEVER REFUSED" IS NOT TRUE OF EVERY SUB-CAP DIFF, and this said it
 * was. Degrading means reviewing the files that fit; a PR whose ONE file is
 * 500 KB has no such subset, because a 500 KB patch does not fit a 390,000-byte
 * prompt however the budget is arithmetic'd. No raise to this constant changes
 * that -- MAX_PROMPT_BYTES is the binding number. What the lane owes that PR is
 * an honest posted marker rather than a red, which is what NOTHING_FITS is for.
 */
export const MAX_PATCH_BYTES = 600 * 1024;

const PER_PAGE = 100;
const MAX_PAGES = 10;



export class BuildInputError extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Pure over an already-fetched file list, so every branch is reachable in tests
 * without a network.
 *
 * `changedPaths` is every path the PR touches, a rename's old path included,
 * whatever bucket it lands in. The sibling search reads it, because a sibling is
 * a site the PR did NOT touch, and rebuilding it from the buckets lost the
 * excluded ones (#8876, #9027).
 *
 * @returns {{ headSha: string, files: object[], unreviewable: {path: string, reason: string, kind: string}[], excluded: string[], changedPaths: string[] }}
 */
export function buildInput(fileRows, headSha) {
  const candidates = [];
  const unreviewable = [];
  const excluded = [];
  const changedPaths = [];
  let bytes = 0;

  for (const row of fileRows) {
    const path = String(row?.filename ?? '');
    if (!path) continue;
    changedPaths.push(path);
    if (row?.previous_filename) changedPaths.push(String(row.previous_filename));
    if (isExcluded(path)) {
      excluded.push(path);
      continue;
    }
    if (row?.status === 'removed') {
      // No new-file content to anchor a comment to.
      unreviewable.push({ path, reason: 'deleted', kind: UNREVIEWABLE_NO_CONTENT });
      continue;
    }
    if (typeof row?.patch !== 'string' || row.patch === '') {
      // GitHub omits `patch` on very large files. Recorded, never silently
      // dropped: a file the reviewer was not shown must not be reportable as
      // clean, and the reader has to be able to see which those were.
      //
      // `status === 'renamed'` used to be the whole test for "no content
      // changed", which is wrong: GitHub sets `status: 'renamed'` on a rename
      // PLUS an edit too, and that row can be just as oversized as a modified
      // file's -- its patch was declined for the same reason, not because the
      // rename carried no content. `changes` (GitHub's additions+deletions
      // count for the row) is what actually says whether anything changed;
      // `status` only says whether the path moved. A pure rename has
      // `changes === 0`. A rename-plus-edit does not, and its missing patch is
      // an OMISSION the marker must disclose exactly like a too-large modified
      // file's.
      //
      // GitHub also omits `patch` for binary content, `changes` included --
      // and the extension list above cannot enumerate every binary format a
      // repo will ever add, so `changes === 0` is the general discriminator: a
      // row with nothing to diff was never withheld from the reviewer, whether
      // that is because it renamed cleanly or because it has no textual form.
      //
      // `changes === 0` is checked with STRICT equality on purpose: a row
      // whose `changes` field is missing entirely (never sent by GitHub's real
      // API, but seen in older fixtures here) falls through to the UNREAD
      // branch rather than being read as "no changes" -- silence about the
      // count is not the same claim as a counted zero, and defaulting it to
      // zero would misclassify exactly the too-large row this branch exists
      // to catch.
      const renamed = row?.status === 'renamed';
      const noContent = row?.changes === 0;
      unreviewable.push(
        noContent
          ? {
              path,
              reason: renamed ? 'a pure rename: no content changed' : 'binary or no textual change',
              kind: UNREVIEWABLE_NO_CONTENT,
            }
          : { path, reason: 'no patch returned (too large)', kind: UNREVIEWABLE_UNREAD },
      );
      continue;
    }
    bytes += Buffer.byteLength(row.patch, 'utf8');
    if (bytes > MAX_PATCH_BYTES) {
      throw new BuildInputError(
        'REVIEW_TOO_LARGE',
        `Patch text exceeds ${MAX_PATCH_BYTES} bytes at \`${path}\`. Below this cap the lane degrades ` +
          'to reviewing whatever the priority fit (production, tests, docs/config, then evidence) keeps ' +
          'within the model prompt and names the ' +
          'rest in the omitted list; past it there is no such guarantee left to make -- a diff this ' +
          'size has no evenly-sized-file assumption to fall back on, so no fixed fraction of it can be ' +
          'promised read. REMEDY: split the PR.',
      );
    }
    candidates.push({ path, patch: row.patch });
  }

  if (candidates.length === 0) {
    throw new BuildInputError(
      'NO_FILES',
      'No reviewable files after exclusions. A review of nothing is not a clean review, so this ' +
        'refuses rather than emitting an empty input the reviewer would confidently pass. ' +
        'REMEDY: the lane should skip this PR; nothing here needs fixing.',
    );
  }

  const { kept, omitted, budget } = fitFilesToPrompt(candidates, unreviewable, excluded);
  if (kept.length === 0) {
    // NAME THE CAUSE THAT ACTUALLY BIT. One message covered both and was false
    // about one of them: 2,000 files totalling 26 KB of patch were refused with
    // "no single file's patch fits", which was wrong about every one of them.
    // The two failures have different remedies, so telling them apart is not
    // cosmetic.
    const smallest = Math.min(...candidates.map((c) => Buffer.byteLength(c.patch, 'utf8')));
    const why =
      budget <= 0
        ? `Listing this PR's ${candidates.length} changed file(s), with the capped excluded-file section, fills the ${MAX_PROMPT_BYTES}-byte model ` +
          'prompt before a single patch is added, so there is no room to review any of them. It is the ' +
          'FILE COUNT, not the diff: the paths alone do not fit.'
        : `No single file's patch fits the ${budget} bytes left of the ${MAX_PROMPT_BYTES}-byte model ` +
          `prompt; the smallest of the ${candidates.length} is ${smallest} bytes.`;
    throw new BuildInputError(
      'NOTHING_FITS',
      `${why} There is nothing to degrade to: a review that read none of the diff would be a clean ` +
        'verdict it never earned, so the lane posts a `nothing-to-review` marker instead of a review. ' +
        'That leaves the head covered for dedup and NOT full, so CodeRabbit still reads the PR, rather ' +
        'than red for a re-run that would fail identically. REMEDY: split the PR.',
    );
  }
  // RECORDED, NEVER SILENTLY DROPPED -- the same rule as the no-patch rows
  // above, and the reason is a CONSTANT so downstream can tell "dropped to fit
  // the prompt" from "GitHub sent no patch" and put it in the marker.
  for (const o of omitted) {
    unreviewable.push({ path: o.path, reason: OMITTED_FOR_PROMPT_REASON, kind: UNREVIEWABLE_UNREAD });
  }

  const files = kept.map(({ path, patch }) => ({ path, patch, addedLineRanges: addedLineRanges(patch) }));
  return { headSha, files, unreviewable, excluded, changedPaths };
}

function main() {
  const args = { pr: null, repo: process.env.GITHUB_REPOSITORY || null, sha: null, out: null, filesFile: null };
  const FLAGS = new Map([
    ['--pr', 'pr'],
    ['--repo', 'repo'],
    ['--sha', 'sha'],
    ['--out', 'out'],
    ['--base', 'base'],
    ['--body-file', 'bodyFile'],
    ['--files-file', 'filesFile'],
  ]);
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const key = FLAGS.get(argv[i]);
    if (!key) throw new BuildInputError('BAD_ARGS', `Unrecognised argument \`${argv[i]}\`.`);
    if (argv[i + 1] === undefined) throw new BuildInputError('BAD_ARGS', `\`${argv[i]}\` needs a value.`);
    args[key] = argv[i + 1];
    i += 1;
  }
  if (!args.sha || !/^[0-9a-f]{40}$/.test(args.sha)) {
    throw new BuildInputError('NO_SHA', 'Pass `--sha <40-hex>`, the head this review is for.');
  }
  if (!args.out) throw new BuildInputError('BAD_ARGS', 'Pass `--out <path>`.');

  let rows;
  if (args.filesFile) {
    rows = JSON.parse(readFileSync(args.filesFile, 'utf8'));
  } else {
    if (!args.pr || !args.repo) throw new BuildInputError('BAD_ARGS', 'Pass `--pr` and `--repo`.');
    const { rows: fetched, truncated } = pageAll((page, perPage) =>
      gh(
        ['api', `repos/${args.repo}/pulls/${args.pr}/files?per_page=${perPage}&page=${page}`, '--method', 'GET'],
        `the PR file list page ${page}`,
        BuildInputError,
      ),
    );
    if (truncated) {
      throw new BuildInputError(
        'FILES_TRUNCATED',
        `The PR has more than ${MAX_PAGES * PER_PAGE} files, so this script never saw all of them. ` +
          'Refusing rather than reviewing a prefix and reporting it as the whole. REMEDY: split the PR.',
      );
    }
    rows = fetched;
  }

  const input = buildInput(rows, args.sha);
  const omittedRows = input.unreviewable.filter(isUnread);
  if (omittedRows.length > 0) {
    console.log(
      `::warning::review-input: PARTIAL REVIEW -- ${omittedRows.length} file(s) were not shown to the ` +
        'reviewer, dropped to fit the model prompt (#3679) or refused a patch by GitHub for being too ' +
        'large. They are recorded as unreviewable and the posted marker will name them; nothing ' +
        `vouches for those files. Omitted by tier: ${omittedByTier(omittedRows.map((u) => u.path))}.`,
    );
  }
  // THE CONTEXT PACK. Built here, in the harness, never by the model.
  //
  // Optional: without --base the lane behaves exactly as it did before, which
  // keeps every existing caller (and the eval harness) working unchanged. When
  // a base IS given, retrieval failures degrade to a smaller pack rather than
  // failing the review -- a lane that goes red because a grep found nothing
  // would be worse than one that reviews with less evidence, and the pack
  // records what it dropped either way.
  if (args.base) {
    let body = null;
    if (args.bodyFile) {
      try { body = readFileSync(args.bodyFile, 'utf8'); } catch { body = null; }
    }
    try {
      // The pack sizes itself from what the diff already spent, so the two
        // together stay under one ceiling without the diff ever losing room.
        const patchBytes = input.files.reduce((n, f) => n + Buffer.byteLength(f.patch, 'utf8'), 0);
        input.contextPack = buildPack(input, { baseRef: args.base, body, patchBytes });
      const p2 = input.contextPack;
      console.log(
        `context-pack: ${p2.siblings.length} sibling excerpt(s), ${p2.fileEvidence.length} file(s) in full` +
          (p2.body ? ', description included' : '') +
          (p2.truncated.length ? `, omitted for size: ${p2.truncated.join('; ')}` : ''),
      );
      // AN EMPTY PACK IS A FAULT REPORT, NOT A QUIET ZERO. `0 sibling excerpt(s),
      // 0 file(s)` is what a PR with no siblings logs AND what a shallow checkout
      // logs -- and the shallow checkout is what production had, so the pack was
      // empty on every pull request while this line read perfectly normal.
      if (retrievalFailed(p2, input.files.length)) {
        console.log(
          `::warning::context-pack: ${retrievalFailedMessage(input.headSha, input.files.length)} ` +
            `${SHALLOW_CHECKOUT_REMEDY} The review continues from the diff alone.`,
        );
      }
    } catch (err) {
      console.log(`context-pack: unavailable (${err?.message ?? 'unknown'}); reviewing from the diff alone`);
    }
  }

  writeFileSync(args.out, JSON.stringify(input, null, 2));
  console.log(
    `review-input: ${input.files.length} file(s), ${input.unreviewable.length} unreviewable, ` +
      `${input.excluded.length} excluded, head ${args.sha.slice(0, 9)}`,
  );
  if (input.unreviewable.length > 0) {
    console.log('  NOT shown to the reviewer:');
    for (const u of input.unreviewable) console.log(`    - ${u.path} (${u.reason})`);
  }
}

if (isMainEntry(import.meta.url)) {
  try {
    main();
  } catch (err) {
    if (err instanceof BuildInputError || err instanceof GhError) {
      console.error(`❌ ${err.reason}: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
