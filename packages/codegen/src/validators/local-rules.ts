/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which WHERE rules can be decided from an entity's own explicit attribute
 * values, without a model to dereference into. Those also run as zod
 * refinements, so an authoring tool rejects the value before it is written.
 */

import type { EntityDecl, Expr, FunctionDecl, Stmt, TypeSpec } from '../express/ast.js';
import type { SchemaIndex } from './schema-index.js';
import { enumQualifier, resolveCall, resolveIdentifier } from './symbols.js';
import { Scope } from './translate-context.js';

/** Bind names in the declaring rule, then check the effective role on the concrete entity. */
export function isLocalRule(expr: Expr, declaring: EntityDecl, concrete: EntityDecl, index: SchemaIndex): boolean {
  const active = new Set<object>();

  function dependency(key: object, check: () => boolean): boolean {
    if (active.has(key)) return false;
    active.add(key);
    const local = check();
    active.delete(key);
    return local;
  }

  function ownAttribute(name: string, group: string): boolean {
    const role = index.attribute(concrete, name, group);
    if (!role) return false;
    const attr = role.attribute;
    if ('optional' in attr) return true;
    return 'expr' in attr && dependency(attr, () => visit(attr.expr, new Scope('entity', role.owner)));
  }

  // Aggregate constructors validate each member, including the target of an entity reference.
  function localConstructor(type: TypeSpec, member = false): boolean {
    if (type.k === 'aggregate') return localConstructor(type.of, true);
    if (type.k === 'select') return !member || type.items.every(name => localConstructor({ k: 'named', name }, true));
    if (type.k !== 'named') return true;
    if (index.entity(type.name)) return !member;
    const decl = index.type(type.name);
    return !!decl && dependency(decl, () => localConstructor(decl.spec, member));
  }

  function functionIsLocal(fn: FunctionDecl): boolean {
    return dependency(fn, () => {
      const scope = new Scope('function');
      for (const p of [...fn.params, ...fn.locals]) scope.define(p.name, p.name, p.type);
      function localType(type: TypeSpec): boolean {
        const local = (e?: Expr) => !e || visit(e, scope);
        if (type.k === 'aggregate') return local(type.low) && local(type.high) && localType(type.of);
        return type.k !== 'simple' || local(type.width);
      }
      return [...fn.params, ...fn.locals].every(v => localType(v.type)) && localType(fn.returns)
        && fn.locals.every(v => !v.init || visit(v.init, scope)) && fn.body.every(s => statement(s, scope));
    });
  }

  function statement(s: Stmt, scope: Scope): boolean {
    const local = (expr: Expr | undefined) => !expr || visit(expr, scope);
    const body = (items: Stmt[] | undefined) => !items || items.every(item => statement(item, scope));
    switch (s.k) {
      case 'return': return local(s.value);
      case 'assign': return local(s.target) && local(s.value);
      case 'block': return body(s.body);
      case 'if': return local(s.cond) && body(s.thenBody) && body(s.elseBody);
      case 'case': return local(s.selector) && s.branches.every(b => b.labels.every(local) && statement(b.body, scope))
        && (!s.otherwise || statement(s.otherwise, scope));
      case 'repeat': {
        const inner = scope.child();
        if (s.variable) inner.define(s.variable, s.variable);
        return [s.from, s.to, s.by].every(local) && [s.whileCond, s.untilCond].every(e => !e || visit(e, inner))
          && s.body.every(item => statement(item, inner));
      }
      case 'escape': case 'skip': case 'null': return true;
      case 'alias': case 'procedure': return false;
    }
  }

  function visit(e: Expr, scope: Scope): boolean {
    const local = (expr: Expr) => visit(expr, scope);
    switch (e.k) {
      case 'num': case 'str': case 'logical': case 'indeterminate': case 'const': return true;
      case 'self': case 'group': return false;
      case 'id': {
        const symbol = resolveIdentifier(index, e.name, scope);
        return symbol?.kind === 'attribute' ? ownAttribute(e.name, scope.entity!.name) : !!symbol;
      }
      case 'attr': {
        const items = e.base.k === 'id' && enumQualifier(index, e.base.name, scope);
        if (items) return items.some(item => item.toUpperCase() === e.name.toUpperCase());
        if (e.base.k === 'self' && scope.entity) return ownAttribute(e.name, scope.entity.name);
        return e.base.k === 'group' && e.base.base.k === 'self' && ownAttribute(e.name, e.base.entity);
      }
      case 'index': return local(e.base) && local(e.index) && (!e.upper || local(e.upper));
      case 'call': {
        const target = resolveCall(index, e.name);
        if (!e.args.every(local)) return false;
        if (target?.kind === 'function') return functionIsLocal(target.fn);
        if (target?.kind === 'type') return localConstructor(target.type.spec);
        return target?.kind === 'builtin' && !target.builtin.model;
      }
      case 'unary': return local(e.operand);
      case 'binary': return e.op !== '||' && local(e.left) && local(e.right);
      case 'aggregate': return e.items.every(i => local(i.value) && (!i.repeat || local(i.repeat)));
      case 'query': {
        const inner = scope.child();
        inner.define(e.variable, e.variable);
        return local(e.source) && visit(e.predicate, inner);
      }
      case 'interval': return local(e.low) && local(e.item) && local(e.high);
    }
  }
  return visit(expr, new Scope('entity', declaring));
}
