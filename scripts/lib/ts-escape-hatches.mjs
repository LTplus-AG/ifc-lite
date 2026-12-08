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

// A swallow with this comment in its catch block or `.catch(...)` call is sanctioned and not counted. Anchored:
// it is tested against one comment's text at a time.
const SANCTION_RE = /^(?:\/{2,}|\/\*+)[\s*]*swallow-ok:[ \t]*[^\s*]/;

const SOURCE_RE = /\.(?:[mc]?ts|tsx)$/;
// Tests cast partial mocks and assert type errors on purpose (`@ts-expect-error`), so they are out of scope.
const EXCLUDED_RE = /\.d\.[mc]?ts$|\.(?:test|spec)\.(?:[mc]?ts|tsx)$|(?:^|\/)(?:__tests?__|__fixtures__|tests?|test-support|e2e|fixtures?|generated|pkg|dist|node_modules)\//;

export const isScanned = (path) => SOURCE_RE.test(path) && !EXCLUDED_RE.test(path);

// Every category needs one of these words in the text; most files have none, and parsing is the cost.
const MAYBE_HATCH_RE = /\bany\b|\bunknown\b|\bcatch\b|@ts-/i;
const emptyCounts = () => Object.fromEntries(CATEGORIES.map((category) => [category, 0]));

/** Strip parentheses around an expression or a type: `((x))`, `(unknown)`. */
const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression)
  : ts.isParenthesizedTypeNode(node) ? unwrap(node.type) : node);
/** The outermost parenthesised wrapper of `node` (itself when unwrapped): `(x as unknown)`, `(any)`. */
const topOf = (node) => (ts.isParenthesizedExpression(node.parent) || ts.isParenthesizedTypeNode(node.parent) ? topOf(node.parent) : node);
const isAssertion = (node) => ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
// `{}`, `{ /* comment */ }`, `{ ; }` and `{ {} }` all drop the error.
const isEmptyBlock = (block) => block.statements.every((statement) =>
  (ts.isBlock(statement) ? isEmptyBlock(statement) : ts.isEmptyStatement(statement)));
// `void` of a literal, a name, `this`/`true`/`false`/`null` or `-1`: nothing runs, the error is dropped.
const VOID_KEYWORDS = new Set([ts.SyntaxKind.ThisKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword]);
const isInertOperand = (node) => ts.isLiteralExpression(node) || ts.isIdentifier(node) || VOID_KEYWORDS.has(node.kind)
  || (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand));
/** The `catch` name in `p.catch(...)` or `p['catch'](...)`, else undefined. */
function catchName(callee) {
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'catch') return callee.name;
  const key = ts.isElementAccessExpression(callee) ? callee.argumentExpression : undefined;
  return key && ts.isStringLiteralLike(key) && key.text === 'catch' ? key : undefined;
}

/** `() => {}`, `() => undefined`, `() => null`, `() => void 0`, or the function-expression forms. */
function isSwallowingHandler(handler) {
  const fn = unwrap(handler);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  const body = unwrap(fn.body);
  if (ts.isBlock(body)) return isEmptyBlock(body);
  return body.kind === ts.SyntaxKind.NullKeyword
    || (ts.isIdentifier(body) && body.text === 'undefined')
    || (ts.isVoidExpression(body) && isInertOperand(unwrap(body.expression)));
}

/**
 * Does `node`, from `start` on, hold a `swallow-ok:` comment? A comment there is trivia beside one of
 * its tokens (trailing on the same line, else leading), so reading only those ranges never mistakes a
 * string for one.
 */
function hasSanction(sourceFile, node, start) {
  const { text } = sourceFile;
  if (!text.slice(start, node.end).includes('swallow-ok')) return false;
  const marks = (ranges) => (ranges ?? [])
    .some(({ pos, end }) => pos >= start && end <= node.end && SANCTION_RE.test(text.slice(pos, end)));
  const visit = (child) => marks(ts.getLeadingCommentRanges(text, child.pos))
    || marks(ts.getTrailingCommentRanges(text, child.end)) || child.getChildren(sourceFile).some(visit);
  return visit(node);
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

  // The parser records the `@ts-ignore` / `@ts-expect-error` directives tsc honours (`commentDirectives`
  // is internal; the self-test pins it, so a TypeScript upgrade that drops it fails there).
  for (const { type, range } of sourceFile.commentDirectives ?? []) {
    if (type === ts.CommentDirectiveType.Ignore) record('ts-ignore', range.pos);
  }
  // `@ts-nocheck` is a pragma the parser resolves into `checkJsDirective` (internal too, pinned the same way).
  if (sourceFile.checkJsDirective?.enabled === false) record('ts-ignore', sourceFile.checkJsDirective.pos);

  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const type = topOf(node);
      // `x as any` / `<any>x` is the banned form; every other written `any` is ratcheted.
      record(isAssertion(type.parent) && type.parent.type === type ? 'as-any' : 'any-type', node.getStart(sourceFile));
    } else if (isAssertion(node) && unwrap(node.type).kind === ts.SyntaxKind.UnknownKeyword && isAssertion(topOf(node).parent)) {
      record('as-unknown-as', topOf(node).parent.getStart(sourceFile));
    } else if (ts.isCatchClause(node) && isEmptyBlock(node.block) && !hasSanction(sourceFile, node.block, node.block.getStart(sourceFile))) {
      record('catch-swallow', node.getStart(sourceFile));
    } else if (ts.isCallExpression(node) && node.arguments.length === 1 && isSwallowingHandler(node.arguments[0])) {
      const name = catchName(node.expression);
      // Anywhere inside the parentheses: `.catch(() => undefined /* swallow-ok: ... */)` counts too.
      if (name && !hasSanction(sourceFile, node, node.arguments.pos)) record('promise-swallow', name.getStart(sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { counts, sites };
}

/** Scan production TypeScript under apps/ and packages/: tracked, plus untracked files git does not ignore. */
export function scanTree(repoRoot) {
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', 'apps/', 'packages/'], {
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
