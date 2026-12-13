/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lexical discovery of vitest `describe`/`it`/`test` call sites and of
 * whether a file is a vitest test file at all, for
 * `vitest-timeout-audit.mjs`, split out of it.
 *
 * LIMITATIONS, honestly listed rather than silently wrong:
 *   - detection of `it`/`test`/`describe` call sites is lexical (a global
 *     scan for the bare word, not preceded by `.`), so a local variable or
 *     object property literally named `it`/`test`/`describe` used as a
 *     function call is misread as a vitest call. `auditSource` reports an
 *     entry for it rather than crashing, and that entry is wrong. This DOES
 *     happen here: `tests/integration.test.ts` declares its own
 *     `function test(name, fn)` helper, and this module counts that
 *     declaration's parameter list plus nine calls to the helper as ten
 *     unprotected entries — one more site than a TypeScript AST finds in
 *     the whole repo (14310 vs 14309, all of the difference here). It
 *     mirrors the honesty requirement `scripts/check-source-text-assertions.mjs`
 *     documents for its own lexical (not data-flow) detection.
 *   - a `describe`/`it`/`test` reached through a value rather than named
 *     directly — `const t = it; t('name', fn)`, or a `.each` table built by
 *     a helper — is not found. The one indirection that IS handled is the
 *     immediately-invoked parenthesized form `(cond ? it : it.skip)('name',
 *     fn)`, which this repo uses.
 *   - the tagged-template `.each` spelling, `` it.each`table`(…) ``, is not
 *     recognised at all and contributes zero call sites, silently. No file
 *     in this repo uses it today (verified); a file that started to would
 *     under-report without saying so.
 *   - TypeScript type-argument lists on the call or its modifier
 *     (`it.each<[Role, boolean]>([...])`) are stepped over, but ONLY when
 *     the `<` is adjacent to the callee with no whitespace, which is how
 *     TypeScript type arguments are written and how both occurrences in
 *     this repo are written. The adjacency requirement is what stops JSX
 *     prose in a `.test.tsx` — `test <b>(optional)</b>` — from having its
 *     balanced `<b>` stepped over and the `(optional)` after it read as an
 *     argument list, which invented a call site that does not exist. Prose
 *     written WITHOUT the space (`test<b>(optional)</b>`) would still be
 *     misread. See `skipTypeArguments` for the rest of that scan's limits.
 */

import {
  findMatchingParen,
  lastSignificant,
  lineOf,
  sliceText,
  splitTopLevelByComma,
  stripNoise,
} from './js-lexical-scan.mjs';

const CALL_KEYWORD_RE = /(?<![.\w$])(describe|it|test)(?![\w$])/g;

/**
 * Modifiers that themselves take a parenthesized argument BEFORE the real
 * call's argument list (`describe.skipIf(cond)('name', ...)`,
 * `it.each([...])('name %s', ...)`). Every other modifier (`.only`,
 * `.skip`, `.concurrent`, `.sequential`, `.todo`, `.fails`) is a bare flag —
 * the `(` right after it is the real call's own opening paren, not a
 * modifier argument list, and must NOT be skipped as one.
 */
const PARAMETERIZED_MODIFIERS = new Set(['each', 'skipIf', 'runIf', 'extend']);

/**
 * `skipTypeArguments`'s two failure answers, kept distinct because the
 * caller must do OPPOSITE things with them:
 *   - NOT_TYPE_ARGUMENTS: the `<` is not a type-argument list at all (a
 *     less-than comparison, a JSX tag, …). There is no call site here, so
 *     the caller drops the candidate silently. Reporting it as an unparsed
 *     call site would fail the CLI claiming the run under-reports, when in
 *     truth there is nothing to report — the bug this pair replaced.
 *   - TYPE_ARGUMENTS_UNRESOLVED: it opened something that never resolved
 *     within the scan cap, so we cannot tell. That IS a parser blind spot
 *     and stays a loud unparsed-call-site report.
 */
const NOT_TYPE_ARGUMENTS = -1;
const TYPE_ARGUMENTS_UNRESOLVED = -2;

/**
 * Index just past the `>` closing a TypeScript type-argument list opening at
 * `pos` (`it.each<[Role, boolean]>([...])`, `test<Ctx>(...)`), or one of the
 * two sentinels above.
 *
 * Angle depth is counted only OUTSIDE `()[]{}`, with `=>` stepped over, so
 * neither a function type (`<(a: string) => void>`) nor an object type
 * (`<{ role: Role; ok: boolean }>` — idiomatic vitest TS, and a hard failure
 * before this) closes the list early. `;` and `,` are ordinary member
 * separators inside those brackets and only end the scan at bracket depth 0.
 * Strings and comments are already blanked in `clean`.
 *
 * A closing bracket with nothing open (`if (it < 3)`) means the `<` belongs
 * to an enclosing construct, not to a type-argument list: NOT_TYPE_ARGUMENTS.
 * So does a `;` at bracket depth 0, and so does a balanced `<…>` that is NOT
 * followed by a `(` or a template tag — a call's type arguments are always
 * immediately followed by its argument list.
 *
 * NOT handled: a `>` inside a nested regex, or a `>>` shift inside a
 * type-level expression, neither of which occurs in a vitest type-argument
 * list.
 */
