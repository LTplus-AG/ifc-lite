/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What counts as a posted review, for `scripts/check-review-posted.mjs`: the
 * reviewer config, the comment payload flattened across all three surfaces, and
 * the verdict over it. Pure apart from reading the config file, so every
 * branch runs without a network. The GitHub reads and the poll are in
 * ./review-posted-github.mjs; the gate keeps the CLI and the exit code, and its
 * header documents the failure classes.
 */

import { readFileSync } from 'node:fs';
// ONE HOME FOR "which commit did this row see" (#3729), shared with post-review.
import { wroteAtCommit } from './review-provenance.mjs';
import { droppedVerdict } from './review-dropped-verdict.mjs';
import { MARKER_RE, MARKER_SHAPE, certifiesDiff, verdictLines } from './review-marker.mjs';

/**
 * A page cap that is REAL. `gh api --paginate` follows Link headers to
 * exhaustion, so a guard applied after that call bounds nothing and merely turns
 * a fully-read busy PR into a permanent refusal it can never clear. The fetch
 * in ./review-posted-github.mjs is explicitly paged, and this is the number of
 * pages it will walk before refusing -- so the limit the message names is the
 * limit that exists.
 */
const COMMENT_KEYS = ['issueComments', 'reviewComments', 'reviews'];

export const MAX_PAGES = 10;
export const PER_PAGE = 100;

export class ReviewPostedError extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

/** @param {string} login */
export function normaliseLogin(login) {
  return String(login ?? '')
    .toLowerCase()
    .replace(/\[bot\]$/, '')
    .replace(/^app\//, '');
}

/** @param {string} path */
export function readConfig(path) {
  // Read once and branch on the error code, rather than stat-then-read.
  // `existsOrThrow` exists for gates that DISCOVER paths by walking, where a
  // false from `existsSync` silently drops a package from an audit. Here the
  // file is opened on the next line and `readFileSync` already separates ENOENT
  // from EACCES, so the extra syscall bought a TOCTOU window and a second throw
  // site and nothing else.
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ReviewPostedError(
        'NO_CONFIG',
        `Config \`${path}\` is missing. A missing reviewer list is NOT an empty one: with no ` +
          'expected authors this gate would accept a marker from anybody, so it refuses instead.',
      );
    }
    throw new ReviewPostedError('BAD_CONFIG', `Cannot read config \`${path}\`: ${err.code || err.message}.`);
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (err) {
    throw new ReviewPostedError('BAD_CONFIG', `Config \`${path}\` is not valid JSON: ${err.message}`);
  }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new ReviewPostedError(
      'BAD_CONFIG',
      `Config \`${path}\` parsed as ${cfg === null ? 'null' : Array.isArray(cfg) ? 'an array' : typeof cfg}, ` +
        'not an object. Reaching for a key on it would throw a TypeError past the caller\'s catch and ' +
        'print a stack trace instead of a remedy.',
    );
  }
  if (!Array.isArray(cfg.expectedAuthors) || cfg.expectedAuthors.length === 0) {
    throw new ReviewPostedError(
      'BAD_CONFIG',
      `\`expectedAuthors\` in \`${path}\` must be a non-empty array of GitHub logins. ` +
        'Not defaulted: an empty list would make every PR pass on any comment.',
    );
  }
  if (cfg.mode !== 'advisory' && cfg.mode !== 'enforcing') {
    throw new ReviewPostedError(
      'BAD_CONFIG',
      `\`mode\` in \`${path}\` must be "advisory" or "enforcing"; found ${JSON.stringify(cfg.mode)}. ` +
        'There is no default: a missing mode is a broken config, not a request for the lenient one.',
    );
  }
  return {
    // Carried through explicitly. This return is an allowlist, not a spread, so a
    // key validated above but omitted here reads as `undefined` at the call site
    // while validation still passes -- a knob that silently does nothing.
    mode: cfg.mode,
    expectedAuthors: new Set(cfg.expectedAuthors.map(normaliseLogin)),
  };
}

