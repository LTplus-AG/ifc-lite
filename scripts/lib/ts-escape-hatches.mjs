/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AST scanner behind scripts/check-ts-escape-hatches.mjs (#12211). One
 * single-file parse per source; no type checker, so `any` means the keyword
 * written in the source, not an inferred type.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** Categories that must stay at zero; the baseline cannot raise them. */
export const BANNED = ['as-any', 'ts-ignore'];
/** Categories whose totals may only fall. */
export const RATCHETED = ['any-type', 'as-unknown-as', 'catch-swallow', 'promise-swallow'];
const CATEGORIES = [...BANNED, ...RATCHETED];

// A swallow carrying this comment inside its handler is sanctioned and not counted. The handler is
// an empty block or a bare `undefined`/`null`/`void 0`, so its text holds no strings to misread.
const SANCTION_RE = /(?:\/\/|\/\*)\s*swallow-ok:[ \t]*[^\s*]/;
// TypeScript's own directive patterns (scanner.ts): a block comment is read from its last line only.
const IGNORE_LINE_RE = /^\/\/\/?\s*@ts-ignore\b/;
const IGNORE_BLOCK_RE = /^(?:\/|\*)*\s*@ts-ignore\b/;
// The whole-file opt-out is a pragma: it only works as a `//` comment before the first token.
const NOCHECK_RE = /^\/\/\/?\s*@ts-nocheck\b/;

const SOURCE_RE = /\.(?:[mc]?ts|tsx)$/;
// Tests cast partial mocks and assert type errors on purpose (`@ts-expect-error`), so they are out of scope.
const EXCLUDED_RE = /\.d\.[mc]?ts$|\.(?:test|spec)\.(?:[mc]?ts|tsx)$|(?:^|\/)(?:__tests?__|__fixtures__|tests?|test-support|e2e|fixtures?|generated|pkg|dist|node_modules)\//;

export const isScanned = (path) => SOURCE_RE.test(path) && !EXCLUDED_RE.test(path);

// Every category needs one of these words in the text; most files have none, and parsing is the cost.
const MAYBE_HATCH_RE = /\bany\b|\bunknown\b|\bcatch\b|@ts-/;
const emptyCounts = () => Object.fromEntries(CATEGORIES.map((category) => [category, 0]));

/** Every comment in the file, found as leading/trailing trivia of each token. */
function collectComments(sourceFile) {
  const text = sourceFile.text;
  const seen = new Map();
  // JSX text and literals are not trivia, but a neighbour's trailing-trivia scan can run into them.
  const opaque = [];
  const add = (ranges) => {
    for (const range of ranges ?? []) if (!seen.has(range.pos)) seen.set(range.pos, { ...range, text: text.slice(range.pos, range.end) });
  };
  const visit = (node) => {
    // A JSDoc node's children sit inside the comment text, where trivia scanning would misread it.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (ts.isJsxText(node) || ts.isLiteralKind(node.kind) || ts.isTemplateLiteralKind(node.kind)) {
      opaque.push([node.getStart(sourceFile), node.end]);
      return;
    }
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(sourceFile)) visit(child);
  };
  visit(sourceFile);
  return [...seen.values()].filter(({ pos }) => !opaque.some(([start, end]) => pos >= start && pos < end));
}

function isIgnoreDirective({ kind, text }) {
  if (kind === ts.SyntaxKind.SingleLineCommentTrivia) return IGNORE_LINE_RE.test(text);
  return IGNORE_BLOCK_RE.test(text.split(/\r?\n/).at(-1).trim());
}

const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
const outerOf = (node) => (ts.isParenthesizedExpression(node.parent) ? outerOf(node.parent) : node.parent);
const isAssertion = (node) => ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
// `{}`, `{ /* comment */ }` and `{ ; }` all drop the error.
const isEmptyBlock = (block) => block.statements.every((statement) => ts.isEmptyStatement(statement));

/** `() => {}`, `() => undefined`, `() => null`, `() => void 0`, or the function-expression forms. */
function isSwallowingHandler(handler) {
  const fn = unwrap(handler);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  const body = unwrap(fn.body);
  if (ts.isBlock(body)) return isEmptyBlock(body);
  return body.kind === ts.SyntaxKind.NullKeyword
    || (ts.isIdentifier(body) && body.text === 'undefined')
    || (ts.isVoidExpression(body) && ts.isNumericLiteral(unwrap(body.expression)));
}

/** Count escape hatches in one source file; `sites` lists each one for diagnostics. */
export function scanSource(text, { path }) {
  if (!MAYBE_HATCH_RE.test(text)) return { counts: emptyCounts(), sites: [] };
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const counts = emptyCounts();
  const sites = [];
  const record = (category, pos) => {
    counts[category]++;
    sites.push({ category, line: sourceFile.getLineAndCharacterOfPosition(pos).line + 1 });
  };
  const sanctioned = (node) => SANCTION_RE.test(node.getText(sourceFile));

  // Walking every token for trivia is the slow part, so only files that mention a directive pay for it.
  if (/@ts-(?:ignore|nocheck)/.test(text)) {
    for (const comment of collectComments(sourceFile)) if (isIgnoreDirective(comment)) record('ts-ignore', comment.pos);
    for (const { pos, end } of ts.getLeadingCommentRanges(text, 0) ?? []) {
      if (NOCHECK_RE.test(text.slice(pos, end))) record('ts-ignore', pos);
    }
  }

  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const { parent } = node;
      // `x as any` / `<any>x` is the banned form; every other written `any` is ratcheted.
      record(isAssertion(parent) && parent.type === node ? 'as-any' : 'any-type', node.getStart(sourceFile));
    } else if (isAssertion(node) && node.type.kind === ts.SyntaxKind.UnknownKeyword && isAssertion(outerOf(node))) {
      record('as-unknown-as', outerOf(node).getStart(sourceFile));
    } else if (ts.isCatchClause(node) && isEmptyBlock(node.block) && !sanctioned(node.block)) {
      record('catch-swallow', node.getStart(sourceFile));
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'catch' && node.arguments.length === 1
      && isSwallowingHandler(node.arguments[0]) && !sanctioned(node.arguments[0])) {
      record('promise-swallow', node.expression.name.getStart(sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { counts, sites };
}

/** Scan production TypeScript under apps/ and packages/: tracked, plus untracked files git does not ignore. */
export function scanTree(repoRoot) {
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps/', 'packages/'], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  }).split('\0')
    // A deleted file stays in the index until the deletion is staged.
    .filter((path) => isScanned(path) && existsSync(join(repoRoot, path))).sort();
  const totals = emptyCounts();
  const files = {};
  for (const path of paths) {
    const result = scanSource(readFileSync(join(repoRoot, path), 'utf8'), { path });
    files[path] = result;
    for (const category of CATEGORIES) totals[category] += result.counts[category];
  }
  return { totals, files };
}
