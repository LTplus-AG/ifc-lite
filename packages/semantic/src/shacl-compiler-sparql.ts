/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AST-validated SPARQL SELECT rewriter for SHACL `sh:sparql` constraints.
 *
 * Enforces read-only safety, required `$this` projection, per-focus solution
 * modifier invariants, `$PATH` predicate substitution/rejection, and comment-safe
 * target-pattern injection into the executable WHERE group.
 */

import { Parser as SparqlParser } from '@traqula/parser-sparql-1-1';
import { assertReadOnlyQuery } from './query.js';
import { isObject } from './types.js';

/** True iff the Unicode code point at `source[idx]` can continue a SPARQL 1.1 `VARNAME` ([166]). */
function isSparqlVarNameCharAt(source: string, idx: number): boolean {
  const cp = source.codePointAt(idx);
  if (cp === undefined) return false;
  return (
    (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0x30 && cp <= 0x39) ||
    cp === 0x5f || cp === 0x00b7 ||
    (cp >= 0x00c0 && cp <= 0x00d6) || (cp >= 0x00d8 && cp <= 0x00f6) ||
    (cp >= 0x00f8 && cp <= 0x02ff) || (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x0370 && cp <= 0x037d) || (cp >= 0x037f && cp <= 0x1fff) ||
    (cp >= 0x200c && cp <= 0x200d) || (cp >= 0x203f && cp <= 0x2040) ||
    (cp >= 0x2070 && cp <= 0x218f) || (cp >= 0x2c00 && cp <= 0x2fef) ||
    (cp >= 0x3001 && cp <= 0xd7ff) || (cp >= 0xf900 && cp <= 0xfdcf) ||
    (cp >= 0xfdf0 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0xeffff)
  );
}

/** Return the index immediately after the line terminator (`\n` or `\r`) ending a `#` comment, or `source.length`. */
function findCommentEnd(source: string, start: number): number {
  for (let j = start + 1; j < source.length; j += 1) {
    const c = source[j];
    if (c === '\n' || c === '\r') return j + 1;
  }
  return source.length;
}

/**
 * If `source[start]` opens a valid SPARQL `IRIREF` token (`<...>`), return the
 * index of its closing `>`. Otherwise return `-1` (e.g., comparison `<` / `<=`).
 */
function matchIriRefEnd(source: string, start: number): number {
  if (source[start + 1] === '=') return -1;
  let j = start + 1;
  while (j < source.length) {
    const code = source.charCodeAt(j);
    const c = source[j];
    if (c === '>') {
      if (source[j + 1] === '=') return -1;
      const inner = source.slice(start + 1, j);
      if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(inner)) return j;
      if (!/^[?$]|&&|\|\||[(),;]|!=|<=|>=/.test(inner)) return j;
      return -1;
    }
    if (code <= 0x20 || c === '<' || c === '"' || c === '{' || c === '}' || c === '|' || c === '^' || c === '`' || c === '\\') {
      return -1;
    }
    j += 1;
  }
  return -1;
}

/** Rewrite `$this` -> `?this` and optionally `$PATH`/`?PATH` -> `<pathIri>` outside strings, IRIs, and comments. */
function rewriteSparqlVars(source: string, pathIri?: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '<') {
      const end = matchIriRefEnd(source, i);
      if (end !== -1) {
        out += source.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      out += ch;
      i += 1;
    } else if (ch === '"' || (ch === "'" && source[i - 1] !== '\\')) {
      const triple = source.slice(i, i + 3) === ch.repeat(3);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < source.length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source.startsWith(quote, j)) { j += quote.length; break; }
        j += 1;
      }
      out += source.slice(i, j);
      i = j;
    } else if (ch === '#' && source[i - 1] !== '\\') {
      const end = findCommentEnd(source, i);
      out += source.slice(i, end);
      i = end;
    } else if (ch === '$' && source[i - 1] !== '\\' && source.startsWith('$this', i) && !isSparqlVarNameCharAt(source, i + 5)) {
      out += '?this';
      i += 5;
    } else if (pathIri && (ch === '$' || ch === '?') && source[i - 1] !== '\\' && source.startsWith('PATH', i + 1) && !isSparqlVarNameCharAt(source, i + 5)) {
      out += `<${pathIri}>`;
      i += 5;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/** Locate the opening `{` of the top-level executable WHERE group, ignoring comments, strings, and IRIs. */
function findExecutableWhereBrace(source: string): number {
  let i = 0;
  let parenDepth = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '<') {
      const end = matchIriRefEnd(source, i);
      if (end !== -1) {
        i = end + 1;
        continue;
      }
      i += 1;
    } else if (ch === '"' || (ch === "'" && source[i - 1] !== '\\')) {
      const triple = source.slice(i, i + 3) === ch.repeat(3);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < source.length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source.startsWith(quote, j)) { j += quote.length; break; }
        j += 1;
      }
      i = j;
    } else if (ch === '#' && source[i - 1] !== '\\') {
      const end = findCommentEnd(source, i);
      if (end >= source.length) return -1;
      i = end;
    } else if (ch === '(') {
      parenDepth += 1;
      i += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      i += 1;
    } else if (ch === '{' && parenDepth === 0) {
      return i;
    } else {
      i += 1;
    }
  }
  return -1;
}

