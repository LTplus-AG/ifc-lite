/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Detector for `check-single-load-path.mjs` (#12216). Matches parser entry
 * points by name on the AST, so comments and strings never count. An import
 * alias (`import { parseIfcx as p }`) is not followed.
 */

import ts from 'typescript';

const CONSTRUCTORS = new Set(['IfcParser', 'ColumnarParser']);
const FUNCTIONS = new Set(['parseModel', 'parseAuto', 'parseIfcx', 'parseFederatedIfcx', 'parseIfcxViewerModel']);
const METHODS = new Set([...FUNCTIONS, 'parseColumnar']);
const MENTIONS = new RegExp(`\\b(?:${[...CONSTRUCTORS, ...METHODS].join('|')})\\b`);

/** Test code, fixtures and harnesses may parse freely; only production files are gated. */
export function isViewerProductionFile(path) {
  return /\.tsx?$/.test(path)
    && !/(?:\.test|\.spec|\.d|\.test-support|\.fixture|\.harness)\.tsx?$/.test(path)
    && !/\/(?:test|__tests__|__fixtures__)\//.test(path);
}

/** `Name` or `ns.Name`, the callee shapes a named or namespace/dynamic import produces. */
function calleeName(node) {
  if (ts.isIdentifier(node)) return { name: node.text, at: node, member: false };
  if (ts.isPropertyAccessExpression(node)) return { name: node.name.text, at: node.name, member: true };
  return null;
}

/** @returns {{ line: number, call: string }[]} */
export function scanParserEntryCalls(path, text) {
  if (!MENTIONS.test(text)) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const hits = [];
  const hit = (node, call) => hits.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, call });
  const visit = (node) => {
    const callee = (ts.isNewExpression(node) || ts.isCallExpression(node)) ? calleeName(node.expression) : null;
    if (callee && ts.isNewExpression(node) && CONSTRUCTORS.has(callee.name)) hit(callee.at, `new ${callee.name}(`);
    else if (callee && ts.isCallExpression(node) && (callee.member ? METHODS : FUNCTIONS).has(callee.name)) {
      hit(callee.at, `${callee.member ? '.' : ''}${callee.name}(`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/**
 * Rows are `<count> <repo path>  # <reason>`; `#` lines are comments. A row
 * without a reason is rejected, since the reason is the review.
 * @returns {Map<string, number>} reviewed path -> reviewed call count
 */
export function parseReviewedList(text) {
  const rows = new Map();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([1-9]\d*)\s+(\S+)\s+#\s*\S/.exec(line);
    if (!match) throw new Error(`single-load-path reviewed list line ${index + 1}: expected "<count> <path>  # <reason>", got "${line}"`);
    if (rows.has(match[2])) throw new Error(`single-load-path reviewed list: duplicate row ${match[2]}`);
    rows.set(match[2], Number(match[1]));
  }
  return rows;
}

/**
 * A file's calls must equal its reviewed count: more is an unreviewed call,
 * fewer (or a row for a file with none) is a stale row to lower or delete.
 * @param {Map<string, {line: number, call: string}[]>} hitsByFile production files with at least one call
 * @param {Map<string, number>} reviewed
 * @returns {{ unreviewed: string[], stale: string[] }}
 */
export function judgeSingleLoadPath(hitsByFile, reviewed) {
  const unreviewed = [];
  for (const [path, hits] of hitsByFile) {
    const allowed = reviewed.get(path) ?? 0;
    if (hits.length <= allowed) continue;
    const sites = hits.map(({ line, call }) => `${line}: ${call}`).join(', ');
    unreviewed.push(`${path}: ${hits.length} call(s), ${allowed} reviewed (${sites})`);
  }
  const stale = [];
  for (const [path, allowed] of reviewed) {
    const count = hitsByFile.get(path)?.length ?? 0;
    if (count < allowed) stale.push(`${path}: ${count} call(s), row says ${allowed}`);
  }
  return { unreviewed, stale };
}
