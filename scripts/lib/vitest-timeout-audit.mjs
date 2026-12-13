#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #2948: a reliable answer to "does this vitest `it`/`test` call carry an
 * explicit timeout" — reliable meaning it does not fall for either mistake
 * that was actually made while fixing #2947:
 *
 *   - a grep for `}, 60_000);` (the TRAILING form) scores a test written as
 *     `it(name, { timeout: 60_000 }, fn)` (the OPTIONS-OBJECT form) as
 *     unprotected;
 *   - a grep for the options-object form, or for a single-line trailing
 *     number, scores a test whose trailing number is split across lines
 *     (the MULTI-LINE form — same idiom as trailing, just wrapped) as
 *     unprotected.
 *
 * All three are really only TWO shapes once whitespace stops mattering:
 * "3rd top-level argument is a numeric literal" (trailing / multi-line — the
 * two differ only in whether a newline sits before the number) and "2nd
 * top-level argument is an object literal with a `timeout` key". Grep sees
 * whitespace and string content; it cannot tell "argument boundary" from
 * "comma inside a string" or "number inside a comment". This module does,
 * via a small brace/paren-depth scan instead of a regex over raw text.
 *
 * IT ALSO RESOLVES ONE MORE CASE THAT GREP-BASED AUDITS (INCLUDING THE ONE
 * THAT PRODUCED #2948'S OWN AT-RISK TABLE) MISS: a `describe(name, {
 * timeout }, fn)` timeout is inherited by every `it`/`test` nested inside
 * it that does not set its own. Confirmed behaviourally (not asserted from
 * vitest's docs) in this fix's own verification: a child `it` with no
 * timeout of its own, nested under a `describe` carrying `{ timeout: 7000
 * }`, passed a 6000ms sleep under vitest's 5000ms default, and the SAME
 * shape with `{ timeout: 2000 }` failed the 6000ms sleep with "Test timed
 * out in 2000ms" — so the inheritance is real enforcement, not a decorative
 * option only the describe block itself observes. `auditSource` walks
 * enclosing `describe` calls for exactly this reason: a test can be fully
 * protected while its own `it(...)` call carries no timeout argument at
 * all, and a checker that only looks at the `it` call, brace-matched or
 * not, still reports a false positive there.
 *
 * NOT covered, and deliberately out of scope: `beforeEach`/`afterEach`/
 * `beforeAll`/`afterAll` hook timeouts. A hook's own timeout argument is a
 * different budget (`hookTimeout`, 10_000ms default, vs. `testTimeout`'s
 * 5000ms) governing a different span of the test's wall clock — vitest
 * starts a test's own timeout clock only once its hooks have resolved
 * (confirmed the same way: a `beforeEach` that alone takes 5.8s passed
 * under the default 5000ms `testTimeout`). Slow work sitting in a hook is a
 * real thing to check for, but it is not an instance of the three-spellings
 * problem this module solves and folding it in would silently misattribute
 * hook budget to test budget. `parser-worker-panic-forward.test.ts` is a
 * real example of exactly this trap (#2948's own fix).
 *
 * LIMITATIONS are listed, honestly rather than silently wrong, beside the
 * code they bound: call-site detection (lexical, no indirection, no tagged
 * `.each`, adjacent type arguments only) in `vitest-call-sites.mjs`, and the
 * regex and template-literal blind spots that can erase sites after a bad
 * token in `js-lexical-scan.mjs`. Package-config `testTimeout` resolution,
 * and why it is read as text rather than imported, is documented in
 * `vitest-config-timeout.mjs`.
 *
 * Run standalone: `node scripts/lib/vitest-timeout-audit.mjs <file...>`
 * prints one line per `it`/`test` call (`--summary-only` drops that listing
 * and keeps just the counts and the error paths, which is how CI runs it) — deliberately a reporting tool a
 * human reads, not a CI gate: the issue this answers (#2948) is explicit
 * that the RIGHT timeout for a slow test requires understanding what the
 * test does, which this module cannot judge — it only answers "does this
 * call already carry an explicit one, and if so which spelling and value".
 * Unit-tested against synthetic source snippets (never against this repo's
 * real test files — that would be exactly the source-text-as-behaviour
 * substitution `check-source-text-assertions.mjs` exists to block) in
 * `vitest-timeout-audit.test.mjs`.
 *
 * Standalone exit codes: 0 once every file it was given is a vitest test
 * file whose call sites it could parse — INCLUDING a `describe`-wrapped
 * shared-suite runner with zero literal `it`/`test` call sites of its own.
 * 1 if it was given no file arguments, if none of the named files is a
 * vitest test file by {@link isVitestTestFile}'s two-arm test (wrong
 * paths), or if a call site was found but could not be parsed (a parser
 * blind spot, reported as such). An audit of nothing prints a summary of
 * all zeros, which reads like a clean report — see the guard at the bottom
 * of this file.
 */

import { readFileSync } from 'node:fs';
import { isMainEntry } from './is-main-entry.mjs';
import { NUMERIC_RE, splitTopLevelByComma, stripNoise } from './js-lexical-scan.mjs';
import { findCalls, findUnparsedCallSites, isVitestTestFile } from './vitest-call-sites.mjs';
import { findPackageConfigTimeout } from './vitest-config-timeout.mjs';

// The functions this module exported before the split, still exported from
// here so its existing importers (vitest-timeout-audit.test.mjs) keep working.
export { stripNoise } from './js-lexical-scan.mjs';
export { findUnparsedCallSites, isVitestTestFile } from './vitest-call-sites.mjs';
export { findPackageConfigTimeout, resolveConfigTimeout } from './vitest-config-timeout.mjs';

/**
 * A bare identifier — `AB22_TIMEOUT_MS`, not `() => {}` or `myFn()` or
 * `obj.prop`. In real vitest usage the 3rd `it`/`test` argument and an
 * options object's `timeout` value can only be a number, so a bare
 * identifier there is a named numeric constant (this repo's own convention,
 * e.g. `AB22_TIMEOUT_MS` in `gym.test.ts`, and this fix's own
 * `WORKER_IMPORT_HOOK_TIMEOUT_MS` / `YIELD_HEAVY_TIMEOUT_MS`) — still an
 * explicit timeout, just with a value this lexical scan cannot resolve
 * without evaluating the module.
 */
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;

/**
 * Classify one vitest call's argument list for an explicit timeout, per the
 * module doc comment: 3rd top-level arg is a bare numeric literal or named
 * constant (TRAILING, whitespace before it irrelevant so this covers the
 * MULTI-LINE spelling too), or the 2nd top-level arg is an object literal
 * carrying a `timeout` key with a numeric or named-constant value
 * (OPTIONS-OBJECT).
 */
export function classifyExplicitTimeout(argTexts) {
  if (argTexts.length >= 3) {
    // A comment justifying the number (as opposed to trailing whitespace
    // alone) legitimately precedes the literal on its own line(s) — see
    // tri-mesh.test.ts's `agrees with an exhaustive scan on %s` for a real
    // example. `stripNoise` before trimming is what keeps that comment from
    // making `trailing` fail NUMERIC_RE/IDENTIFIER_RE and reporting a
    // false "no explicit timeout" on an already-protected test.
    const trailing = stripNoise(argTexts[argTexts.length - 1]).trim();
    if (NUMERIC_RE.test(trailing)) {
      return { explicit: true, form: 'trailing', value: Number(trailing.replace(/_/g, '')) };
    }
    if (IDENTIFIER_RE.test(trailing)) {
      return { explicit: true, form: 'trailing', value: null, valueRef: trailing };
    }
  }
  if (argTexts.length >= 2) {
    const second = argTexts[1].trim();
    if (second.startsWith('{') && second.endsWith('}')) {
      const inner = second.slice(1, -1);
      const cleanInner = stripNoise(inner);
      const props = splitTopLevelByComma(inner, cleanInner, 0, inner.length);
      for (const prop of props) {
        const trimmed = prop.trim();
        const m = /^['"]?timeout['"]?\s*:\s*([0-9][0-9_]*)/.exec(trimmed);
        if (m) return { explicit: true, form: 'options-object', value: Number(m[1].replace(/_/g, '')) };
        const mRef = /^['"]?timeout['"]?\s*:\s*([A-Za-z_$][\w$]*)/.exec(trimmed);
        if (mRef) return { explicit: true, form: 'options-object', value: null, valueRef: mRef[1] };
      }
    }
  }
  return { explicit: false, form: null, value: null };
}

/**
 * Full audit of one file's `it`/`test` calls: own explicit timeout if any,
 * else the nearest enclosing `describe`'s explicit timeout if any, else
 * none — resolved by textual containment of call spans, which is exact for
 * syntactically valid nesting.
 */
export function auditSource(source) {
  const { calls } = findCalls(source);
  const describes = calls.filter((c) => c.keyword === 'describe');
  const results = [];
  for (const call of calls) {
    if (call.keyword === 'describe') continue;
    const own = classifyExplicitTimeout(call.argTexts);
    if (own.explicit) {
      results.push({ ...call, protectedBy: 'own', form: own.form, value: own.value, valueRef: own.valueRef ?? null });
      continue;
    }
    // Nearest enclosing describe with an explicit timeout: smallest span
    // among describes that strictly contain this call.
    let best = null;
    for (const d of describes) {
      if (d.start < call.start && call.end < d.end) {
        if (best === null || d.end - d.start < best.end - best.start) best = d;
      }
    }
    let inherited = null;
    while (best) {
      const t = classifyExplicitTimeout(best.argTexts);
      if (t.explicit) { inherited = { describeName: best.name, ...t }; break; }
      // Walk further out: the next-smallest describe that also contains `call`.
      let next = null;
      for (const d of describes) {
        if (d === best) continue;
        if (d.start < best.start && best.end < d.end && d.start < call.start && call.end < d.end) {
          if (next === null || d.end - d.start < next.end - next.start) next = d;
        }
      }
      best = next;
    }
    if (inherited) {
      results.push({
        ...call,
        protectedBy: `describe:${inherited.describeName}`,
        form: inherited.form,
        value: inherited.value,
        valueRef: inherited.valueRef ?? null,
      });
    } else {
      results.push({ ...call, protectedBy: null, form: null, value: null, valueRef: null });
    }
  }
  return results;
}

/**
 * True iff this `it`/`test` call has an explicit timeout, own or inherited
 * from an enclosing `describe`. The single-question API #2948 asked for.
 */
export function hasExplicitTimeout(source, testName) {
  const results = auditSource(source);
  const match = results.find((r) => r.name === testName);
  if (!match) return null; // test not found — caller's name/source mismatch, not "no timeout"
  return match.protectedBy !== null;
}

/**
 * `auditSource`'s per-call/`describe` results, PLUS the package-level
 * `testTimeout` fallback resolved from `filePath`'s nearest package config
 * (see `findPackageConfigTimeout`) for whichever calls neither their own
 * nor an enclosing `describe`'s timeout already covers. Three outcomes for
 * `configStatus` on a call this promotes or flags, distinct from the
 * existing `own`/`describe:*`/`null` `protectedBy` values:
 *   - not set at all: an `own`/`describe` timeout already covers this call,
 *     or no package config (or no `testTimeout` key in it) applies — the
 *     `protectedBy`/`unprotected` verdict from `auditSource` stands as-is;
 *   - `'determined'`: no config governs, sets `protectedBy: 'config'` and
 *     `value` to the resolved number — genuinely protected, just by a
 *     package default rather than this call's own argument list;
 *   - `'unknown'`: a `testTimeout:` key exists in the governing config but
 *     its value could not be statically resolved (see
 *     `resolveConfigTimeout`). `protectedBy` is left `null` (NOT flipped to
 *     `'config'`) because we have no evidence the value is anything other
 *     than vitest's 5000ms default made explicit — but this is also not
 *     the plain "no timeout anywhere" case `auditSource` alone would
 *     report, so callers must not silently fold it into "unprotected"
 *     either. Report it as its own bucket.
 */
export function auditFile(filePath, source) {
  const results = auditSource(source);
  let configResult; // resolved lazily, once, only if some call actually needs it
  let configResolved = false;
  for (const r of results) {
    if (r.protectedBy !== null) continue;
    if (!configResolved) {
      configResult = findPackageConfigTimeout(filePath);
      configResolved = true;
    }
    if (!configResult) continue;
    if (configResult.determined) {
      r.protectedBy = 'config';
      r.form = 'config';
      r.value = configResult.value;
      r.configPath = configResult.configPath;
    } else {
      r.configStatus = 'unknown';
      r.configPath = configResult.configPath;
    }
  }
  return results;
}

/**
 * Refuse a vacuous run: a summary of all zeros reads exactly like a clean
 * pass, so an invocation that audited nothing must exit non-zero and say
 * what it expected instead. Three ways to audit nothing, each with its own
 * message because the remedy differs:
 *   - no file arguments at all (e.g. a caller whose target list expanded to
 *     nothing, or a future CI wiring with no default targets);
 *   - files were named, but not one of them is a vitest test file by
 *     {@link isVitestTestFile} — they classify nothing, so the paths are
 *     wrong;
 *   - a file DOES hold call sites, but the call-site parser
 *     (`vitest-call-sites.mjs`) could not parse them. That is a parser
 *     bug, not a problem with the caller's paths, and saying "check your
 *     paths" there would send the reader hunting the wrong thing. Zero
 *     such files exist in this repo today (verified by running
 *     `findUnparsedCallSites` over all 1288 `.test.ts`/`.test.tsx` files);
 *     the check exists so a future parser blind spot surfaces as a loud
 *     failure instead of a silently lower count.
 * ZERO `it`/`test` call sites is NOT by itself an error, and must not be:
 * a `describe`-wrapped shared-suite runner
 * (`describe('X conformance', () => runConformanceSuite(fixtures))`) is a
 * legitimate test file with no literal call site of its own, and this repo
 * has four of them. An earlier version of this guard failed exactly those
 * files; the version after it swung the other way and accepted any file
 * containing the WORD, which let fifteen of this repo's 993 non-test
 * `packages/*​/src/**.ts` modules exit 0 with an all-zero summary. The
 * two-arm rule in `isVitestTestFile` accepts all four runners, all 1288
 * test files, and seven of the 993 — measured, not assumed. This is the
 * same shape as `check-tla-chunk-await.mjs` refusing to run against a
 * missing dist and `scripts/lib/server-bin-targets-parse.mjs`'s
 * `refusing a vacuous pass`.
 *
 * The guard is per-RUN, not per-file: one healthy file satisfies it. A
 * single corrupted file inside a large run therefore still contributes
 * silently zero — see the regex/template erasure notes in js-lexical-scan.mjs.
 */