/**
 * Every comment body on the PR, from the issue-comment and review-comment
 * surfaces both, because the reviewer may post as either and a gate that reads
 * only one surface is blind exactly where the other is used.
 *
 * Pure over an already-fetched payload so the harness can drive every branch
 * without a network, a token, or a real PR. The harness reaches it through
 * `--state-file`, not through an import.
 *
 * @returns {{ author: string, body: string, surface: string,
 *             raw: object | null }[]} `raw` is the untouched API row for an
 *   inline comment and `null` for an issue comment, which has no anchor at all.
 *   It is carried rather than adjudicated -- see the note at the push below.
 */
export function normaliseComments(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new ReviewPostedError('NO_PAYLOAD', 'No comment payload to adjudicate.');
  }
  const out = [];
  for (const key of COMMENT_KEYS) {
    const list = payload[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      throw new ReviewPostedError('BAD_PAYLOAD', `\`${key}\` is present but is not an array.`);
    }
    if (payload.truncated?.includes(key)) {
      throw new ReviewPostedError(
        'COMMENTS_TRUNCATED',
        `\`${key}\` still had more pages after ${MAX_PAGES} x ${PER_PAGE} entries, so the marker ` +
          'may be on a page this gate never read. Refusing to report "not posted" for a list it ' +
          'could not finish reading. REMEDY: raise MAX_PAGES, or narrow what the reviewer posts.',
      );
    }
    for (const c of list) {
      out.push({
        author: normaliseLogin(c?.user?.login ?? c?.author?.login),
        body: String(c?.body ?? ''),
        surface: key,
        // THE RAW ROW, CARRIED RATHER THAN ADJUDICATED HERE. `writtenAtSha` is
        // read through `inlineCommentAnchors` at the one place that counts
        // findings, AFTER the author scope -- see `evaluate`. Reading it here
        // would refuse the whole gate over a malformed comment by someone this
        // check never counts, which is the blast radius `staleReviews` already
        // rules out in as many words ("scope FIRST, then validate").
        raw: key === 'reviewComments' ? c : null,
      });
    }
  }
  // Same list the loop walks. These had drifted: the loop read three surfaces
  // and the guard checked two, so a payload carrying only an empty `reviews` was
  // NO_PAYLOAD while a non-empty one was first-class.
  if (out.length === 0 && !COMMENT_KEYS.some((k) => payload[k] !== undefined)) {
    throw new ReviewPostedError('NO_PAYLOAD', 'Payload carried no comment lists at all.');
  }
  return out;
}

/**
 * The verdict. `ok` is true only when an expected author posted a well-formed
 * marker naming exactly `headSha`.
 *
 * @returns {{ ok: boolean, full: boolean, verdict: string, lines: string[] }}
 *   TWO QUESTIONS, and each has exactly one consumer.
 *
 *   `ok` is "should this check go red" -- the exit code, modulated by `mode`.
 *   check-review-posted.mjs's `main()` also writes it out as the `covered=`
 *   step output claude-review.yml dedups on (`steps.dedup.outputs.covered`,
 *   which gates every later step in that job): a verdict this function
 *   reaches at all -- red or green -- means a marker naming this head exists
 *   and the lane has run, so `covered` is `ok` itself, not a field this
 *   function needs to compute separately. There USED TO be a third, `covered`,
 *   returned alongside `ok` and always equal to it at every one of this
 *   function's five return sites -- one field asserting what the other already
 *   said.
 *
 *   `full` is "was the WHOLE diff reviewed", and it is the stand-down decision:
 *   review-posted.yml turns it into the `llm-reviewed` label, which is what
 *   .coderabbit.yaml reads to stay off the PR. It is false on two shapes that
 *   are nonetheless `ok`: `nothing-to-review`, because nothing read the diff at
 *   all, `clean-by-judge` (#3862), because the reviewer's own verdict was
 *   `findings` and no per-class pass ever stood behind the empty result, and
 *   any marker carrying `omitted>0` (#3679), because nothing read the omitted
 *   files. `certifiesDiff` in ./review-marker.mjs owns the first two.
 */
