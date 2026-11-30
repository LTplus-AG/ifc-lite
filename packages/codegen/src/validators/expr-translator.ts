/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * EXPRESS expression -> TypeScript, against the `@ifc-lite/validate` runtime
 * (imported as `r`). Every operator goes through a runtime helper so
 * indeterminate values and three-valued logic follow ISO 10303-11.
 */

import type { BinaryOp, EntityDecl, Expr, TypeSpec } from '../express/ast.js';
import { functionIdentifier, Scope, TranslateContext, UnsupportedConstruct } from './translate-context.js';

import { enumQualifier, resolveCall, resolveIdentifier } from './symbols.js';

const BINARY: Partial<Record<BinaryOp, string>> = {
  '=': 'eq', '<>': 'ne', ':=:': 'same', ':<>:': 'notSame', '<': 'lt', '>': 'gt', '<=': 'le', '>=': 'ge', IN: 'isIn',
  '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', DIV: 'intDiv', MOD: 'mod', '**': 'pow', XOR: 'xor',
};

export class ExpressionTranslator {
  constructor(readonly ctx: TranslateContext) {}

  private get index() {
    return this.ctx.index;
  }

  /** `'IFC4.IFCWALL'` and `'IFC4.IFCWALL.ATTR'` literals, normalised to the qualifier TYPEOF returns. */
  private typeLiteral(value: string): string | undefined {
    const m = /^([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)(\.[A-Za-z0-9_]+)?$/.exec(value);
    if (!m || (!this.index.entity(m[2]) && !this.index.type(m[2]))) return undefined;
    return value.toUpperCase();
  }

  translate(e: Expr, scope: Scope): string {
    switch (e.k) {
      case 'num': return !e.int && Number.isInteger(e.value) ? `new r.StepReal(${e.value})` : String(e.value);
      case 'str': return JSON.stringify(e.value);
      case 'logical': return e.value === 'TRUE' ? 'true' : e.value === 'FALSE' ? 'false' : 'r.UNKNOWN';
      case 'indeterminate': return 'undefined';
      case 'self':
        if (scope.kind === 'function' || scope.kind === 'rule') throw new UnsupportedConstruct('SELF outside an entity or type');
        return 'self';
      case 'const': return e.name === 'PI' ? 'Math.PI' : 'Math.E';
      case 'id': return this.identifier(e.name, scope);
      case 'attr': return this.attribute(e, scope);
      case 'group':
        if (!this.index.entity(e.entity)) throw new UnsupportedConstruct(`group qualifier names unknown entity ${e.entity}`);
        return this.translate(e.base, scope);
      case 'index':
        return e.upper
          ? `r.slice(${this.translate(e.base, scope)}, ${this.translate(e.index, scope)}, ${this.translate(e.upper, scope)})`
          : `r.index(${this.translate(e.base, scope)}, ${this.translate(e.index, scope)})`;
      case 'call': return this.call(e.name, e.args, scope);
      case 'unary': {
        const operand = this.translate(e.operand, scope);
        return e.op === 'NOT' ? `r.not(${operand})` : e.op === '-' ? `r.neg(${operand})` : `r.pos(${operand})`;
      }
      case 'binary': return this.binary(e.op, e.left, e.right, scope);
      case 'aggregate': {
        const items = e.items.map((i) => (i.repeat
          ? `[${this.translate(i.value, scope)}, ${this.translate(i.repeat, scope)}]`
          : `[${this.translate(i.value, scope)}]`));
        return `r.aggregate([${items.join(', ')}])`;
      }
      case 'query': {
        const inner = scope.child();
        const js = this.ctx.fresh('q');
        inner.define(e.variable, js, this.queryElement(e.source, scope));
        return `r.query(${this.translate(e.source, scope)}, (${js}: r.Value) => ${this.translate(e.predicate, inner)})`;
      }
      case 'interval':
        return `r.interval(${this.translate(e.low, scope)}, '${e.op1}', ${this.translate(e.item, scope)}, '${e.op2}', ${this.translate(e.high, scope)})`;
    }
  }

  private attributeType(owner: EntityDecl | undefined, name: string): TypeSpec | undefined {
    if (!owner) return undefined;
    const attr = this.index.attribute(owner, name)?.attribute;
    if (!attr) return undefined;
    if ('type' in attr) return attr.type;
    const of: TypeSpec = { k: 'named', name: attr.entity };
    return attr.aggregate ? { k: 'aggregate', kind: attr.aggregate, of, optional: false, unique: false } : of;
  }

  expressionType(e: Expr, scope: Scope): TypeSpec | undefined {
    switch (e.k) {
      case 'self': return scope.entity && { k: 'named', name: scope.entity.name };
      case 'group': return { k: 'named', name: e.entity };
      case 'call': {
        const target = resolveCall(this.index, e.name);
        if (target?.kind === 'function') return target.fn.returns;
        return target?.kind === 'type' || target?.kind === 'entity' ? { k: 'named', name: e.name } : undefined;
      }
      case 'id': {
        const symbol = resolveIdentifier(this.index, e.name, scope);
        return symbol?.kind === 'variable' ? symbol.variable.type : this.attributeType(scope.entity, e.name);
      }
      case 'attr': return this.attributeType(this.receiver(e.base, scope), e.name);
      case 'index': return e.upper ? this.expressionType(e.base, scope) : this.queryElement(e.base, scope);
      case 'query': return this.expressionType(e.source, scope);
      default: return undefined;
    }
  }

  private receiver(e: Expr, scope: Scope): EntityDecl | undefined {
    let type = this.expressionType(e, scope);
    const seen = new Set<string>();
    while (type?.k === 'named' && !seen.has(type.name.toUpperCase())) {
      const entity = this.index.entity(type.name);
      if (entity) return entity;
      seen.add(type.name.toUpperCase());
      type = this.index.type(type.name)?.spec;
    }
    return undefined;
  }

  private queryElement(source: Expr, scope: Scope): TypeSpec | undefined {
    let type = this.expressionType(source, scope);
    const seen = new Set<string>();
    while (type?.k === 'named') {
      const alias = type.name.toUpperCase();
      if (seen.has(alias)) return undefined;
      seen.add(alias);
      type = this.index.type(alias)?.spec;
    }
    return type?.k === 'aggregate' ? type.of : undefined;
  }

  private identifier(name: string, scope: Scope): string {
    const symbol = resolveIdentifier(this.index, name, scope);
    const upper = name.toUpperCase();
    switch (symbol?.kind) {
      case 'variable': return symbol.variable.js;
      case 'attribute': {
        if ('expr' in symbol.role.attribute) this.ctx.checkDerived(upper, scope.entity);
        return `r.attr(self, ${JSON.stringify(upper)}${this.groupArgument(name, { k: 'self' }, scope)})`;
      }
      case 'constant': return String(symbol.constant);
      case 'enum': return this.ctx.enumLiteral(upper);
    }
    throw new UnsupportedConstruct(`unresolved identifier ${name}`);
  }

  private attribute(e: Extract<Expr, { k: 'attr' }>, scope: Scope): string {
    const items = e.base.k === 'id' ? enumQualifier(this.index, e.base.name, scope) : undefined;
    if (items && e.base.k === 'id') {
      if (!items.some(item => item.toUpperCase() === e.name.toUpperCase())) throw new UnsupportedConstruct(`${e.base.name} has no item ${e.name}`);
      return this.ctx.enumLiteral(e.name);
    }
    const upper = e.name.toUpperCase();
    if (!this.index.attributeNames.has(upper)) throw new UnsupportedConstruct(`no entity declares attribute ${e.name}`);
    const owner = this.receiver(e.base, scope);
    const concrete = e.base.k === 'group' ? this.receiver(e.base.base, scope) : undefined;
    if (e.base.k === 'group' && concrete) this.ctx.checkDerived(upper, concrete, e.base.entity);
    else this.ctx.checkDerived(upper, owner);
    const group = this.groupArgument(e.name, e.base, scope);
    return `r.attr(${this.translate(e.base, scope)}, ${JSON.stringify(upper)}${group})`;
  }

  groupArgument(name: string, receiver: Expr, scope: Scope): string {
    const owner = this.receiver(receiver, scope);
    const group = receiver.k === 'group' ? receiver.entity : owner && this.index.accessGroup(owner, name);
    return group ? `, ${JSON.stringify(group.toUpperCase())}` : '';
  }

  private call(name: string, args: Expr[], scope: Scope): string {
    const upper = name.toUpperCase();
    const js = args.map((arg, i) => {
      if (upper === 'USEDIN' && i === 1 && arg.k === 'str') {
        return JSON.stringify(this.typeLiteral(arg.value) ?? arg.value);
      }
      return this.translate(arg, scope);
    });
    const target = resolveCall(this.index, name);
    if (target?.kind === 'builtin') {
      const { builtin } = target;
      if (js.length !== builtin.arity) throw new UnsupportedConstruct(`${upper} called with ${js.length} arguments`);
      return `r.${builtin.fn}(${builtin.model ? ['m', ...js].join(', ') : js.join(', ')})`;
    }
    if (target?.kind === 'unsupported') throw new UnsupportedConstruct(`built-in ${upper} is not implemented`);
    if (target?.kind === 'function') {
      const { fn } = target;
      const reason = this.ctx.unsupportedFunctions.get(fn.name.toUpperCase());
      if (reason !== undefined) throw new UnsupportedConstruct(`calls ${fn.name}, which did not compile: ${reason}`);
      this.ctx.calls.add(fn.name.toUpperCase());
      return `${functionIdentifier(fn.name)}(${['m', ...js].join(', ')})`;
    }
    if (target?.kind === 'entity') return `r.construct(m, ${JSON.stringify(target.entity.name)}, [${js.join(', ')}])`;
    if (target?.kind === 'type') {
      const { type } = target;
      if (js.length !== 1) throw new UnsupportedConstruct(`type constructor ${name} with ${js.length} arguments`);
      return `r.typed(m, ${JSON.stringify(type.name)}, ${js[0]})`;
    }
    throw new UnsupportedConstruct(`call to unknown function ${name}`);
  }

  private complexParts(e: Expr, out: Expr[]): Expr[] {
    if (e.k === 'binary' && e.op === '||') {
      this.complexParts(e.left, out);
      this.complexParts(e.right, out);
    } else {
      out.push(e);
    }
    return out;
  }

  private productOperand(operand: Expr, other: Expr, scope: Scope): string {
    if (other.k === 'call' && other.name.toUpperCase() === 'TYPEOF' && operand.k === 'aggregate') {
      const items = operand.items.map(item => {
        if (item.value.k !== 'str') return item;
        const name = this.typeLiteral(item.value.value);
        return name ? { ...item, value: { ...item.value, value: name } } : item;
      });
      return this.translate({ ...operand, items }, scope);
    }
    return this.translate(operand, scope);
  }

  private binary(op: BinaryOp, left: Expr, right: Expr, scope: Scope): string {
    if (op === 'IN' && left.k === 'str' && right.k === 'call' && right.name.toUpperCase() === 'TYPEOF' && right.args.length === 1) {
      const literal = this.typeLiteral(left.value);
      // A three-part 'SCHEMA.ENTITY.ATTR' literal names an attribute role, never a type.
      if (literal && literal.startsWith(this.index.typePrefix + '.') && literal.split('.').length === 2) {
        const name = literal.slice(literal.lastIndexOf('.') + 1);
        return `r.typeIs(m, ${this.translate(right.args[0], scope)}, ${JSON.stringify(name)})`;
      }
    }
    if (op === '*') return `r.mul(${this.productOperand(left, right, scope)}, ${this.productOperand(right, left, scope)})`;
    if (op === '||') {
      const parts = this.complexParts({ k: 'binary', op, left, right }, []).map((p) => this.translate(p, scope));
      return `r.complex(m, [${parts.join(', ')}])`;
    }
    if (op === 'AND' || op === 'OR') {
      return `r.${op === 'AND' ? 'and' : 'or'}(${this.translate(left, scope)}, () => ${this.translate(right, scope)})`;
    }
    const fn = BINARY[op];
    if (!fn) throw new UnsupportedConstruct(`operator ${op} is not implemented`);
    return `r.${fn}(${this.translate(left, scope)}, ${this.translate(right, scope)})`;
  }
}