if (isMainEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  // `--summary-only` keeps the error paths and the summary but drops the
  // per-call-site listing. The listing is the point of a human run; across
  // this repo's ~1300 test files it is ~15k lines, which is noise in a CI log.
  // It changes nothing about what the run classifies or which exit code it
  // returns.
  const summaryOnly = argv.includes('--summary-only');
  const targets = argv.filter((a) => a !== '--summary-only');
  if (targets.length === 0) {
    console.error(
      'vitest-timeout-audit: ERROR: no file arguments; refusing a vacuous pass.\n\n' +
      'This tool audits the files it is given -- it has no default target list,\n' +
      'so with no arguments it would print a summary of all zeros and exit 0,\n' +
      'which is indistinguishable from a clean report. Pass the test files to\n' +
      'audit:\n\n' +
      '    node scripts/lib/vitest-timeout-audit.mjs [--summary-only] <file...>\n',
    );
    process.exit(1);
  }

  let protectedCount = 0;
  let configProtectedCount = 0;
  let configUnknownCount = 0;
  let unprotectedCount = 0;
  let testFiles = 0;
  const unparsedSites = [];
  for (const file of targets) {
    const source = readFileSync(file, 'utf8');
    if (isVitestTestFile(source)) testFiles += 1;
    for (const u of findUnparsedCallSites(source)) unparsedSites.push(`${file}:${u.line}: ${u.keyword}`);
    for (const r of auditFile(file, source)) {
      const shown = r.value ?? r.valueRef ?? '?';
      let status;
      if (r.protectedBy === 'config') {
        status = `protected (config testTimeout=${shown}, via ${r.configPath})`;
        configProtectedCount += 1;
      } else if (r.protectedBy) {
        status = `protected (${r.form}=${shown}, via ${r.protectedBy})`;
        protectedCount += 1;
      } else if (r.configStatus === 'unknown') {
        status = `UNKNOWN — package config sets testTimeout to an unresolvable value (${r.configPath})`;
        configUnknownCount += 1;
      } else {
        status = 'NO EXPLICIT TIMEOUT';
        unprotectedCount += 1;
      }
      if (!summaryOnly) console.log(`${file}:${r.line}: ${r.keyword}('${r.name}') — ${status}`);
    }
  }
  if (unparsedSites.length > 0) {
    console.error(
      `vitest-timeout-audit: ERROR: ${unparsedSites.length} call site(s) could not be `
      + 'parsed, so their timeout status is unknown and this run under-reports:\n\n'
      + unparsedSites.map((s) => `    ${s}`).join('\n')
      + '\n\nThe paths are fine -- this is a blind spot in this module\'s parser.\n'
      + 'Fix the parser (see the LIMITATIONS in vitest-call-sites.mjs and\n'
      + 'js-lexical-scan.mjs) rather than the invocation.\n',
    );
    process.exit(1);
  }

  if (testFiles === 0) {
    console.error(
      `vitest-timeout-audit: ERROR: ${targets.length} file(s) named, but not one is a `
      + 'vitest test file; refusing a vacuous pass.\n\n'
      + 'A vitest test file here means one that either declares a named `it`/`test`\n'
      + 'call of its own, or imports `vitest` and registers a `describe`/`it`/`test`\n'
      + 'suite at module load time (the shared-suite runner shape). A production\n'
      + 'module that merely mentions the words, or that only defines a suite inside\n'
      + 'an exported helper, classifies nothing.\n\n'
      + 'A summary of all zeros here means the audit classified nothing, not that\n'
      + 'every test carries a timeout. Check that the paths point at vitest test\n'
      + 'files.\n',
    );
    process.exit(1);
  }

  console.log(
    `\nsummary: ${protectedCount} protected (own call/describe), `
    + `${configProtectedCount} config-protected, ${configUnknownCount} config-unknown, `
    + `${unprotectedCount} unprotected`,
  );
}