function inspectPathVarUsage(ast: unknown): { usesPath: boolean; invalidPosition: boolean } {
  let usesPath = false;
  let invalidPosition = false;
  const walk = (node: unknown, isTriplePredicate: boolean) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, false);
      return;
    }
    if (!isObject(node)) return;
    if (node.type === 'term' && node.subType === 'variable' && node.value === 'PATH') {
      usesPath = true;
      if (!isTriplePredicate) invalidPosition = true;
      return;
    }
    if (node.type === 'triple') {
      walk(node.subject, false);
      walk(node.predicate, true);
      walk(node.object, false);
      return;
    }
    for (const value of Object.values(node)) walk(value, false);
  };
  walk(ast, false);
  return { usesPath, invalidPosition };
}

function hasAnyLimitOrOffset(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasAnyLimitOrOffset);
  if (!isObject(node)) return false;
  if (isObject(node.limitOffset)) {
    const lo = node.limitOffset;
    if (typeof lo.limit === 'number' || typeof lo.offset === 'number') return true;
  }
  return Object.values(node).some(hasAnyLimitOrOffset);
}

function isThisVar(node: unknown): boolean {
  return isObject(node) && node.type === 'term' && node.subType === 'variable' && node.value === 'this';
}

function mentionsThis(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(mentionsThis);
  if (!isObject(node)) return false;
  if (isThisVar(node)) return true;
  return Object.values(node).some(mentionsThis);
}

/** True iff a direct BGP pattern contains a triple pattern (not a property path) that binds `?this`. */
function isDirectBgpBindingThis(pattern: unknown): boolean {
  if (!isObject(pattern) || pattern.type !== 'pattern' || pattern.subType !== 'bgp') return false;
  const triples = Array.isArray(pattern.triples) ? pattern.triples : [];
  return triples.some((triple) => (
    isObject(triple)
    && triple.type === 'triple'
    && isObject(triple.predicate)
    && triple.predicate.type === 'term'
    && (isThisVar(triple.subject) || isThisVar(triple.predicate) || isThisVar(triple.object))
  ));
}

function checkExistsPatterns(expr: unknown): void {
  if (Array.isArray(expr)) {
    for (const item of expr) checkExistsPatterns(item);
    return;
  }
  if (!isObject(expr)) return;
  if (expr.type === 'expression' && expr.subType === 'patternOperation') {
    checkNestedThisScopes(expr.args, true);
    return;
  }
  for (const value of Object.values(expr)) checkExistsPatterns(value);
}

/**
 * Reject nested SPARQL scopes (`{ ... }`, `UNION`, `OPTIONAL`, `MINUS`, `GRAPH`,
 * `SERVICE`, subqueries) that reference `$this` without binding `?this` through a
 * direct triple pattern in that scope. Under SPARQL 1.1 bottom-up evaluation, an
 * outer `{ SELECT DISTINCT ?this WHERE { target } }` join cannot pre-bind `?this`
 * inside nested filters/NOT EXISTS/BIND/subqueries.
 */
