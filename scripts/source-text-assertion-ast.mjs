/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sibling-extracted from source-text-assertion-detect.mjs when that file was
 * allowlisted; imported there and by source-text-assertion-taint.mjs.
 *
 * The syntax-tree helpers the taint rules and the detector read their input
 * through: a depth-first walk, wrapper stripping, callback candidates, callee
 * and function names, bound and value identifiers, returned expressions, and
 * the enclosing statement of a node. None of them decides what is tainted.
 */

import ts from 'typescript';

/** Depth-first over every node in the tree. */
export function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/**
 * Strip the wrappers that change how an expression is SPELLED and not what it
 * IS: parentheses, `as`, `satisfies`, `!`, and the angle-bracket assertion.
 *
 * Needed wherever a node is inspected STRUCTURALLY — "is this argument a
 * function?", "is it an identifier naming one?". A subtree walk does not care,
 * because it descends through the wrapper anyway; a `ts.isFunctionLike` check
 * on the wrapper answers no and taints nothing.
 *
 * Deliberately NOT applied to a call's CALLEE. `(fn)(source)` must stay in the
 * fail-closed branch of computeTainted (source-text-assertion-taint.mjs),
 * which is where the scanning version put it and where an undecidable callee
 * belongs.
 *
 * Every predicate is called DIRECTLY, with no `?.` guard. The first version
 * wrote `ts.isSatisfiesExpression?.(n) ?? false` out of caution about the API
 * surface, which is a fail-open dressed as defensiveness: a renamed or missing
 * predicate would answer "not a wrapper" and silently stop unwrapping, instead
 * of throwing where someone would see it. `typescript@^6.0.3` exports all five
 * (checked), and if a future version does not, this should break loudly.
 * Reported by CodeRabbit on #3177.
 */
function unwrap(node) {
  let n = node;
  while (
    n &&
    (ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n) ||
      ts.isTypeAssertionExpression(n))
  )
    n = n.expression;
  return n;
}

/**
 * The expressions a callback slot can actually evaluate to, looking through the
 * operators that SELECT between callbacks without being one: `?:`, `&&`, `||`,
 * `??`, the comma operator, and a spread.
 *
 * Only used to resolve a callback passed BY NAME. Function expressions are
 * found by walking the argument instead, which needs no enumeration.
 */
export function callbackCandidates(node, out = []) {
  const n = unwrap(node);
  if (!n) return out;
  if (ts.isConditionalExpression(n)) {
    callbackCandidates(n.whenTrue, out);
    callbackCandidates(n.whenFalse, out);
    return out;
  }
  const SELECTORS = new Set([
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.CommaToken,
  ]);
  if (ts.isBinaryExpression(n) && SELECTORS.has(n.operatorToken.kind)) {
    callbackCandidates(n.left, out);
    callbackCandidates(n.right, out);
    return out;
  }
  if (ts.isSpreadElement(n)) return callbackCandidates(n.expression, out);
  out.push(n);
  return out;
}

/**
 * The name a callee resolves to, for `f(…)`, `fs.readFileSync(…)` and
 * `a.b.c(…)` alike — the rightmost identifier, which is the one that says what
 * is being called. `null` when the callee is anything else, which is the
 * fail-closed case in computeTainted (source-text-assertion-taint.mjs).
 */
export function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) return expr.name.text;
  return null;
}

/**
 * Identifiers in `node` at VALUE position — property names after `.` excluded,
 * so `fs.readFileSync` contributes `fs` and not `readFileSync`, and `a.source`
 * does not contribute `source`.
 *
 * The scanning version did this with a regex that dropped any name preceded by
 * a dot, which cost it two silent bugs around `$` (not a word character, so a
 * leading `\b` never matched). The tree says which identifiers are property
 * names, so neither case can come back.
 */
export function valueIdentifiers(node) {
  const names = new Set();
  walk(node, (n) => {
    if (!ts.isIdentifier(n)) return;
    const parent = n.parent;
    if (parent && ts.isPropertyAccessExpression(parent) && parent.name === n) return;
    if (parent && ts.isQualifiedName(parent) && parent.right === n) return;
    if (parent && ts.isPropertyAssignment(parent) && parent.name === n) return;
    if (parent && ts.isBindingElement(parent) && parent.propertyName === n) return;
    names.add(n.text);
  });
  return names;
}

/** Every identifier a binding name binds, destructuring patterns included. */
export function boundNames(name) {
  const out = [];
  if (ts.isIdentifier(name)) return [name.text];
  walk(name, (n) => {
    if (!ts.isBindingElement(n)) return;
    if (ts.isIdentifier(n.name)) out.push(n.name.text);
  });
  return out;
}

/** Every name a function's parameter list binds, as one array per parameter. */
export function parameterNames(fn) {
  return fn.parameters.map((p) => boundNames(p.name));
}

/**
 * The name a function-like is KNOWN BY at its declaration: its own name, or the
 * variable it is assigned to. Anonymous callbacks have none, and taint reaches
 * their parameters through the receiver rule in computeTainted
 * (source-text-assertion-taint.mjs) instead.
 */
export function functionName(fn) {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
  // Up THROUGH the wrappers: in `const f = ((x) => …)` the arrow's parent is
  // the parenthesis, not the declaration, so the helper had no name and its
  // call sites tainted nothing.
  let parent = fn.parent;
  while (parent && unwrap(parent) !== parent) parent = parent.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (parent && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (
    parent &&
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(parent.left)
  )
    return parent.left.text;
  return null;
}

/** The expressions a function-like can return, concise arrow bodies included. */
export function returnedExpressions(fn) {
  if (fn.body && !ts.isBlock(fn.body)) return [fn.body];
  const out = [];
  if (!fn.body) return out;
  walk(fn.body, (n) => {
    // A nested function's `return` belongs to that function, not this one.
    if (ts.isReturnStatement(n) && n.expression && enclosingFunction(n) === fn) out.push(n.expression);
  });
  return out;
}

/** The nearest function-like ancestor of `node`, or `null` at top level. */
function enclosingFunction(node) {
  for (let n = node.parent; n; n = n.parent) if (ts.isFunctionLike(n)) return n;
  return null;
}

/** The nearest Statement ancestor of `node` — the marker's reach (#3174). */
export function enclosingStatement(node) {
  for (let n = node; n; n = n.parent) if (ts.isStatement(n)) return n;
  return node;
}
