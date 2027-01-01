/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Detection half of scripts/check-source-text-assertions.mjs (#2434), split out
 * so it can be unit-tested against hand-written sources instead of only against
 * whatever the repo happens to contain today.
 *
 * THE RULE, as the gate's docblock has always stated it: a test that reads
 * `Thing.tsx` and then asserts on THAT STRING. The original detector checked
 * the two halves independently — "this file reads a file somewhere" AND "this
 * file applies a text predicate somewhere" — and never checked they were
 * connected. That is a proxy, and it broke exactly the way proxies break:
 * `packages/data/scripts/generate-ifc-schema.test.ts` reads upstream fixtures
 * only to copy them into a temp dir, runs the real generator as a child
 * process, and asserts solely on `r.stdout` / `r.stderr` — pure behaviour — yet
 * was reported as a source-text assertion.
 *
 * The obvious repair, excluding `.stdout`/`.stderr` receivers, was considered
 * and REJECTED: a file may legitimately assert on file text in one place and
 * wrap a subprocess result in another, and an exclusion keyed on the second
 * would blind the gate to the first with nothing recording the decision.
 *
 * So this module pairs them. A predicate counts only when it is applied to a
 * value that a file read produced. The taint rules live in
 * source-text-assertion-taint.mjs. Taint starts at a read named in its
 * READ_NAMES and propagates through the shapes that actually occur here:
 *
 *   const source = readFileSync(p, 'utf8')          // direct binding
 *   const src = readSource('Thing.tsx')             // read behind a helper
 *   const real = Object.fromEntries(… readFileSync) // read inside a callback
 *   let s = readFileSync(p); s = s.replace(a, b)    // reassignment
 *   mutate(real.platform, …) → function mutate(source, …)  // through a parameter
 *
 * Propagation is deliberately over-eager (one flat name set, no scoping, every
 * call site of a function taints that function's parameters). Over-tainting
 * makes the gate stricter, which is the safe direction for a ratchet;
 * under-tainting would silently drop coverage, which is the direction that
 * turns a gate into decoration.
 *
 * ═══ WHY THIS PARSES INSTEAD OF SCANNING (#3174) ═══
 *
 * Until #3174 this module hand-rolled a lexer for JS, TS and TSX, and its own
 * docblock said the central heuristic was "APPROXIMATE, not sound". Its history
 * was a string of fail-opens that each looked like a small fix: a quote inside
 * a regex literal blanking the rest of the file, a `//` inside a string doing
 * the same, `)` before `/` read as division when it closed an `if` header, a
 * `$` defeating a `\b`. Each was found by someone reading the file, not by the
 * gate, because every one of them made the gate go QUIET.
 *
 * Two more were open when the rewrite landed, and neither could be closed by
 * another pattern:
 *
 *   - A COMMENT INSIDE A WRAPPED ASSERTION killed the marker. `markerLineFor`
 *     walked up over lines a `CONTINUES` regex accepted; an interior comment
 *     strips to blank, which is not a continuation, so the walk stopped and the
 *     marker above the assertion never reached the predicate. The gate then
 *     failed twice — "source-text assertion found" AND "marker that excuses
 *     nothing" — and the remedy it prints in its own error text did not clear
 *     it. Making blank lines transparent was measured and REJECTED: it lets a
 *     marker reach across blank lines to an unrelated predicate, turning a loud
 *     dead marker into a silent exemption. The marker's reach is "the enclosing
 *     statement", which is a range in the tree, not a run of lines that look
 *     unfinished.
 *
 *   - A DEFAULT PARAMETER CONTAINING A CALL hid the callback's parameter.
 *     Callback parameter lists were captured with `[^()]*`, which cannot cross
 *     the nested parens of `(line = pad(1)) =>`, so the parameter was never
 *     tainted and the whole callback body read as clean.
 *
 * Both are the same sentence: the regex cannot see structure the parser has for
 * free. So the scanning layer is gone — `blankStrings`, `stripComments`,
 * `regexLiteralEnd`, `closesAControlHeader`, `CONTINUES`, `markerLineFor`,
 * `statementEnd`, `matchParen`, `receiverStart`, `splitArgs` — and with it every
 * fail-open those functions were patched for. `ts.createSourceFile` decides
 * regex-versus-division, string and template boundaries, comment extents and
 * statement ranges, and it is `createSourceFile` specifically: `ts.createScanner`
 * alone never calls `reScanSlashToken`, so it gets the same class of question
 * wrong that the hand-rolled `regexLiteralEnd` did.
 *
 * Cost, measured on this machine over the 1430 test files the gate walks, three
 * runs each: 0.82s end to end while scanning, 1.51s parsing. Both under two
 * seconds, on a CI job that runs the entire node test suite.
 *
 * VERDICTS CHANGED on the corpus, and only these two — the diff was run file by
 * file, old detector against new, comparing hit, marked and dead-marker lines:
 *
 *   - `packages/data/scripts/generate-ifc-schema.test.ts:164` was flagged and is
 *     not. `expect(r.stderr).toContain(message)` asserts on SUBPROCESS OUTPUT,
 *     which is the exact false positive the pairing rule was built to stop, and
 *     this file is the one named in the paragraph above for it. The scanner read
 *     parameter names out of the raw text between the parens, so
 *     `rename(file: string, from: RegExp, to: string)` registered `string` and
 *     `RegExp` as parameters — both were really in that file's taint set on
 *     `main` — and the index shift they caused walked taint into `message`, a
 *     table field holding a literal error string. `fn.parameters` has no such
 *     slots. The file's two real hits, on a callback parameter that does receive
 *     file contents, are unchanged.
 *
 *   - `apps/viewer/src/components/viewer/toolbar/export-ui-parity.test.tsx`
 *     gained four hits (575, 581, 585, 590). They are genuine: `hookSource`
 *     comes from `readSource('…/useExportCommands.ts')`, `successToasts` from
 *     its `matchAll`, and the four predicates run on elements found in it. The
 *     file is already allowlisted, so the gate's verdict is unchanged.
 *
 * Both directions are pinned in `check-source-text-assertions.test.mjs`, so
 * neither is held together by this paragraph alone.
 *
 * WHAT DID NOT CHANGE is the taint analysis: still one flat name set, no
 * scoping, deliberately over-eager. It is the same rules against a tree instead
 * of against string slices, and `analyze`'s return shape is identical.
 *
 * STILL OPEN, deliberately: `for (const line of lines)` where the split was
 * bound to a name first. Widening the for-of rule to "any iterable carrying
 * file bytes" also taints `for (const file of files)` where the elements are
 * PATHS — previously measured as 4 hits in the retired toolbar parity test. That is a
 * question about what an array HOLDS, which a parser cannot answer either, so
 * parsing does not close it and the rule still takes only the `.split(` it can
 * prove.
 *
 * WHAT COUNTS AS THE PREDICATE'S SUBJECT is both the receiver chain and the
 * arguments, because both spellings occur: `source.includes(x)` and
 * `assert.match(source, /x/)` and `new RegExp(x).exec(source)` are the same
 * assertion. `expect(source).toContain(x)` needs no special case — `expect(…)`
 * is the receiver, so `source` is found by reading it.
 *
 * THE ANCHOR-GUARD ESCAPE HATCH. `assert.ok(source.includes(from), 'mutation
 * anchor not found')` before a `source.replace(from, to)` is, by this rule, a
 * source-text assertion — and by value the opposite of one: it exists so a
 * mutation that silently fails to apply is caught instead of testing nothing.
 * It is NOT structurally carved out. "A predicate immediately preceding a
 * mutation" is another proxy, unreviewable and silent, and this file exists
 * because of what proxies cost. Instead the site marks itself:
 *
 *     // @source-text-assertion-ok mutation anchor guard, not a subject assertion
 *     assert.ok(source.includes(from), `anchor not found: ${from}`);
 *
 * The marker suppresses the predicate on its own line, or anywhere from one
 * line above the ENCLOSING STATEMENT down to the predicate. That range comes
 * from the tree, so a wrapped assertion — with or without comments inside it —
 * is one statement and the marker the gate tells you to write is the marker it
 * accepts. The decision stays a grep-able line in the diff, which a structural
 * carve-out never would be.
 */
import ts from 'typescript';
import { isModuleSpecifierLiteral } from './source-text-assertion-module-specifier.mjs';
import { enclosingStatement, valueIdentifiers, walk } from './source-text-assertion-ast.mjs';
import { READ_NAMES, computeTainted, performsRead } from './source-text-assertion-taint.mjs';

/**
 * Names a SOURCE file as a literal. Fixture formats (.ifc, .json, .csv, …) are
 * deliberately absent: reading a fixture and asserting on it is a normal test.
 * `mjs` joined for #3754 -- `scripts/` is 271 `.mjs` against 5 `.ts`, so this
 * half never matched what it read. `cjs`/`js` joined for the same follow-up.
 *
 * Applied to string/template-literal CONTENT, not PROSE -- load-bearing:
 * three tests once got flagged by a `.ts` filename in a comment.
 */
const SOURCE_LITERAL = /^[^'"`\n]*\.(ts|tsx|mts|mjs|cjs|js|rs|css|scss)$/;

/**
 * Text predicates. `test` and `exec` are here because this repo already writes
 * them that way — `/re/.test(source)` in export-ui-parity.test.tsx and
 * `new RegExp(…).exec(src)`, once in prepass-class-spans.test.ts, the latter a form
 * the guard was blind to until #2434. Under the pairing rule they need no
 * receiver-name allowlist: the receiver of `/re/.test(x)` is a regex and never
 * tainted, so what decides the case is whether `x` came from a file.
 */
const PREDICATE_METHODS = new Set([
  'includes', 'indexOf', 'match', 'search', 'startsWith', 'endsWith',
  'exec', 'test', 'toContain', 'toMatch',
]);

/** `@source-text-assertion-ok <reason>` — see the docblock. */
const MARKER_TOKEN = '@source-text-assertion-ok';
const MARKER = /@source-text-assertion-ok\b[ \t]*(\S[^\n]*)?/;
const READ_NAME_LIST = [...READ_NAMES];
/** Matches any JS Unicode escape for printable ASCII (0x20–0x7F, covering all ASCII identifier chars). */
const ASCII_UNICODE_ESCAPE_RE = /\\u(?:00[2-7][0-9a-fA-F]|\{0*[2-7][0-9a-fA-F]\})/;

/**
 * `@source-text-assertion-ok` markers, by the line the marker text sits on.
 *
 * Read from COMMENTS only, never from raw lines: a raw-line scan accepted
 * `const doc = 'write @source-text-assertion-ok fake';` as a genuine marker, so
 * a STRING could excuse a real finding — a silent fail-open in the direction
 * this gate exists to prevent.
 *
 * Every comment is trivia of some token, so walking the token tree reaches all
 * of them, `}` and the end-of-file token included. BOTH sides are needed, not
 * just leading: TypeScript attaches a comment that follows code on the SAME
 * line to the preceding token as TRAILING trivia, so a marker written
 * `assert.ok(…); // @source-text-assertion-ok why` is not leading trivia of
 * anything — reading only leading ranges lost every same-line marker, which is
 * a documented spelling of the escape hatch.
 *
 * This is the whole reason `stripComments` is gone: the parser already knows
 * which `//` is a comment and which is inside a string or a regex literal, and
 * getting that wrong is what once blanked a whole file and left the gate quiet.
 */
function markersByLine(sourceFile, text, getLeadingCommentRanges = ts.getLeadingCommentRanges) {
  const markers = new Map();
  const seen = new Set();
  const record = (range) => {
    if (seen.has(range.pos)) return;
    seen.add(range.pos);
    const body = text.slice(range.pos, range.end);
    const m = MARKER.exec(body);
    if (!m) return;
    const line = sourceFile.getLineAndCharacterOfPosition(range.pos + m.index).line + 1;
    markers.set(line, (m[1] || '').trim());
  };
  const visitToken = (node) => {
    const children = node.getChildren(sourceFile);
    if (children.length === 0) {
      for (const r of getLeadingCommentRanges(text, node.getFullStart()) ?? []) record(r);
      for (const r of ts.getTrailingCommentRanges(text, node.getEnd()) ?? []) record(r);
      return;
    }
    for (const child of children) visitToken(child);
  };
  visitToken(sourceFile);
  return markers;
}

/** TRUE when any string or template literal in the tree names a source file. */
function namesASourceFile(sourceFile) {
  let found = false;
  walk(sourceFile, (n) => {
    if (found) return;
    if (ts.isStringLiteralLike(n)) {
      if (!isModuleSpecifierLiteral(n) && SOURCE_LITERAL.test(n.text)) found = true;
      return;
    }
    // A template with substitutions has no single `.text`; each literal span is
    // its own chance to end in an extension (`` `${dir}/Thing.tsx` ``).
    if (ts.isTemplateExpression(n)) {
      if (SOURCE_LITERAL.test(n.head.text)) found = true;
      for (const span of n.templateSpans) if (SOURCE_LITERAL.test(span.literal.text)) found = true;
    }
  });
  return found;
}

/**
 * @param {string} original Raw file text (comments intact — markers live there).
 * @param {string} [fileName] Used only to pick the TS-vs-TSX grammar.
 * @returns {{ flagged: boolean, hits: Array<{line: number, text: string}>,
 *             marked: Array<{line: number, reason: string}>,
 *             unusedMarkers: number[] }}
 */
export function analyze(
  original,
  fileName = 'source.tsx',
  {
    createSourceFile = ts.createSourceFile,
    getLeadingCommentRanges = ts.getLeadingCommentRanges,
  } = {},
) {
  // Sound pre-filter before paying for `ts.createSourceFile`:
  // - `markersByLine` matches only raw comment slices containing `MARKER_TOKEN`
  //   (comments have no escape decoding).
  // - `performsRead` matches only AST `Identifier` nodes whose `.text` is in
  //   `READ_NAMES`. An identifier can spell one of those names only if its
  //   literal text appears in `original` or it uses a Unicode escape (`\u`).
  // When neither can exist, `analyze` is guaranteed to return an empty result.
  const hasMarkerToken = original.includes(MARKER_TOKEN);
  const mayPerformRead =
    READ_NAME_LIST.some((name) => original.includes(name)) || ASCII_UNICODE_ESCAPE_RE.test(original);
  if (!hasMarkerToken && !mayPerformRead) {
    return { flagged: false, hits: [], marked: [], unusedMarkers: [] };
  }

  // `createSourceFile`, NOT `createScanner`. TypeScript resolves regex versus
  // division in the PARSER, by calling `reScanSlashToken` when the grammar says
  // a regex is allowed; the scanner on its own never makes that call and gets
  // the same class of question wrong that the hand-rolled lexer did.
  const sourceFile = createSourceFile(
    fileName,
    original,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  // `markersByLine` calls `node.getChildren(sourceFile)` across the whole tree
  // to inspect comment trivia; skip it whenever no marker token is present.
  const markers = hasMarkerToken ? markersByLine(sourceFile, original, getLeadingCommentRanges) : new Map();

  // `performsRead` over the whole file is the same question as "does this
  // file read anything at all", so it is the same function.
  if (!performsRead(sourceFile) || !namesASourceFile(sourceFile)) {
    return { flagged: false, hits: [], marked: [], unusedMarkers: [...markers.keys()] };
  }

  const rawLines = original.split('\n');
  const lineOf = (pos) => sourceFile.getLineAndCharacterOfPosition(pos).line + 1;

  const tainted = computeTainted(sourceFile);
  const hits = [];
  const marked = [];
  const usedMarkers = new Set();

  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.name)) return;
    if (!PREDICATE_METHODS.has(callee.name.text)) return;

    // The subject is the receiver AND the arguments, because both spellings
    // occur: `source.includes(x)` and `assert.match(source, /x/)`.
    const subject = [callee.expression, ...node.arguments];
    if (!subject.some((s) => [...valueIdentifiers(s)].some((n) => tainted.has(n)))) return;

    const line = lineOf(callee.name.getStart(sourceFile));

    // A marker excuses the predicate on its own line, or on any line from one
    // above the ENCLOSING STATEMENT down to the predicate.
    //
    // The scanning version walked up over lines a regex called continuations,
    // and a COMMENT INSIDE the assertion stopped the walk dead — so the marker
    // the gate prints as the remedy did not reach the predicate, and was then
    // reported as excusing nothing. CI failed twice and the printed fix did not
    // work. The statement's own range has no such hole, and unlike "treat blank
    // lines as continuations" it cannot reach across a gap to an unrelated
    // predicate: a different statement is a different range.
    const first = lineOf(enclosingStatement(node).getStart(sourceFile));
    let markerLine = null;
    for (let candidate = line; candidate >= first - 1; candidate--)
      if (markers.has(candidate)) { markerLine = candidate; break; }

    if (markerLine !== null && markers.get(markerLine)) {
      usedMarkers.add(markerLine);
      marked.push({ line, reason: markers.get(markerLine) });
      return;
    }
    hits.push({ line, text: rawLines[line - 1]?.trim() ?? '' });
  });

  hits.sort((a, b) => a.line - b.line);
  marked.sort((a, b) => a.line - b.line);

  return {
    flagged: hits.length > 0,
    hits,
    marked,
    unusedMarkers: [...markers.keys()].filter((l) => !usedMarkers.has(l)).sort((a, b) => a - b),
  };
}

export { reportFindings, reportNewEntries } from './lib/source-text-assertions-report.mjs';