function skipTypeArguments(clean, pos) {
  let angle = 0;
  let bracket = 0;
  let i = pos;
  const limit = Math.min(clean.length, pos + 2000);
  while (i < limit) {
    const c = clean[i];
    if (c === '=' && clean[i + 1] === '>') { i += 2; continue; }
    if (c === '(' || c === '[' || c === '{') { bracket += 1; i += 1; continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (bracket === 0) return NOT_TYPE_ARGUMENTS;
      bracket -= 1; i += 1; continue;
    }
    if (c === ';' && bracket === 0) return NOT_TYPE_ARGUMENTS;
    if (bracket === 0 && c === '<') { angle += 1; i += 1; continue; }
    if (bracket === 0 && c === '>') {
      angle -= 1;
      if (angle === 0) {
        let j = i + 1;
        while (j < clean.length && /\s/.test(clean[j])) j += 1;
        return clean[j] === '(' || clean[j] === '`' ? i + 1 : NOT_TYPE_ARGUMENTS;
      }
    }
    i += 1;
  }
  return i >= clean.length ? NOT_TYPE_ARGUMENTS : TYPE_ARGUMENTS_UNRESOLVED;
}

/**
 * Scan `source` for `describe`/`it`/`test` calls (including modifier chains
 * like `.skipIf(...)`, `.only`, `.each(...)`), matching parens via `clean`,
 * and skipping any parenthesized modifier argument (`.each([...])`,
 * `.skipIf(cond)`) as an opaque unit before locating the call's own
 * argument list.
 *
 * A TypeScript type-argument list is only looked for where TypeScript itself
 * puts one: IMMEDIATELY after the callee, with no whitespace. `it.each<T>(…)`
 * and `test<Ctx>(…)` are how the two real occurrences in this repo are
 * written, and requiring adjacency is what keeps JSX prose — `test <b>
 * (optional)</b>` inside a `.test.tsx` — from having its balanced `<b>`
 * stepped over and the `(optional)` after it read as an argument list, which
 * invented a `test('optional')` call site that does not exist.
 */
