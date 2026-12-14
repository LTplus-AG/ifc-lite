/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lexical primitives for scanning JavaScript/TypeScript source as text
 * without a parser: blank comments and string/template literals while
 * keeping every offset valid (`stripNoise`), then match brackets and split
 * argument lists over the blanked twin, treating a well-formed `/…/` regex
 * literal as one opaque token. Split out of `vitest-timeout-audit.mjs`
 * (#2948), whose call-site and config scans are built on it.
 *
 * LIMITATIONS, honestly listed rather than silently wrong:
 *   - template-literal interpolations (`` `${…}` ``) are treated as opaque
 *     text, not parsed — a call inside `${…}` would not be found. Not used
 *     anywhere in this repo's `it`/`test`/`describe` argument lists.
 *   - `/regex/` literals are recognised by the standard prev-token
 *     heuristic: a `/` starts a regex when the last significant token
 *     before it is an operator, punctuator, or one of the keywords in
 *     `REGEX_PRECEDING_RE` (`(`, `,`, `=`, `:`, `[`, `!`, `&`, `|`, `?`,
 *     `{`, `;`, `>`, `return`, `typeof`, … or start-of-file), and is
 *     division otherwise — including right after a string or template literal,
 *     which `stripNoise` tracks separately because a blanked literal is
 *     indistinguishable from whitespace. This covers every shape actually
 *     seen in this codebase. NOT handled, and each of these is a REAL
 *     defect verified by running the audit, not a theoretical one:
 *       * a regex after an operator absent from that list (`<` is out DELIBERATELY -- see the JSX test);
 *       * a regex spanning a line break (bailed on, and the `/` is then read
 *         as ordinary);
 *       * a regex immediately after `}` (a block close) or after `)` — both
 *         characters are absent from `REGEX_PRECEDING_RE`, so the `/` is
 *         read as division, and an apostrophe inside the pattern then opens
 *         a phantom string that swallows the REST of the file. The erasure
 *         is POSITIONAL: sites written before the bad token still report,
 *         sites after it disappear. Verified by running the audit on a
 *         file with one `it()` either side of the token -- it reports 1 of
 *         2 and exits 0.
 *         So the audit's vacuous-pass guard does NOT catch this, in a
 *         single-file run either: that guard fires on `testFiles === 0`,
 *         which only total erasure produces. A partial under-count is
 *         indistinguishable from an accurate one, in a tool whose whole
 *         purpose is an accurate count. Fencing it properly means flagging
 *         any `isVitestTestFile` whose site count is 0 -- the four
 *         describe-runner exceptions are already enumerated, so the
 *         allowlist for that check exists.
 *       * the same erasure through a different door: a template literal
 *         nested inside another template literal's `${…}`, whose inner text
 *         holds an apostrophe. `stripNoise` closes the outer template at the
 *         inner backtick and the apostrophe then opens a phantom string.
 *     `stripNoise` MUST step over regex literals — before it did, a regex
 *     containing an apostrophe (`toMatch(/^'/)`) hit the same failure for
 *     the much more common `toMatch(/…/)` shape. Pinned by
 *     `vitest-timeout-audit.test.mjs`.
 */

const REGEX_PRECEDING_RE = /[([{,;:=!&|?~^%*+>-]$|^$|(?:^|[^\w$])(return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

/**
 * Replace every comment, string, and template literal in `source` with
 * whitespace of the SAME length (newlines preserved as newlines), so line
 * numbers and character offsets stay valid, while nothing inside a string,
 * template, or comment can be mistaken for real `()[]{}",` structure.
 *
 * "Same length" means the same number of UTF-16 CODE UNITS, which is the
 * unit every consumer indexes in (`String.prototype.slice`, `lineOf`, the
 * `RegExp.exec` indices `findCalls` works from). This used to split with
 * `Array.from`, which iterates CODE POINTS: one astral-plane character (an
 * emoji, a rare CJK ideograph) collapsed a surrogate pair into a single
 * array element, so the returned string was shorter than its input and
 * every offset after the character was shifted. Seven real files in this
 * repo hit that, and their reported test names came out spliced
 * (`it('('a Windows path survives')`). Splitting on code units keeps the
 * invariant true: a lone surrogate half matches none of the quote, slash,
 * or bracket characters scanned for, so it is simply copied through.
 *
 * Regex literals are left in place as ordinary characters — see the module
 * doc comment's LIMITATIONS note — because unlike strings/comments they can
 * legitimately be adjacent to the very call syntax callers care about (e.g.
 * `it.each(...)`), and blanking them wrongly risks losing real parens that
 * belong to the surrounding call. Depth-tracking code (`findMatchingParen`,
 * `splitTopLevelByComma`) instead treats a well-formed `/…/` as one opaque
 * token via `skipRegexLiteral` below.
 */
export function stripNoise(source) {
  const out = source.split('');
  const n = out.length;
  let i = 0;
  // Index just past the most recently blanked string/template literal.
  // After blanking, a literal is indistinguishable from whitespace, so
  // `isRegexStart` would look straight PAST it to whatever preceded the
  // literal and could call a `/` that is plainly division (`'ab' / 2`) a
  // regex. Remembering where the literal ended keeps that one case right.
  let lastLiteralEnd = -1;
  while (i < n) {
    const c = out[i];
    const c2 = i + 1 < n ? out[i + 1] : '';
    if (c === '/' && c2 === '/') {
      while (i < n && out[i] !== '\n') { out[i] = ' '; i += 1; }
      continue;
    }
    if (c === '/' && c2 === '*') {
      out[i] = ' '; out[i + 1] = ' '; i += 2;
      while (i < n && !(out[i] === '*' && out[i + 1] === '/')) {
        if (out[i] !== '\n') out[i] = ' ';
        i += 1;
      }
      if (i < n) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    // A `/…/` regex literal stays in place (see the doc comment above), but
    // it MUST be stepped over as one token here rather than scanned
    // character by character: an apostrophe or a backtick inside the
    // pattern — `expect(x).toMatch(/^'/)` — otherwise opens a "string" that
    // swallows the rest of the file, after which `findMatchingParen` fails
    // and EVERY call site in the file disappears, including the ones before
    // the regex. That was silently under-counting protection repo-wide.
    if (c === '/' && lastSignificant(out, i) >= lastLiteralEnd && isRegexStart(out, i)) {
      const after = skipRegexLiteral(out, i);
      if (after !== -1) { i = after; continue; }
    }
    if (c === "'" || c === '"') {
      const quote = c;
      out[i] = ' '; i += 1;
      while (i < n && out[i] !== quote) {
        if (out[i] === '\\' && i + 1 < n) { if (out[i] !== '\n') out[i] = ' '; i += 1; }
        if (out[i] !== '\n') out[i] = ' ';
        i += 1;
      }
      if (i < n) { out[i] = ' '; i += 1; }
      lastLiteralEnd = i;
      continue;
    }
    if (c === '`') {
      out[i] = ' '; i += 1;
      while (i < n && out[i] !== '`') {
        if (out[i] === '\\' && i + 1 < n) { if (out[i] !== '\n') out[i] = ' '; i += 1; }
        if (i < n && out[i] !== '\n') out[i] = ' ';
        i += 1;
      }
      if (i < n) { out[i] = ' '; i += 1; }
      lastLiteralEnd = i;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/**
 * Index (into `clean`) of the last non-whitespace character before `pos`,
 * or -1. `clean` may be a string or the char ARRAY `stripNoise` is building
 * (both index by number and expose `.length`), so the regex heuristics
 * below can run mid-strip as well as over a finished `clean`.
 */
export function lastSignificant(clean, pos) {
  let j = pos - 1;
  while (j >= 0 && /\s/.test(clean[j])) j -= 1;
  return j;
}

/** `slice(...).join('')` for a char array, plain `slice` for a string. */
export function sliceText(clean, start, end) {
  return Array.isArray(clean) ? clean.slice(start, end).join('') : clean.slice(start, end);
}

/**
 * True if a `/` at `pos` in `clean` starts a regex literal rather than
 * division, judged from the last significant token before it — the
 * standard heuristic (division only ever follows a value; a regex follows
 * an operator, punctuation, keyword, or start-of-input/statement).
 */
export function isRegexStart(clean, pos) {
  const end = lastSignificant(clean, pos);
  if (end < 0) return true;
  let start = end;
  if (/[\w$]/.test(clean[end])) {
    while (start >= 0 && /[\w$]/.test(clean[start])) start -= 1;
    start += 1;
    return REGEX_PRECEDING_RE.test(sliceText(clean, start, end + 1));
  }
  return REGEX_PRECEDING_RE.test(clean[end]);
}

/**
 * Advance past a `/…/flags` regex literal starting at `pos`; returns the
 * index just after it, or -1 if what starts at `pos` is not a terminated
 * single-line regex literal (so the caller treats the `/` as an ordinary
 * character rather than swallowing the rest of the line).
 */
export function skipRegexLiteral(clean, pos) {
  let i = pos + 1;
  let inClass = false;
  let closed = false;
  while (i < clean.length) {
    const c = clean[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) { i += 1; closed = true; break; }
    else if (c === '\n') break; // malformed / not actually a regex — bail, caller treats '/' as ordinary
    i += 1;
  }
  if (!closed) return -1;
  while (i < clean.length && /[a-z]/i.test(clean[i])) i += 1;
  return i;
}

/**
 * Index just past the `)` matching the `(` at `openIdx` in `clean`, scanning
 * both `clean` and treating any `/…/` it finds via {@link isRegexStart} as
 * opaque so a regex containing `)` or `(` cannot corrupt the count.
 */
export function findMatchingParen(clean, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < clean.length) {
    const c = clean[i];
    if (c === '/' && isRegexStart(clean, i)) {
      const after = skipRegexLiteral(clean, i);
      if (after !== -1) { i = after; continue; }
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return -1; // unbalanced — caller must treat as "could not parse"
}

/**
 * Split the text between `[start, end)` in `original` (with `clean` the
 * noise-stripped twin of the same range) into top-level comma-separated
 * argument strings, from `original` so callers see real content.
 */
export function splitTopLevelByComma(original, clean, start, end) {
  const parts = [];
  let depth = 0;
  let partStart = start;
  let i = start;
  while (i < end) {
    const c = clean[i];
    if (c === '/' && isRegexStart(clean, i)) {
      const after = skipRegexLiteral(clean, i);
      if (after !== -1) { i = after; continue; }
    }
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(original.slice(partStart, i));
      partStart = i + 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  const last = original.slice(partStart, end).trim();
  if (last.length > 0) parts.push(original.slice(partStart, end));
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/**
 * A plain integer literal, underscores allowed (`30_000`): the only timeout
 * value `classifyExplicitTimeout` and the config `testTimeout` resolver turn
 * into a number. A token shape, so it sits with the other lexical patterns.
 */
export const NUMERIC_RE = /^[0-9][0-9_]*$/;

/** 1-based line number of `index` in `source`. */
export function lineOf(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) if (source[i] === '\n') line += 1;
  return line;
}
