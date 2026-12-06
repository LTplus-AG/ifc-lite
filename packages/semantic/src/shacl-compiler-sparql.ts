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

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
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
    } else if (ch === '"' || ch === "'") {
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
    } else if (ch === '#') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) { out += source.slice(i); break; }
      out += source.slice(i, nl + 1);
      i = nl + 1;
    } else if (ch === '$' && !isIdentChar(source[i - 1]) && source.startsWith('$this', i) && !isIdentChar(source[i + 5])) {
      out += '?this';
      i += 5;
    } else if (pathIri && (ch === '$' || ch === '?') && !isIdentChar(source[i - 1]) && source.startsWith('PATH', i + 1) && !isIdentChar(source[i + 5])) {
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
    } else if (ch === '"' || ch === "'") {
      const triple = source.slice(i, i + 3) === ch.repeat(3);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < source.length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source.startsWith(quote, j)) { j += quote.length; break; }
        j += 1;
      }
      i = j;
    } else if (ch === '#') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) return -1;
      i = nl + 1;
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

function validateSelectAst(ast: Record<string, unknown>, pathIri?: string): boolean {
  if (ast.type !== 'query' || ast.subType !== 'select') {
    throw new Error('SHACL sh:select must be a read-only SELECT query');
  }
  const projected = Array.isArray(ast.variables) ? ast.variables : [];
  const projectsThis = projected.some((item) => {
    if (!isObject(item)) return false;
    if (item.type === 'wildcard') return true;
    const term = item.type === 'term' ? item : isObject(item.variable) ? item.variable : undefined;
    return term !== undefined && term.value === 'this';
  });
  if (!projectsThis) {
    throw new Error('SHACL sh:select must project $this (or *) to report focus nodes');
  }

  const modifiers = isObject(ast.solutionModifiers) ? ast.solutionModifiers : {};
  const limitOffset = isObject(modifiers.limitOffset) ? modifiers.limitOffset : {};
  if (typeof limitOffset.limit === 'number' || typeof limitOffset.offset === 'number') {
    throw new Error('SHACL sh:select LIMIT/OFFSET modifiers are unsupported in batched compilation');
  }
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