export function findCalls(source) {
  const clean = stripNoise(source);
  const calls = [];
  const unparsed = [];
  const seenOpenParen = new Set();
  CALL_KEYWORD_RE.lastIndex = 0;
  let m;
  while ((m = CALL_KEYWORD_RE.exec(clean)) !== null) {
    const keyword = m[1];
    let pos = m.index + keyword.length;
    // 'ok' | 'not-a-call' (drop silently — there is nothing here to report)
    // | 'unparsed' (a real blind spot; the CLI must fail loudly).
    let verdict = 'ok';
    for (;;) {
      // `afterToken` is the position with NO whitespace consumed, which is
      // where a type-argument list would have to start.
      const afterToken = pos;
      while (pos < clean.length && /\s/.test(clean[pos])) pos += 1;
      if (clean[pos] === '.') {
        pos += 1;
        const nameStart = pos;
        while (pos < clean.length && /[\w$]/.test(clean[pos])) pos += 1;
        const modifierName = clean.slice(nameStart, pos);
        // `it.each<[Role, boolean]>([...])` — the TS type-argument list sits
        // between the modifier name and its argument list. Without stepping
        // over it the `(` check below fails and the whole call is dropped;
        // the untyped spelling was recognised, so only typed call sites went
        // missing.
        if (clean[pos] === '<') {
          const afterTypeArgs = skipTypeArguments(clean, pos);
          if (afterTypeArgs === NOT_TYPE_ARGUMENTS) { verdict = 'not-a-call'; break; }
          if (afterTypeArgs === TYPE_ARGUMENTS_UNRESOLVED) { verdict = 'unparsed'; break; }
          pos = afterTypeArgs;
        }
        while (pos < clean.length && /\s/.test(clean[pos])) pos += 1;
        if (clean[pos] === '(' && PARAMETERIZED_MODIFIERS.has(modifierName)) {
          const close = findMatchingParen(clean, pos);
          if (close === -1) { verdict = 'unparsed'; break; }
          pos = close;
        }
        continue;
      }
      pos = afterToken;
      break;
    }
    if (verdict === 'not-a-call') continue;
    if (verdict === 'unparsed') { unparsed.push({ keyword, line: lineOf(source, m.index) }); continue; }
    // Same for a type-argument list on the call itself: `test<Ctx>(...)`.
    if (clean[pos] === '<') {
      const afterTypeArgs = skipTypeArguments(clean, pos);
      if (afterTypeArgs === NOT_TYPE_ARGUMENTS) continue;
      if (afterTypeArgs === TYPE_ARGUMENTS_UNRESOLVED) { unparsed.push({ keyword, line: lineOf(source, m.index) }); continue; }
      pos = afterTypeArgs;
    }
    while (pos < clean.length && /\s/.test(clean[pos])) pos += 1;
    // `(hasBuild ? it : it.skip)('name', fn)` — the keyword sits inside a
    // parenthesized expression that is then invoked, so the call's own `(`
    // comes after one or more closing parens. Both `it` occurrences in that
    // ternary resolve to the SAME opening paren; `seenOpenParen` below keeps
    // that from being counted twice.
    while (clean[pos] === ')') {
      pos += 1;
      while (pos < clean.length && /\s/.test(clean[pos])) pos += 1;
    }
    if (clean[pos] !== '(') continue; // not actually a call (e.g. bare identifier use)
    const openParen = pos;
    if (seenOpenParen.has(openParen)) continue;
    seenOpenParen.add(openParen);
    const close = findMatchingParen(clean, openParen);
    if (close === -1) { unparsed.push({ keyword, line: lineOf(source, m.index) }); continue; }
    const argsStart = openParen + 1;
    const argsEnd = close - 1;
    const argTexts = splitTopLevelByComma(source, clean, argsStart, argsEnd);
    calls.push({
      keyword,
      start: m.index,
      end: close,
      line: lineOf(source, m.index),
      argTexts,
      name: argTexts.length > 0 ? argTexts[0].trim().replace(/^['"`]|['"`]$/g, '') : null,
    });
  }
  return { calls, unparsed };
}

/**
 * Call sites this module recognised as a `describe`/`it`/`test` invocation
 * but could NOT parse (unbalanced parens, or a `<…>` that did not close).
 * Reported separately from "no call sites here" so a file the parser choked
 * on is never mistaken for a file that legitimately declares no tests —
 * that distinction is what the audit's standalone guard rests on.
 */
export function findUnparsedCallSites(source) {
  return findCalls(source).unparsed;
}

/**
 * `{` characters that open a FUNCTION BODY, as opposed to a block statement
 * or an object literal, judged from the last significant token before them:
 * `=>` (arrow), or a `)` whose matching `(` is preceded by a word that is
 * not a control-flow keyword (`fn(a) {`, `function (a) {`, `method() {}` —
 * versus `if (…) {`, `for (…) {`). Anything else (`= {`, `else {`, `try {`,
 * `: {`) is not a function body.
 *
 * Used only by {@link isVitestTestFile}, to tell a `describe` that RUNS when
 * vitest loads the file from one that merely sits inside an exported helper
 * and runs only if some other file calls it.
 */
const RETURN_TYPE_CHAR_RE = /[\w$\s.,:|&<>?'"-]/;
const CONTROL_FLOW_HEADS = ['if', 'for', 'while', 'switch', 'catch', 'with'];

function opensFunctionBody(clean, braceIdx) {
  const end = lastSignificant(clean, braceIdx);
  if (end < 0) return false;
  if (clean[end] === '>' && end > 0 && clean[end - 1] === '=') return true;
  // Walk back to the `)` closing the parameter list, stepping over an
  // optional TypeScript return-type annotation on the way (`): void {`,
  // `): Promise<Foo[]> {`). Bounded, because the annotation is short and a
  // `{` that is not a function body should give up quickly.
  let j = end;
  let depth = 0;
  const floor = Math.max(0, end - 300);
  while (j >= floor) {
    const ch = clean[j];
    if (ch === ']' || ch === '}') { depth += 1; j -= 1; continue; }
    if (ch === '[' || ch === '{') {
      if (depth === 0) return false;
      depth -= 1; j -= 1; continue;
    }
    if (ch === ')') {
      if (depth === 0) break;
      depth += 1; j -= 1; continue;
    }
    if (ch === '(') {
      if (depth === 0) return false;
      depth -= 1; j -= 1; continue;
    }
    if (!RETURN_TYPE_CHAR_RE.test(ch)) return false; // `;`, `=`, … — not a signature
    j -= 1;
  }
  if (j < floor || clean[j] !== ')') return false;
  // Walk back to the `(` matching that `)`.
  depth = 0;
  let i = j;
  while (i >= 0) {
    if (clean[i] === ')') depth += 1;
    else if (clean[i] === '(') {
      depth -= 1;
      if (depth === 0) break;
    }
    i -= 1;
  }
  if (i < 0) return false;
  const before = lastSignificant(clean, i);
  if (before < 0 || !/[\w$]/.test(clean[before])) return false;
  let s = before;
  while (s >= 0 && /[\w$]/.test(clean[s])) s -= 1;
  const word = sliceText(clean, s + 1, before + 1);
  return !CONTROL_FLOW_HEADS.includes(word);
}

/**
 * True iff the module has a `describe`/`it`/`test` call that is evaluated
 * when the module itself is evaluated — i.e. one sitting outside every
 * function body. Loops and blocks do not count as function bodies, because
 * `for (…) { describe(…) }` still registers its suites at import time (this
 * repo's `source-fixture/test/fixture.test.ts` is exactly that shape).
 */
function hasLoadTimeSuiteCall(clean, calls) {
  if (calls.length === 0) return false;
  const positions = calls.map((c) => c.start).sort((a, b) => a - b);
  const depthAt = new Array(positions.length).fill(0);
  const stack = [];
  let functionDepth = 0;
  let p = 0;
  for (let i = 0; i < clean.length; i += 1) {
    while (p < positions.length && positions[p] <= i) { depthAt[p] = functionDepth; p += 1; }
    const c = clean[i];
    if (c === '{') {
      const isFn = opensFunctionBody(clean, i);
      stack.push(isFn);
      if (isFn) functionDepth += 1;
    } else if (c === '}') {
      if (stack.pop() === true) functionDepth -= 1;
    }
  }
  return depthAt.some((d) => d === 0);
}

const VITEST_IMPORT_SPECIFIER_RE = /from\s*['"]vitest(?:\/[\w./-]+)?['"]|^import\s*['"]vitest(?:\/[\w./-]+)?['"]/;
const IMPORT_KEYWORD_RE = /(?<![.\w$])import(?![\w$])/g;

/**
 * True iff `source` imports anything from `vitest`. The specifier is a
 * STRING, which `stripNoise` blanks, so this finds each `import` keyword in
 * the stripped text (which cannot be one inside a comment or a string) and
 * then reads that statement back out of the ORIGINAL source to look at the
 * specifier — offsets line up because `stripNoise` preserves them exactly.
 */
function importsVitest(source, clean) {
  IMPORT_KEYWORD_RE.lastIndex = 0;
  let m;
  while ((m = IMPORT_KEYWORD_RE.exec(clean)) !== null) {
    const semi = clean.indexOf(';', m.index);
    const end = Math.min(semi === -1 ? clean.length : semi + 1, m.index + 500);
    if (VITEST_IMPORT_SPECIFIER_RE.test(source.slice(m.index, end))) return true;
  }
  return false;
}

/**
 * True iff auditing `source` alone can classify something — i.e. it is a
 * vitest test file rather than a production module that happens to contain
 * the letters `it`. Two arms, because this repo really has both shapes:
 *
 *   (a) it declares at least one literal `it`/`test` call whose first
 *       argument is a string or template literal — a test with a name, which
 *       is what this tool reports on. The name requirement is what keeps a
 *       production `for (const it of …) { it.buffer.destroy(); }` out: that
 *       matches the lexical call pattern but has no name argument;
 *   (b) it imports from `vitest` AND evaluates a `describe`/`it`/`test` call
 *       at module load time — the `describe`-wrapped shared-suite runner
 *       (`describe('X', () => runConformanceSuite(fixtures))`), which
 *       declares real tests at run time and has no literal call site of its
 *       own. This repo has four.
 *
 * A bare TOKEN is deliberately NOT enough. Requiring only the word let
 * fifteen of this repo's 993 non-test `packages/*​/src/**.ts` files through,
 * seven more than the call-site rule they replaced — every one of them a
 * production module that would then exit 0 with an all-zero summary, which
 * is precisely the vacuous pass this guard exists to refuse. Both arms
 * measured against all 993: eight accepted, the same eight the call-site
 * rule accepted, and every `.test.ts`/`.test.tsx` file in the repo still
 * accepted.
 *
 * A shared-suite MODULE (`export function runConformanceSuite() {
 * describe(…) }`) is rejected by arm (b) — it registers nothing on its own —
 * but a sibling that also spells out `it('…', …)` inside its exported
 * helper is accepted by arm (a), because those call sites do have a timeout
 * status worth reporting.
 */
export function isVitestTestFile(source) {
  const clean = stripNoise(source);
  const { calls } = findCalls(source);
  const named = calls.filter((c) => {
    const first = c.argTexts[0];
    return first !== undefined && /^['"`]/.test(first.trim());
  });
  if (named.some((c) => c.keyword === 'it' || c.keyword === 'test')) return true;
  return importsVitest(source, clean) && hasLoadTimeSuiteCall(clean, named);
}
