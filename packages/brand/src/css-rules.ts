/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A minimal CSS rule reader for the package's own stylesheets (used by the tests).
 *
 * It understands exactly what these files contain: comments, style rules and
 * nested at-rule blocks (`@media`, `@font-face`). It is not a general CSS
 * parser and does not need to be: the tests that use it fail loudly if a
 * block it cannot read leaves braces unbalanced.
 */

export interface CssRule {
  /** Enclosing at-rule preludes, outermost first, e.g. ["@media (prefers-color-scheme: dark)"]. */
  readonly context: readonly string[];
  readonly selector: string;
  readonly declarations: ReadonlyArray<{ readonly property: string; readonly value: string }>;
}

export function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

export function readRules(css: string): CssRule[] {
  return parse(css).rules;
}

/** The URLs of the sheet's `@import url("…")` statements, in order. */
export function readImports(css: string): string[] {
  return parse(css).imports;
}

function parse(css: string): { rules: CssRule[]; imports: string[] } {
  const src = stripComments(css);
  const rules: CssRule[] = [];
  const imports: string[] = [];
  const context: string[] = [];
  let buffer = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      const prelude = buffer.trim();
      buffer = '';
      // A block holding declarations ends at the first `}` with no `{` before it.
      const close = src.indexOf('}', i + 1);
      const nextOpen = src.indexOf('{', i + 1);
      const isLeaf = close !== -1 && (nextOpen === -1 || close < nextOpen);
      if (isLeaf && !(prelude.startsWith('@media') || prelude.startsWith('@supports'))) {
        rules.push({ context: [...context], selector: prelude, declarations: readDeclarations(src.slice(i + 1, close)) });
        i = close;
      } else {
        context.push(prelude);
      }
    } else if (ch === '}') {
      if (context.length === 0) throw new Error(`unbalanced "}" at offset ${i}`);
      context.pop();
      buffer = '';
    } else if (ch === ';') {
      // A statement outside any declaration block: only `@import` is expected.
      const statement = buffer.trim();
      buffer = '';
      const url = /^@import\s+url\("([^"]+)"\)$/.exec(statement)?.[1];
      if (url === undefined || context.length !== 0) throw new Error(`unexpected statement "${statement}"`);
      imports.push(url);
    } else {
      buffer += ch;
    }
  }
  if (context.length !== 0) throw new Error(`unclosed block: ${context.join(' > ')}`);
  if (buffer.trim() !== '') throw new Error(`trailing text "${buffer.trim()}"`);
  return { rules, imports };
}

function readDeclarations(body: string): CssRule['declarations'] {
  return body
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const colon = d.indexOf(':');
      if (colon === -1) throw new Error(`unreadable declaration "${d}"`);
      const property = d.slice(0, colon).trim();
      const value = d.slice(colon + 1).trim();
      // A browser drops `color: ;` silently, so an empty side is an error here.
      if (!property || !value) throw new Error(`declaration "${d}" has an empty property or value`);
      return { property, value };
    });
}
