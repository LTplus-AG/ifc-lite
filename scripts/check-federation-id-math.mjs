#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GATE for issue #12215: hand-rolled federation id arithmetic.
 *
 * A federated model's renderer ids are `localId + idOffset`. The forward map
 * has one home (`toGlobalIdFromModels` / `FederationRegistry.toGlobalId`), and
 * so does the way back: `resolveEntityRef` (via
 * `modelSlice.resolveGlobalIdFromModels`) when the owner is unknown, because it
 * also knows overlay-allocated ids from `StoreEditor` that the registry does
 * not, and `localIdInParseRange` / `localIdInOverlay` for a range test.
 * A third copy of the arithmetic drifts (#2697, #3343).
 *
 * Run: `node scripts/check-federation-id-math.mjs`
 *
 * ## What it flags
 *
 * A `+`, `-`, `+=` or `-=` with exactly one operand that reads an `idOffset`:
 * a bare `idOffset` identifier, a `.idOffset` property (through `!`, parens,
 * casts and a `?? 0` / `|| 0` default). An expression with an offset on BOTH
 * sides (`a.idOffset - b.idOffset`, a sort comparator) is ordering, not id
 * math, and is not a hit. Comments and strings never are: this walks the
 * TypeScript AST. BLIND SPOTS: an alias (`const off = model.idOffset; g - off`)
 * and a ternary (`cond ? m.idOffset : 0`) are not followed, so the gate catches
 * the spelling the issue counted, not every possible one.
 *
 * Scanned: production `.ts` / `.tsx` under `packages/<pkg>/src` and
 * `apps/<app>/src`; tests, test support, fixtures and `.d.ts` are skipped.
 *
 * ## Reviewed list and vacuity
 *
 * `scripts/federation-id-math-reviewed-files.txt` holds `<count> <path>  #
 * reason` rows for the sites that are legitimate (ingest-time offsetting, the
 * canonical helpers, export id spaces, inverses over a model's own meshes).
 * A file's hit count must EQUAL its row: a new site fails, a removed one fails
 * as stale until the row is lowered or deleted. The scan fails loudly when a
 * root is missing or it reads fewer than FILE_FLOOR files.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMainEntry } from './lib/is-main-entry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REVIEWED_PATH = join(ROOT, 'scripts', 'federation-id-math-reviewed-files.txt');
export const FILE_FLOOR = 2000;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'test', '__tests__', 'fixtures', '__fixtures__']);
const ARITHMETIC = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
]);
const DEFAULTING = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken]);

/** Production TypeScript source, not a test, test support, fixture or declaration. */
export function isProductionSource(name) {
  return /\.tsx?$/.test(name) && !/\.(test|spec|test-support|d)\.tsx?$/.test(name) && !/-fixture\.tsx?$/.test(name);
}

function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)
  ) node = node.expression;
  return node;
}

/** True when `node` evaluates to some model's `idOffset`. */
function readsIdOffset(node) {
  node = unwrap(node);
  if (ts.isIdentifier(node)) return node.text === 'idOffset';
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'idOffset';
  if (ts.isElementAccessExpression(node)) {
    return ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'idOffset';
  }
  if (ts.isBinaryExpression(node) && DEFAULTING.has(node.operatorToken.kind)) return readsIdOffset(node.left);
  return false;
}

/** Every hand-rolled offset site in one file: `{ path, line, text }`. */
export function scanSource(path, src) {
  // Every hit spells `idOffset`; skipping the parse for the ~99% of files that
  // never mention it takes the gate from ~25 s to ~4 s.
  if (!src.includes('idOffset')) return [];
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, kind);
  const hits = [];
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && ARITHMETIC.has(node.operatorToken.kind)
      && readsIdOffset(node.left) !== readsIdOffset(node.right)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      hits.push({ path, line, text: node.getText(file).replace(/\s+/g, ' ') });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(abs, out);
    } else if (isProductionSource(name)) out.push(abs);
  }
}

/** `packages/<pkg>/src` and `apps/<app>/src` under `root`. */
export function scanRoots(root) {
  return ['packages', 'apps'].flatMap((group) => {
    const base = join(root, group);
    if (!existsSync(base)) return [];
    return readdirSync(base)
      .filter((name) => existsSync(join(base, name, 'src')))
      .map((name) => `${group}/${name}/src`);
  });
}

/** Parse `<count> <path>  # reason` rows into a Map of path -> count. */
export function parseReviewed(text) {
  const rows = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^([1-9]\d*)\s+(\S+)$/.exec(line);
    if (!m || !/#\s*\S/.test(raw)) throw new Error(`reviewed row needs "<count >= 1> <path>  # reason" (delete a row instead of setting it to 0): ${raw}`);
    if (rows.has(m[2])) throw new Error(`duplicate reviewed row: ${m[2]}`);
    rows.set(m[2], Number(m[1]));
  }
  return rows;
}

export function runCheck(root, { roots = scanRoots(root), reviewed = new Map(), fileFloor = FILE_FLOOR } = {}) {
  const errors = [];
  const files = [];
  if (roots.length === 0) errors.push('no packages/*/src or apps/*/src scan roots found');
  for (const r of roots) {
    const abs = join(root, r);
    if (!existsSync(abs)) errors.push(`scan root missing: ${r}`);
    else walk(abs, files);
  }
  if (files.length < fileFloor) errors.push(`refusing a suspiciously small scan: ${files.length} source files`);
  const byPath = new Map();
  let sites = 0;
  for (const abs of files) {
    const path = relative(root, abs).split(sep).join('/');
    const hits = scanSource(path, readFileSync(abs, 'utf8'));
    sites += hits.length;
    if (hits.length) byPath.set(path, hits);
  }
  const violations = [];
  for (const [path, hits] of byPath) {
    if (hits.length > (reviewed.get(path) ?? 0)) violations.push(...hits);
  }
  const stale = [];
  for (const [path, count] of reviewed) {
    const found = byPath.get(path)?.length ?? 0;
    if (found < count) stale.push({ path, count, found });
  }
  return { errors, violations, stale, scanned: files.length, sites };
}

function main() {
  const reviewed = parseReviewed(readFileSync(REVIEWED_PATH, 'utf8'));
  const { errors, violations, stale, scanned, sites } = runCheck(ROOT, { reviewed });
  for (const e of errors) console.error(`error: ${e}`);
  for (const v of violations) {
    console.error(
      `${v.path}:${v.line}: hand-rolled federation id arithmetic: ${v.text}\n` +
        '  Use toGlobalIdFromModels / FederationRegistry.toGlobalId for model+expressId -> globalId,\n' +
        '  resolveEntityRef (modelSlice.resolveGlobalIdFromModels) for globalId -> model+expressId\n' +
        '  (it knows overlay-allocated ids; FederationRegistry.fromGlobalId does not), or\n' +
        '  localIdInParseRange / localIdInOverlay for a range test. A legitimate offsetter\n' +
        '  (ingest, export id space) takes a row with a reason in\n' +
        '  scripts/federation-id-math-reviewed-files.txt (#12215).',
    );
  }
  for (const s of stale) {
    console.error(
      `stale reviewed row: ${s.count} ${s.path} (found ${s.found}); lower or delete it in ` +
        'scripts/federation-id-math-reviewed-files.txt',
    );
  }
  if (errors.length || violations.length || stale.length) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `federation id math gate passed (${scanned} source files, ${sites} reviewed sites in ${reviewed.size} files)`,
  );
}

if (isMainEntry(import.meta.url)) main();
