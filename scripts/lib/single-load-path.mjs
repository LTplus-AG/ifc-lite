/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Detector behind `check-single-load-path.mjs` (#12216). Finds calls to an
 * IFC/IFCX data-model parser entry point in one viewer source file:
 *
 *   - `new IfcParser(...)`, `new ColumnarParser(...)`
 *   - `x.parseColumnar(...)` (the parser and its worker client)
 *   - `parseModel(`, `parseAuto(`, `parseIfcx(`, `parseFederatedIfcx(`,
 *     `parseIfcxViewerModel(` called by name, or as `x.<name>(` except
 *     `x.parseIfcx(`, which is the injected collab dependency, not the parser
 *
 * Matching is by name on the AST, so comments and strings never count. An
 * import alias (`import { parseIfcx as p }`) is not followed.
 */

import ts from 'typescript';

const CONSTRUCTORS = new Set(['IfcParser', 'ColumnarParser']);
const FUNCTIONS = new Set(['parseModel', 'parseAuto', 'parseIfcx', 'parseFederatedIfcx', 'parseIfcxViewerModel']);
const METHODS = new Set(['parseColumnar', 'parseModel', 'parseAuto', 'parseFederatedIfcx', 'parseIfcxViewerModel']);

/** Test code, fixtures and harnesses may parse freely; only production files are gated. */
export function isViewerProductionFile(path) {
  return /\.tsx?$/.test(path)
    && !/(?:\.test|\.spec|\.d|\.test-support|\.fixture|\.harness)\.tsx?$/.test(path)
    && !/(?:^|\/)(?:test|__fixtures__)\//.test(path.replace(/^apps\/viewer\/src\//, ''));
}

/** @returns {{ line: number, call: string }[]} */
export function scanParserEntryCalls(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true,
    path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits = [];
  const hit = (node, call) => hits.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, call });
  const visit = (node) => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && CONSTRUCTORS.has(node.expression.text)) {
      hit(node, `new ${node.expression.text}(`);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && FUNCTIONS.has(callee.text)) hit(node, `${callee.text}(`);
      else if (ts.isPropertyAccessExpression(callee) && METHODS.has(callee.name.text)) hit(node, `.${callee.name.text}(`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/**
 * Reviewed-list format: `<repo path>  # <reason>`, one per line; `#` lines are
 * comments. A row without a reason is rejected, since the reason is the review.
 * @returns {Map<string, string>} path -> reason
 */
export function parseReviewedList(text) {
  const rows = new Map();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(\S+)\s+#\s*(\S.*)$/.exec(line);
    if (!match) throw new Error(`single-load-path reviewed list line ${index + 1}: expected "<path>  # <reason>", got "${line}"`);
    if (rows.has(match[1])) throw new Error(`single-load-path reviewed list: duplicate row ${match[1]}`);
    rows.set(match[1], match[2]);
  }
  return rows;
}

/**
 * @param {Map<string, {line: number, call: string}[]>} hitsByFile production files with at least one call
 * @param {Map<string, string>} reviewed
 * @returns {{ unreviewed: string[], stale: string[] }}
 */
export function judgeSingleLoadPath(hitsByFile, reviewed) {
  const unreviewed = [];
  for (const [path, hits] of hitsByFile) {
    if (reviewed.has(path)) continue;
    for (const { line, call } of hits) unreviewed.push(`${path}:${line}: ${call}`);
  }
  const stale = [...reviewed.keys()].filter((path) => !hitsByFile.has(path));
  return { unreviewed, stale };
}
