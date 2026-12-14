/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Unit tests for the check-wasm-disposal.mjs predicates (#1959, #2127, #2129).
// Each case parses a snippet and asks the predicates about its one
// `new GeometryProcessor()`, the way the gate does.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';
import {
  disposedInFinally, enclosingFunction, escapesScope, handedToDisposer, isFactoryBody, isUsingBinding,
} from './wasm-disposal-ast.mjs';

function site(code) {
  const src = ts.createSourceFile('x.ts', code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  let found = null;
  const visit = (n) => {
    if (!found && ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'GeometryProcessor') found = n;
    ts.forEachChild(n, visit);
  };
  visit(src);
  assert.ok(found, 'snippet has a construction');
  const decl = ts.isVariableDeclaration(found.parent) ? found.parent : null;
  return { node: found, decl, name: decl?.name.text ?? null, scope: enclosingFunction(found) ?? src };
}

test('isUsingBinding: using and await using, never a plain const or let', () => {
  assert.equal(isUsingBinding(site('function f() { using p = new GeometryProcessor(); }').decl), true);
  assert.equal(isUsingBinding(site('async function f() { await using p = new GeometryProcessor(); }').decl), true);
  // NodeFlags.AwaitUsing is Using | Const, so testing it would accept every const.
  assert.equal(isUsingBinding(site('function f() { const p = new GeometryProcessor(); }').decl), false);
  assert.equal(isUsingBinding(site('function f() { let p = new GeometryProcessor(); }').decl), false);
});

test('disposedInFinally: only a dispose of the same name inside a finally', () => {
  const ok = site('function f() { const p = new GeometryProcessor(); try { p.run(); } finally { p.dispose(); } }');
  assert.equal(disposedInFinally(ok.scope, ok.name), true);
  const optional = site('function f() { const p = new GeometryProcessor(); try {} finally { p?.dispose(); } }');
  assert.equal(disposedInFinally(optional.scope, optional.name), true);
  const asserted = site('function f() { const p = new GeometryProcessor(); try {} finally { p!.dispose(); } }');
  assert.equal(disposedInFinally(asserted.scope, asserted.name), true);
  const otherAsserted = site('function f() { const p = new GeometryProcessor(); try {} finally { q!.dispose(); } }');
  assert.equal(disposedInFinally(otherAsserted.scope, otherAsserted.name), false);
  const successOnly = site('function f() { const p = new GeometryProcessor(); p.run(); p.dispose(); }');
  assert.equal(disposedInFinally(successOnly.scope, successOnly.name), false);
  const other = site('function f() { const p = new GeometryProcessor(); try {} finally { q.dispose(); } }');
  assert.equal(disposedInFinally(other.scope, other.name), false);
  const inTry = site('function f() { const p = new GeometryProcessor(); try { p.dispose(); } finally { log(); } }');
  assert.equal(disposedInFinally(inTry.scope, inTry.name), false);
});

test('handedToDisposer: dispose inside a callback argument, not a bare success-path call', () => {
  const ok = site('function f() { const p = new GeometryProcessor(); h = createDisposer(() => p.dispose()); }');
  assert.equal(handedToDisposer(ok.scope, ok.name), true);
  const fn = site('function f() { const p = new GeometryProcessor(); h = createDisposer(function () { p.dispose(); }); }');
  assert.equal(handedToDisposer(fn.scope, fn.name), true);
  const bare = site('function f() { const p = new GeometryProcessor(); p.dispose(); }');
  assert.equal(handedToDisposer(bare.scope, bare.name), false);
  const unpassed = site('function f() { const p = new GeometryProcessor(); const cleanup = () => p.dispose(); }');
  assert.equal(handedToDisposer(unpassed.scope, unpassed.name), false);
  const direct = site('function f() { const p = new GeometryProcessor(); log(p.dispose()); }');
  assert.equal(handedToDisposer(direct.scope, direct.name), false);
});

test('escapesScope: return and outer or field assignment move ownership', () => {
  const returned = site('function f() { const gp = new GeometryProcessor(); return { gp }; }');
  assert.equal(escapesScope(returned.scope, returned.name), true);
  const field = site('class C { m() { const gp = new GeometryProcessor(); this.gp = gp; } }');
  assert.equal(escapesScope(field.scope, field.name), true);
  const cached = site('let shared; function f() { const gp = new GeometryProcessor(); shared = gp; }');
  assert.equal(escapesScope(cached.scope, cached.name), true);
  const unrelated = site('function f() { const gp = new GeometryProcessor(); return 1; }');
  assert.equal(escapesScope(unrelated.scope, unrelated.name), false);
  const self = site('function f() { let gp = new GeometryProcessor(); gp = gp; }');
  assert.equal(escapesScope(self.scope, self.name), false);
});

test('escapesScope: a local alias or parameter is not an escape; a callback parameter of the same name does not hide an outer one', () => {
  const alias = site('function f() { let alias; const gp = new GeometryProcessor(); alias = gp; }');
  assert.equal(escapesScope(alias.scope, alias.name), false);
  const param = site('function f(alias) { const gp = new GeometryProcessor(); alias = gp; }');
  assert.equal(escapesScope(param.scope, param.name), false);
  const shadow = site('let shared; function f() { const gp = new GeometryProcessor(); [1].forEach((shared) => shared); shared = gp; }');
  assert.equal(escapesScope(shadow.scope, shadow.name), true);
});

test('isFactoryBody: arrow body or return inside a function, not a top-level return', () => {
  assert.equal(isFactoryBody(site('const make = () => new GeometryProcessor();').node), true);
  assert.equal(isFactoryBody(site('function make() { return new GeometryProcessor(); }').node), true);
  assert.equal(isFactoryBody(site('function f() { const p = new GeometryProcessor(); }').node), false);
  assert.equal(isFactoryBody(site('return new GeometryProcessor();').node), false);
});

test('enclosingFunction: the nearest method, constructor or arrow, else the source file', () => {
  const kind = (code) => ts.SyntaxKind[enclosingFunction(site(code).node).kind];
  assert.equal(kind('class C { m() { const p = new GeometryProcessor(); } }'), 'MethodDeclaration');
  assert.equal(kind('class C { constructor() { const p = new GeometryProcessor(); } }'), 'Constructor');
  assert.equal(kind('function f() { const g = () => { const p = new GeometryProcessor(); }; }'), 'ArrowFunction');
  assert.equal(kind('const p = new GeometryProcessor();'), 'SourceFile');
});
