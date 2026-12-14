/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The AST predicates behind `scripts/check-wasm-disposal.mjs`: given a
 * `new GeometryProcessor(...)` and its enclosing scope, does the handle get a
 * deterministic release? The gate's header lists what these do not prove.
 */

import ts from 'typescript';

/** The nearest enclosing function-like node, or the source file. */
export function enclosingFunction(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isConstructorDeclaration(cur) ||
      ts.isSourceFile(cur)
    ) {
      return cur;
    }
    cur = cur.parent;
  }
  return null;
}

/**
 * `using x = ...` / `await using x = ...`
 *
 * Test the `Using` BIT only. `NodeFlags.AwaitUsing` is `Using | Const` (6), so
 * `flags & AwaitUsing` is non-zero for every ordinary `const` (2) — an
 * `|| (flags & AwaitUsing)` clause here silently accepts the entire codebase
 * and the gate reports success while checking nothing. `AwaitUsing` already
 * contains the `Using` bit, so this single test covers both forms.
 */
export function isUsingBinding(decl) {
  const list = decl.parent;
  if (!list || !ts.isVariableDeclarationList(list)) return false;
  return (list.flags & ts.NodeFlags.Using) === ts.NodeFlags.Using;
}

/** Does any `finally` block inside `scope` call `<name>.dispose()`? */
export function disposedInFinally(scope, name) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.isTryStatement(node) && node.finallyBlock) {
      const scan = (n) => {
        if (found) return;
        if (ts.isCallExpression(n)) {
          const target = n.expression;
          // p.dispose()  |  p?.dispose()
          if (
            (ts.isPropertyAccessExpression(target) || ts.isPropertyAccessChain?.(target)) &&
            target.name?.text === 'dispose'
          ) {
            const receiver = target.expression;
            if (ts.isIdentifier(receiver) && receiver.text === name) found = true;
            // p?.dispose() where receiver is a NonNullExpression etc.
            if (
              !found &&
              receiver &&
              ts.isIdentifier(receiver.expression ?? {}) &&
              receiver.expression.text === name
            ) {
              found = true;
            }
          }
        }
        ts.forEachChild(n, scan);
      };
      scan(node.finallyBlock);
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return found;
}

/**
 * Is the handle handed to something that owns its disposal?
 *
 *     geometryHandle = createGeometryProcessorDisposer(() => processor.dispose());
 *
 * A lexical `finally` is not always correct. In `useIfcLoader` the processor is
 * shared with the data-model parser via `getApi()`, so freeing it at the end of
 * the geometry block would free a handle the parser is still reading — the
 * disposal has to wait for whichever consumer finishes last (#2127). That is a
 * real disposal, expressed through an indirection this gate must not punish:
 * a check that fails the *correct* fix is the thing that gets checks disabled.
 *
 * Accepted shape: `name.dispose()` inside a function passed as an argument to a
 * call. Deliberately narrower than "mentions dispose anywhere" — a bare
 * `p.dispose()` on the success path only would still be flagged.
 */
export function handedToDisposer(scope, name) {
  let found = false;
  const disposesName = (node) => {
    let hit = false;
    const scan = (n) => {
      if (hit) return;
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'dispose' &&
        ts.isIdentifier(n.expression.expression) &&
        n.expression.expression.text === name
      ) {
        hit = true;
      }
      ts.forEachChild(n, scan);
    };
    scan(node);
    return hit;
  };
  const visit = (node) => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      for (const arg of node.arguments) {
        if ((ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) && disposesName(arg)) {
          found = true;
          break;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return found;
}

/**
 * Does `name` escape the scope that constructed it?
 *
 * A processor that is returned, or stored on an object/field, is owned by
 * whoever receives it — `packages/cli/src/commands/export.ts` returns
 * `{ bytes, gp }`, and `demesh-session.ts` assigns `this.gp` so `destroy()`
 * can free it. Neither is a leak, and neither is decidable from the
 * constructing scope alone.
 *
 * This gate deliberately proves a narrow thing: a processor that stays local
 * and is never freed. Flagging escapes as well would produce exactly the
 * false positives that get a check disabled — and issue #1959's own audit
 * lists both of the above under "correct, for the record".
 */
export function escapesScope(scope, name) {
  let escapes = false;
  /**
   * Is `target` declared inside this same scope? If so, assigning to it is a
   * local alias with the same lifetime, not an escape — `let alias; alias = p;`
   * keeps the handle exactly as local as it was, and accepting it would let a
   * leak through (greptile, #2129 review). Only assignment to a binding from an
   * OUTER scope — a module-level cache like `clash.ts`'s `sharedProcessor` —
   * actually moves ownership.
   */
  const declaredLocally = (target) => {
    let found = false;
    const scan = (n, depth = 0) => {
      if (found) return;
      // Do NOT descend into nested function scopes. A callback parameter that
      // happens to share the name — `[1].forEach((sharedProcessor) => …)` —
      // is a different binding, and treating it as a local declaration marks a
      // genuine module-level ownership transfer as a leak. That is a FALSE
      // POSITIVE, the direction that gets a gate switched off, so it matters
      // more than the over-acceptance cases this function also guards
      // (CodeRabbit, #2129 review).
      if (
        depth > 0 &&
        (ts.isFunctionDeclaration(n) ||
          ts.isFunctionExpression(n) ||
          ts.isArrowFunction(n) ||
          ts.isMethodDeclaration(n))
      ) {
        return;
      }
      // VariableDeclaration covers `let alias`; ParameterDeclaration covers
      // `function f(alias)`; BindingElement covers a destructured parameter or
      // declaration. A parameter is every bit as local as a `let` — checking
      // only VariableDeclaration let `function f(alias) { const p = new
      // GeometryProcessor(); alias = p; }` through as "ownership transfer",
      // accepting an undisposed handle.
      if (
        (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) &&
        ts.isIdentifier(n.name) &&
        n.name.text === target
      ) {
        found = true;
      }
      ts.forEachChild(n, (c) => scan(c, depth + 1));
    };
    // Parameters hang off the function node itself, not its body, so scan the
    // whole scope node rather than descending into the body first.
    scan(scope, 0);
    return found;
  };
  const mentionsName = (node) => {
    let hit = false;
    const scan = (n) => {
      if (hit) return;
      if (ts.isIdentifier(n) && n.text === name) hit = true;
      ts.forEachChild(n, scan);
    };
    scan(node);
    return hit;
  };
  const visit = (node) => {
    if (escapes) return;
    if (ts.isReturnStatement(node) && node.expression && mentionsName(node.expression)) {
      escapes = true;
    }
    // this.gp = gp  |  obj.field = gp  |  sharedProcessor = gp
    //
    // The last form is a module-level cache (`packages/cli/src/commands/clash.ts`
    // keeps one processor for the CLI process). Assigning to any binding other
    // than itself moves ownership out of this scope.
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.right) &&
      node.right.text === name &&
      (ts.isPropertyAccessExpression(node.left) ||
        (ts.isIdentifier(node.left) &&
          node.left.text !== name &&
          !declaredLocally(node.left.text)))
    ) {
      escapes = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return escapes;
}

/** The construction is the entire body of a function -> the caller owns it. */
export function isFactoryBody(newExpr) {
  const p = newExpr.parent;
  if (!p) return false;
  if (ts.isArrowFunction(p) && p.body === newExpr) return true;
  if (ts.isReturnStatement(p)) {
    const fn = enclosingFunction(p);
    // A bare `return new GeometryProcessor()` hands ownership out.
    return fn !== null && !ts.isSourceFile(fn);
  }
  return false;
}