export function evaluate({ comments, cfg, headSha }) {
  const lines = [];
  const mine = comments.filter((c) => cfg.expectedAuthors.has(c.author));

  if (mine.length === 0) {
    lines.push(
      `❌ NOT_POSTED: no comment on this PR from any expected reviewer ` +
        `(${[...cfg.expectedAuthors].join(', ')}).`,
      '   The review job\'s exit code is NOT evidence: claude-code-action #1644 exits success after',
      '   a partial run, and #1679 exits 0 after failing to post every comment (reported as forty',
      '   consecutive runs logging `Posted 0/N`). Both are open.',
      // ONE ENTRY, not two. An exempt run filters `REMEDY:` lines out, and a
      // remedy split across two array entries loses its head and prints the
      // tail -- dangling prose that still said "rather than re-running
      // indefinitely" beside an exemption saying no re-run can help. Caught in
      // review; the test could not see it because it asserted only that no line
      // STARTS with REMEDY.
      '   REMEDY: re-run the review job. If it recurs, read the run log for `Posted 0/N` or a low ' +
        '`num_turns` and attach it to the upstream issue rather than re-running indefinitely.',
    );
    return { ok: false, full: false, verdict: 'NOT_POSTED', lines };
  }

  const markers = [];
  let sawUnparseable = false;
  for (const c of mine) {
    const m = MARKER_RE.exec(c.body);
    if (m) markers.push({ sha: m[1], verdict: m[2], count: Number(m[3]), omitted: m[4] ? Number(m[4]) : 0 });
    // Only an ATTEMPTED marker counts as malformed: an HTML comment carrying the
    // token but not parsing. A prose mention of the token is not a broken marker
    // writer, and the two have different remedies -- "fix the writer" versus
    // "re-run the job" -- so conflating them points the reader at the wrong fix.
    else if (/<!--[^>]*ifc-lite-review/.test(c.body)) sawUnparseable = true;
  }

  if (markers.length === 0) {
    lines.push(
      sawUnparseable
        ? '❌ MARKER_MALFORMED: an expected reviewer commented and its marker did not parse.'
        : '❌ NOT_POSTED: an expected reviewer commented, but no comment carries a review marker.',
      '   A comment without a marker is not a completed review: the marker is written at the END',
      '   of a successful post, so its absence is exactly the partial-run shape #1644 describes.',
      '   Treated as absence rather than as a pass, on purpose.',
      '   REMEDY: ' +
        (sawUnparseable
          ? `fix the reviewer's marker writer; the expected form is ${MARKER_SHAPE}.`
          : 're-run the review job.'),
    );
    return { ok: false, full: false, verdict: sawUnparseable ? 'MARKER_MALFORMED' : 'NOT_POSTED', lines };
  }

  // THE NEWEST MARKER FOR THIS HEAD, NOT THE FIRST -- fetch order, the sense STALE_REVIEW below
  // already uses. Reading the first let a `dropped` marker outrank the re-run that cleared it (#3828).
  const match = markers.findLast((m) => m.sha === headSha);
  if (!match) {
    lines.push(
      `❌ STALE_REVIEW: the most recent marker this gate read names ${markers[markers.length - 1].sha.slice(0, 9)}, ` +
        `but this PR's head is ${headSha.slice(0, 9)}.`,
      '   A review of an earlier head has not reviewed this diff. A comment\'s `commit_id` cannot',
      '   settle this either: GitHub relocates that field onto a later head (#3729), with or without',
      '   a force-push, so only the marker the reviewer wrote at review time says which commit it',
      '   read. ("Most recent" is fetch order, not timestamp: this gate reads none, so it claims none.)',
      '   REMEDY: re-run the review job against the current head.',
    );
    return { ok: false, full: false, verdict: 'STALE_REVIEW', lines };
  }

  // #3775, and the one verdict that is not `ok`. See lib/review-dropped-verdict.mjs.
  if (match.verdict === 'dropped') return droppedVerdict(headSha);

  // THE #1679 CROSS-CHECK. A marker claiming `verdict=findings count=N` while N
  // findings never reached the PR is precisely the shape #1679 describes: the
  // summary posts, the inline comments drop, `Posted 0/N` is logged, and the job
  // exits 0. The docblock cites that bug as founding case law, so the gate has to
  // be able to see it rather than trusting the count the marker asserts.
  //
  // Counted across every comment from an expected author EXCEPT the marker's own
  // carrier, since a summary comment is not itself a finding.
  if (match.verdict === 'findings') {
    // COUNTED FROM INLINE COMMENTS ON THIS HEAD ONLY. An earlier version counted
    // every non-carrier comment from an expected author, which made the check
    // inert on most PRs here: benchmark.yml posts a summary comment as
    // `github-actions` on any PR touching rust/, packages/, apps/viewer/ or
    // Cargo.*, and that one comment satisfied `others >= 1` forever. Stale
    // findings from an earlier head did the same. Both let a marker claiming
    // three findings pass with all three dropped -- the exact #1679 shape the
    // check exists to catch.
    //
    // AND COUNTED FROM `original_commit_id`, NOT `commit_id` (#3729). The prose
    // above was already right; the FIELD was wrong -- a finding from an earlier
    // head REPORTED this head and satisfied the very clause this paragraph says
    // it must not. The measurement is in scripts/lib/review-provenance.mjs.
    const posted = comments.filter(
      (c) =>
        c.surface === 'reviewComments' &&
        cfg.expectedAuthors.has(c.author) &&
        // SCOPED FIRST, THEN READ. `inlineCommentAnchors` refuses an
        // unreadable row, and only a row this check would have COUNTED may
        // take the gate down.
        wroteAtCommit(c.raw, headSha),
    ).length;
    if (posted === 0) {
      lines.push(
        `❌ FINDINGS_NOT_POSTED: the marker claims ${match.count} finding(s) for ` +
          `${headSha.slice(0, 9)}, and no inline finding from an expected reviewer is anchored to it.`,
        '   This is the #1679 shape exactly: the summary posts, the inline comments drop, the run',
        '   logs `Posted 0/N`, and the job exits 0. The count in the marker is the reviewer\'s own',
        '   claim; this is the check that it is true.',
        '   Only INLINE comments on THIS head count. A summary comment is not a finding, and a',
        '   finding on an earlier head is not a finding on this diff.',
        '   REMEDY: re-run the review job. If it recurs, the run log will show `Posted 0/N`; ' +
          'attach it to claude-code-action#1679 rather than re-running indefinitely.',
      );
      return { ok: false, full: false, verdict: 'FINDINGS_NOT_POSTED', escapeHatch: null, lines };
    }
  }

  // WHAT EACH VERDICT MEANS is rendered by ./review-marker.mjs, beside the
  // grammar that defines the tokens and the `certifiesDiff` predicate the
  // `full` return below turns into the stand-down decision. Three answers to
  // "what does this token buy" kept in one file rather than three.
  lines.push(...verdictLines(match, headSha));
  // ABSENCE STAYS VISIBLE AT THIS SURFACE TOO. The marker's `omitted` count is
  // how a degraded review (#3679) says which part of the diff nothing vouches
  // for; swallowing it here would let a partial review read as a full one.
  if (match.omitted > 0) {
    lines.push(
      `   ⚠️ PARTIAL: ${match.omitted} changed file(s) were NOT shown to the reviewer -- too large to ` +
        'fit the model prompt, or too large for GitHub to return a patch for (#3679). The review comment ' +
        'names them; the verdict above covers only the files that were sent.',
      '   FULL=FALSE, therefore: nothing vouches for the omitted files, so CodeRabbit must NOT stand',
      '   down on this head. COVERED stays true, so re-triggering the lane will NOT re-review the',
      '   files that were sent and post their findings twice.',
      '   REMEDY: split the PR so every changed file fits the prompt, or review the named files by hand.',
    );
  }
  // A marker naming this head EXISTS, so `ok` is true here whatever the verdict
  // says: the lane has run and, via the gate's `main()` writing `covered=${ok}`,
  // must not run again on the same SHA.
  //
  // `full` is the other question. A `nothing-to-review` head was never READ --
  // the model never ran -- so standing CodeRabbit down on it would leave the PR
  // reviewed by NOBODY (raised by CodeRabbit on PR #3587). A PARTIAL head
  // (#3679) fails it for the same reason on the omitted slice: granting
  // `llm-reviewed` would stand CodeRabbit down on exactly the files this gate
  // has just announced nobody vouches for, the gate contradicting itself in the
  // same breath. Raised by CodeRabbit on PR #3688.
  //
  // BOTH STAY `ok`, and that is the correction to the first attempt at this.
  // Making a partial head's dedup key false fixed the stand-down and broke the
  // dedup: claude-review.yml gates its whole job on that output, so every
  // re-trigger of a partial head would re-run the model over the files that DID
  // fit and post their inline comments again.
  return {
    ok: true,
    full: certifiesDiff(match.verdict) && match.omitted === 0,
    verdict: 'REVIEW_POSTED',
    lines,
  };
}
