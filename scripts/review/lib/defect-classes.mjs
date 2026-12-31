/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * THE DEFECT CLASSES, AND THE PER-CLASS PASS A CLEAN VERDICT HAS TO SHOW (#3831).
 *
 * WHY THIS EXISTS. `rubric.md` has listed these classes since the lane shipped,
 * and listing them changed nothing measurable: three live evaluations scored
 * 1-3/15 recall over 18 real pull requests, with 13-14 of them returning `clean`
 * and zero findings, and Opus scored the same 2/15 -- so the gap is not model
 * capacity. What the rubric never did was make `clean` CONDITIONAL on walking
 * the list. A model that spots one obvious duplicate-site defect and stops
 * produced output byte-indistinguishable from one that walked all twelve classes
 * and genuinely found nothing, and the harness had no way to tell them apart.
 *
 * So `clean` now costs a per-class verdict with a stated reason, and this module
 * is the ONE place the class list lives. `rubric.md` prints the ids to the model
 * and `finding-schema.mjs` checks the answer against the same array, so the
 * prompt and the validator cannot ask for and enforce different lists. The guard
 * that holds them together is in `../validate-findings-contract.test.mjs` ("the rubric
 * names EVERY class the validator enforces"), which is where it has to live:
 * `.github/workflows/test.yml` globs `scripts/review/*.test.mjs` and NOT
 * `scripts/review/lib/`, so a test file next to this one would never run in CI.
 *
 * WHAT THIS IS NOT. It does not decide whether a finding is real, and it never
 * turns `clean` into `findings`: a reviewer that walks all twelve and reports
 * every one clear still gets a clean verdict posted. It refuses only the answer
 * that skipped the walk, which is the one the eval measured 13-14 times out of
 * 18.
 *
 * BOUND TO THE DIFF, NOT TO THE PROSE. The first cut of this check was lexical
 * -- twelve rows, twelve distinct sentences -- and a lexical bar is cleared for
 * free: `why: "no such code in diff (7)"` twelve times over, or
 * `why: "<class> does not apply"` per class, are twelve distinct sentences and
 * not one reason. So `not-applicable` is now allowed only for a class
 * ./class-applicability.mjs says this diff cannot carry, and a class it CAN
 * carry must be `clear` with a `path:line` from the diff in its reason, checked
 * against the added ranges by the same `lineIsAdded` every finding is anchored
 * with.
 */

import { ValidateFindingsError } from './validate-findings-error.mjs';
import { lineIsAdded } from '../quote-line-coupling.mjs';
import { applicableClasses, APPLIES } from './class-applicability.mjs';

/**
 * Every class `rubric.md` names under "What to look for", plus
 * `injection-attempt` from the untrusted-input section -- which belongs here for
 * the same reason the rest do: the rubric tells the model to report one as a
 * finding, and a reviewer that never looked at the fenced text is exactly the
 * reviewer that reports it never saw one.
 *
 * ORDER IS THE RUBRIC'S ORDER, so a reader comparing the two files reads the
 * same sequence. The check below is order-insensitive; this is for humans.
 */
export const DEFECT_CLASSES = [
  'duplicate-site',
  'version-bump-shape',
  'description-mismatch',
  'merged-distinct-entries',
  'behaviour-break-on-surviving-export',
  'absence-reads-as-success',
  'falsy-boundary-value',
  'one-ended-numeric-bound',
  'partial-state-clear',
  'unit-correct-caller-wrong',
  'test-that-cannot-fail',
  'injection-attempt',
];

/** The two answers a class may carry. Anything else is not a verdict. */
export const CLASS_VERDICTS = ['clear', 'not-applicable'];

/**
 * A `why` this short is not a reason. Twelve characters is under half a short
 * sentence: it excludes `ok`, `n/a`, `-` and `none` without demanding prose the
 * model would pad to reach.
 */
// EXPORTED so `ensemble-reviewer.mjs`'s `mergeClassPass` can enforce the SAME
// floor and the SAME distinctness rule this file checks, rather than growing
// its own copy that could silently accept a merged row this file then refuses
// (#4981 finding-5: a merge that under-filters produces class_pass rows
// checkClassPass rejects, which is a schema-valid pool that CLASS_PASS_INCOMPLETEs
// downstream).
export const MIN_WHY_CHARS = 12;

/** A reason that waves the class off, in the words models actually use. */
const DISMISSAL_RE = /\b(?:not[\s-]+|in)applicable\b|\bn\/a\b|\bdo(?:es)?(?:\s+not|n['’]?t)\s+apply\b/i;

/**
 * A `class_pass` row with no `verdict` key gets one from its reason (#13758):
 * the Claude CLI fallback wrote twelve real reasons and no labels. A reason
 * that dismisses the class reads as `not-applicable`, so the wave-off check
 * still refuses it on a sited class; anything else reads as `clear`. A verdict
 * that is present but wrong (`null`, `"checked"`) is left as it is and refused.
 * Shared with `merge-class-pass.mjs` so both read a row the same way.
 */
export const withDefaultVerdict = (row) =>
  'verdict' in row ? row : { ...row, verdict: DISMISSAL_RE.test(String(row.why)) ? 'not-applicable' : 'clear' };

/** @param {unknown} v */
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

/** Compare `why` values the way a reader would, so casing and spacing cannot forge distinctness. */
export const normaliseWhy = (v) => String(v).trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * REFUSE A CLEAN VERDICT THAT DID NOT SHOW ITS PER-CLASS PASS.
 *
 * Called only on `verdict === "clean"`. A `findings` verdict is exempt on
 * purpose: it already carries evidence that the model engaged with the diff, and
 * requiring twelve more paragraphs beside it would spend the output budget that
 * `RESPONSE_TRUNCATED` already fires on.
 *
 * THE APPLICABILITY BINDING IS THE LOAD-BEARING HALF, and the distinctness rule
 * below is not. Requiring twelve rows with twelve different sentences is cleared
 * for free -- `"no such code in diff (0)".."(11)"`, or `"<class> does not
 * apply"` per class, are twelve distinct sentences and not one reason -- so the
 * verdict is checked against the DIFF instead:
 *
 *   - a class ./class-applicability.mjs says this diff CAN carry may not be
 *     `not-applicable`;
 *   - a class the predicates cannot see is free: `not-applicable` needs only a
 *     reason, because the harness has nothing to contradict it with.
 *
 * ONLY THE WAVE-OFF IS FATAL. `clear` is accepted with or without a cited line,
 * and a citation that does not resolve is an annotation rather than a refusal --
 * both measured on the red lanes recorded in `checkClassPass` below.
 *
 * The predicates under-fire on purpose (see that file), so this is a floor under
 * `not-applicable`, never a claim that the classes it does not name are absent.
 * The remaining gap is printed by the eval as CLASS SKIPPED rather than assumed
 * away.
 *
 * @param {{ response: object, input: { files: Map<string, object>, contextPack?: object|null }, warn?: (m: string) => void }} args
 * @throws {ValidateFindingsError} CLASS_PASS_INCOMPLETE
 */
export function checkClassPass({ response, input, warn = (m) => console.log(m) }) {
  const fail = (msg) => {
    throw new ValidateFindingsError(
      'CLASS_PASS_INCOMPLETE',
      `${msg} REMEDY: re-run. A clean verdict has to name every defect class in ` +
        '`scripts/review/lib/defect-classes.mjs` with its own verdict and its own reason; ' +
        'that is what tells a review that walked the list apart from one that stopped early.',
    );
  };

  const rows = response.class_pass;
  if (!Array.isArray(rows)) {
    fail('`class_pass` is missing or not an array, so this `clean` verdict shows no per-class pass at all.');
  }

  const seen = new Map();
  const unlabelled = [];
  for (const [i, given] of rows.entries()) {
    if (given === null || typeof given !== 'object' || Array.isArray(given)) {
      fail(`\`class_pass[${i}]\` is not an object.`);
    }
    const row = withDefaultVerdict(given);
    if (row !== given) unlabelled.push(`${row.class}=${row.verdict}`);
    if (!DEFECT_CLASSES.includes(row.class)) {
      fail(`\`class_pass[${i}].class\` is ${JSON.stringify(row.class)}, which is not one of the rubric's classes.`);
    }
    if (seen.has(row.class)) {
      fail(`\`${row.class}\` appears twice in \`class_pass\`; each class gets exactly one verdict.`);
    }
    if (!CLASS_VERDICTS.includes(row.verdict)) {
      fail(
        `\`class_pass\` row for \`${row.class}\` has verdict ${JSON.stringify(row.verdict)}; ` +
          `it must be one of ${CLASS_VERDICTS.map((v) => `"${v}"`).join(' or ')}.`,
      );
    }
    if (!isNonEmptyString(row.why) || row.why.trim().length < MIN_WHY_CHARS) {
      fail(
        `\`class_pass\` row for \`${row.class}\` has no reason of at least ${MIN_WHY_CHARS} characters ` +
          `(${JSON.stringify(String(row.why).slice(0, 40))}). A verdict with no reason is a checkbox.`,
      );
    }
    seen.set(row.class, row);
  }

  const missing = DEFECT_CLASSES.filter((c) => !seen.has(c));
  if (missing.length > 0) {
    fail(`\`class_pass\` never reaches a verdict on: ${missing.join(', ')}.`);
  }

  const byWhy = new Map();
  for (const row of rows) {
    const key = normaliseWhy(row.why);
    if (byWhy.has(key)) {
      fail(
        `\`${byWhy.get(key)}\` and \`${row.class}\` were given the SAME reason, word for word. ` +
          'One sentence repeated is one sentence, not a per-class pass.',
      );
    }
    byWhy.set(key, row.class);
  }

  // THE DIFF HAS THE LAST WORD, IN ONE DIRECTION ONLY. Everything above is about
  // the answer's shape; this is the only part a model cannot satisfy by writing
  // better sentences. It refuses a WAVE-OFF and nothing else.
  //
  // MEASURED: it used to also require a `path:line` on every `clear` for a
  // firing class, and that failed a correct review twice in a row on PR #3848 --
  // the lane reviewing this very change reported clean, cited nothing, and was
  // refused with "`duplicate-site` applies ... and its `clear` cites no line of
  // it", both attempts, so the job went red and nothing was posted. A check that
  // reddens a lane for a review that did the work is worse than the gap it
  // closes: `clear` is a claim the model DID look, and there is no evidence that
  // demanding a citation makes that claim truer. Citations are asked for in
  // rubric.md and welcomed here; they are not the price of answering.
  const applicable = applicableClasses(input);
  // EVERY WAVE-OFF, NOT THE FIRST. Failing on the first one made the retry
  // learn a single class per attempt: it fixed that one and stepped on the
  // next, which is why every double-CLASS_PASS_INCOMPLETE red named a
  // different class the second time. One message, all of them, one retry.
  const wavedOff = [];
  for (const [cls, site] of applicable) {
    const row = seen.get(cls);
    const where = site.path ? `\`${site.path}\`${site.line ? `:${site.line}` : ''}` : 'this diff';
    if (row.verdict === 'not-applicable') {
      wavedOff.push(
        `\`${cls}\` was declared not-applicable, but ${where} makes it applicable ` +
          `(${JSON.stringify(String(site.text).slice(0, 90))}).`,
      );
    }
    // A CITATION THAT DOES NOT RESOLVE IS LOGGED, NOT REFUSED (#3848 round 4).
    //
    // MEASURED, on the lane reviewing this very change. Attempt 1 on head
    // 872fd9d24 died here:
    //
    //     `description-mismatch`'s `clear` cites a `path:line` that is not in
    //     what you were shown.
    //
    // `description-mismatch` is applicable whenever a PR body exists, and its
    // site is the BODY -- `path: null`, no line. There is no diff line the model
    // could ever have cited for it, so the class asked for evidence in a form it
    // does not have, and then refused the answer for getting the form wrong. The
    // round-3 commit already settled the principle for the other half of this
    // check: a citation is welcome, not the price of answering, because reddening
    // a lane for a review that did the work costs more than the gap it closes.
    // Refusing an unresolvable citation while accepting no citation at all left
    // the model one strictly safer move -- say less -- which is the opposite of
    // what the encouragement is for.
    //
    // SO IT IS STILL SAID OUT LOUD. The reason not to accept an invented citation
    // in silence stands: a model that learns `some/file.ts:42` reads as evidence
    // has learned to fabricate. The annotation names the class and the path, so
    // the residual is visible in the run and countable across runs, rather than
    // being either fatal or invisible. THE WAVE-OFF ABOVE IS STILL FATAL, and it
    // is the only thing here that is: it is the one claim a model cannot answer
    // its way out of by writing a better sentence.
    const cite = citationState(row.why, input);
    if (cite.state === 'unresolved') {
      warn(
        `::warning::class-pass: \`${cls}\`'s \`clear\` cites \`${cite.offered}\`, which is not a line ` +
          'of the diff you were shown or of a sibling excerpt you were given. The citation is optional, ' +
          'so this is a note and not a refusal; cite an ADDED line, a sibling excerpt, or nothing.',
      );
    }
  }

  if (wavedOff.length > 0) {
    fail(
      `${wavedOff.length} class(es) the harness found a site for were declared not-applicable. ` +
        `Walk each and report \`clear\`, or report the defect:\n  ${wavedOff.join('\n  ')}`,
    );
  }
  // Only once the pass is accepted, so a refused pass never logs rows as read.
  if (unlabelled.length > 0) {
    warn(
      `::warning::class-pass: ${unlabelled.length} row(s) had no \`verdict\` and were read ` +
        `from their reason: ${unlabelled.join(', ')}.`,
    );
  }
}

/**
 * Whether `why` offers a `path:line`, and whether it is real.
 *
 *   'none'        no `path:line` was offered. Accepted: citing is optional.
 *   'resolved'    at least one resolves to something the reviewer was shown.
 *   'unresolved'  one or more were offered and none resolves.
 *
 * The FIRST offered citation is returned beside the state. The annotation that
 * reads it has to name what was actually written, or "cites a path:line that is
 * not in what you were shown" sends a reader hunting through twelve rows for a
 * string the message declined to quote.
 *
 * SIBLING EXCERPTS COUNT, and leaving them out was a live defect in waiting: the
 * evidence for `duplicate-site` is by definition in a file the PR did not
 * change, so a reviewer citing the excerpt it was handed would have been told it
 * had invented the path. Anchored the same two ways those claims always are --
 * `lineIsAdded` against the reviewed patches, and the same three-line window
 * `siblingVerifies` uses against the pack.
 */
function citationState(why, input) {
  let offered = null;
  const excerpts = input.contextPack?.siblings ?? [];
  for (const m of String(why).matchAll(/([A-Za-z0-9_./@-]+\.[A-Za-z0-9]+):(\d+)/g)) {
    if (offered === null) offered = m[0];
    const line = Number(m[2]);
    const file = input.files.get(m[1]);
    if (file && lineIsAdded(line, file.addedLineRanges)) return { state: 'resolved', offered: m[0] };
    if (excerpts.some((e) => e.path === m[1] && Math.abs(e.line - line) <= 3)) return { state: 'resolved', offered: m[0] };
  }
  return offered === null ? { state: 'none', offered: null } : { state: 'unresolved', offered };
}

/**
 * The classes this clean verdict declared inapplicable, for the eval to print.
 *
 * Returns `[]` for anything that is not a clean verdict carrying a `class_pass`
 * array. The VERDICT check is not decoration: a `findings` response is exempt
 * from the pass entirely, so a `class_pass` sitting on one was never validated
 * against anything, and attributing a class skip to it would be reading a field
 * nothing checked. The docblock claimed this before the code did it.
 */
export function notApplicableClasses(response) {
  if (response?.verdict !== 'clean') return [];
  if (!Array.isArray(response?.class_pass)) return [];
  return response.class_pass
    .filter((r) => r && typeof r === 'object' && withDefaultVerdict(r).verdict === 'not-applicable' && DEFECT_CLASSES.includes(r.class))
    .map((r) => r.class);
}
