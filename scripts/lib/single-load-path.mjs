/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Detector for `check-single-load-path.mjs` (#12216). Matches parser entry
 * points by name on the AST, so comments and strings never count. Not
 * followed: a renamed binding (`import { parseIfcx as p }`, `{ parseIfcx: p }`,
 * `const p = ifcx.parseIfcx`), `x['parseColumnar'](`, and `.call`/`.apply`.
 */

import ts from 'typescript';
import { compareToBaseline } from './count-ratchet.mjs';

const CONSTRUCTORS = new Set(['IfcParser', 'ColumnarParser']);
const PARSE_CALLS = new Set(['parseColumnar', 'parseModel', 'parseAuto', 'parseIfcx', 'parseFederatedIfcx', 'parseIfcxViewerModel']);
const MENTIONS = new RegExp(`\\b(?:${[...CONSTRUCTORS, ...PARSE_CALLS].join('|')})\\b`);

/** Test code, fixtures and harnesses may parse freely; only production files are gated. */
export function isViewerProductionFile(path) {
  return /\.[cm]?[jt]sx?$/.test(path)
    && !/(?:\.test|\.spec|\.d|\.test-support|\.fixture|\.harness)\.[cm]?[jt]sx?$/.test(path)
    && !/\/(?:test|__tests__|__fixtures__)\//.test(path);
}

/** @returns {{ line: number, call: string }[]} */
export function scanParserEntryCalls(path, text) {
  if (!MENTIONS.test(text)) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const hits = [];
  const hit = (node, call) => hits.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, call });
  const visit = (node) => {
    const isNew = ts.isNewExpression(node);
    if (isNew || ts.isCallExpression(node)) {
      // `Name(` or `ns.Name(`: what a named, namespace or dynamic import produces.
      const callee = node.expression;
      const id = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
      if (id && (isNew ? CONSTRUCTORS : PARSE_CALLS).has(id.text)) {
        hit(id, `${isNew ? 'new ' : id === callee ? '' : '.'}${id.text}(`);
      }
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
  const counts = Object.fromEntries([...hitsByFile].map(([path, hits]) => [path, hits.length]));
  const { regressions, improvements } = compareToBaseline(counts, Object.fromEntries(reviewed));
  return {
    unreviewed: regressions.map(({ key, count, allowed }) => {
      const sites = hitsByFile.get(key).map(({ line, call }) => `${line}: ${call}`).join(', ');
      return `${key}: ${count} call(s), ${allowed} reviewed (${sites})`;
    }),
    stale: improvements.map(({ key, count, allowed }) => `${key}: ${count} call(s), row says ${allowed}`),
  };
}