function checkNestedThisScopes(node: unknown, isTopLevel: boolean): void {
  if (!isObject(node)) return;
  if (node.type === 'query') {
    if (mentionsThis(node)) {
      throw new Error('SHACL sh:select subqueries referencing $this are unsupported in batched compilation');
    }
    return;
  }
  if (node.type !== 'pattern') return;
  const patterns = Array.isArray(node.patterns) ? node.patterns : [];
  if (node.subType === 'union') {
    for (const branch of patterns) checkNestedThisScopes(branch, false);
    return;
  }
  const scopeBindsThis = isTopLevel || (node.subType === 'graph' && isThisVar(node.name));
  const hasDirectBgpThis = scopeBindsThis || patterns.some(isDirectBgpBindingThis);
  let bgpBoundBefore = scopeBindsThis;
  for (const child of patterns) {
    if (!isObject(child)) continue;
    if (child.type === 'query') {
      if (mentionsThis(child)) {
        throw new Error('SHACL sh:select subqueries referencing $this are unsupported in batched compilation');
      }
      continue;
    }
    if (child.type !== 'pattern') continue;
    switch (child.subType) {
      case 'bgp':
        if (isDirectBgpBindingThis(child)) bgpBoundBefore = true;
        break;
      case 'filter':
        if (!hasDirectBgpThis && mentionsThis(child)) {
          throw new Error('SHACL sh:select nested scope references $this without binding it in a direct triple pattern');
        }
        checkExistsPatterns(child.expression);
        break;
      case 'bind':
        if (!bgpBoundBefore && mentionsThis(child)) {
          throw new Error('SHACL sh:select nested scope references $this without binding it in a direct triple pattern');
        }
        break;
      case 'group':
      case 'optional':
      case 'minus':
      case 'graph':
      case 'service':
      case 'union':
        checkNestedThisScopes(child, false);
        break;
      default:
        break;
    }
  }
}

function validateSelectAst(ast: Record<string, unknown>, pathIri?: string): boolean {
  if (ast.type !== 'query' || ast.subType !== 'select') {
    throw new Error('SHACL sh:select must be a read-only SELECT query');
  }
  const projected = Array.isArray(ast.variables) ? ast.variables : [];
  const projectsThis = projected.some((item) => {
    if (!isObject(item)) return false;
    if (item.type === 'wildcard') return true;
    return item.type === 'term' && item.value === 'this';
  });
  if (!projectsThis) {
    throw new Error('SHACL sh:select must project $this (or *) to report focus nodes');
  }

  if (hasAnyLimitOrOffset(ast)) {
    throw new Error('SHACL sh:select LIMIT/OFFSET modifiers are unsupported in batched compilation');
  }
  const modifiers = isObject(ast.solutionModifiers) ? ast.solutionModifiers : {};
  if (isObject(modifiers.group)) {
    const groupItems = Array.isArray(modifiers.group.groupings) ? modifiers.group.groupings : [];
    const groupsByThis = groupItems.some((item) => {
      if (!isObject(item)) return false;
      if (item.type === 'term' && item.value === 'this') return true;
      if (isObject(item.variable) && item.variable.value === 'this') return true;
      return false;
    });
    if (!groupsByThis) {
      throw new Error('SHACL sh:select GROUP BY must include $this to preserve per-focus semantics');
    }
  } else if (isObject(modifiers.having)) {
    throw new Error('SHACL sh:select HAVING requires GROUP BY $this');
  }

  checkNestedThisScopes(ast.where, true);

  const pathUsage = inspectPathVarUsage(ast);
  if (pathUsage.usesPath) {
    if (!pathIri || pathUsage.invalidPosition) {
      throw new Error('SHACL $PATH in sh:select requires a targeted property shape and predicate position');
    }
    return true;
  }
  return false;
}

/** Rewrite `$this` (and `$PATH` for property shapes), validate SELECT AST, and inject target pattern. */
export function rewriteShaclSelect(
  selectText: string,
  extraPrefixes: string,
  targetPattern: string,
  pathIri?: string,
): string {
  const withThis = rewriteSparqlVars(selectText);
  const fullForCheck = extraPrefixes ? `${extraPrefixes}\n${withThis}` : withThis;
  const kind = assertReadOnlyQuery(fullForCheck);
  if (kind !== 'select') throw new Error('SHACL sh:select must be a read-only SELECT query');

  const ast = new SparqlParser().parse(fullForCheck);
  if (!isObject(ast)) throw new Error('SHACL sh:select failed to parse');
  const needsPathSub = validateSelectAst(ast, pathIri);

  const finalQuery = needsPathSub
    ? (extraPrefixes ? `${extraPrefixes}\n${rewriteSparqlVars(selectText, pathIri)}` : rewriteSparqlVars(selectText, pathIri))
    : fullForCheck;
  const bracePos = findExecutableWhereBrace(finalQuery);
  if (bracePos === -1) throw new Error('SHACL sh:select requires an executable WHERE { ... } clause');

  const insertPos = bracePos + 1;
  return `${finalQuery.slice(0, insertPos)} { SELECT DISTINCT ?this WHERE { ${targetPattern} } } ${finalQuery.slice(insertPos)}`;
}
