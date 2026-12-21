/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

// Inspect emitted JS syntax so examples in strings and comments stay untouched.
function moduleUrl(node) {
  if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) ||
      node.expression.text !== 'URL' || node.arguments?.length !== 2) return;
  const [literal, base] = node.arguments;
  if (!ts.isStringLiteralLike(literal) || !/^\.\.?\//.test(literal.text)) return;
  if (!ts.isPropertyAccessExpression(base) || base.name.text !== 'url') return;
  const meta = base.expression;
  if (ts.isMetaProperty(meta) && meta.keywordToken === ts.SyntaxKind.ImportKeyword &&
      meta.name.text === 'meta') return literal;
}

function references(file, source) {
  const urls = [];
  if (!source.includes('URL')) return urls;
  const program = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  function visit(node) {
    const literal = moduleUrl(node);
    if (literal) {
      const [path] = literal.text.split(/[?#]/, 1);
      urls.push({ path, specifier: literal.text, start: literal.getStart(program) + 1, end: literal.end - 1 });
    }
    ts.forEachChild(node, visit);
  }
  visit(program);
  return urls;
}

function inside(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function problem(root, file, path) {
  const target = resolve(dirname(file), decodeURIComponent(path));
  if (!inside(root, target)) return 'outside dist';
  const info = statSync(target, { throwIfNoEntry: false });
  if (!info) return 'missing file';
  if (!info.isFile()) return 'not a regular file';
  if (!inside(root, realpathSync(target))) return 'link outside dist';
}

export function* emittedModules(directory) {
  const root = realpathSync(directory);
  const pending = [root];
  while (pending.length) {
    const folder = pending.pop();
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const file = join(folder, item.name);
      if (item.isDirectory()) pending.push(file);
      if (!item.isFile() || !/\.[cm]?js$/.test(item.name)) continue;
      const source = readFileSync(file, 'utf8');
      yield {
        file, source, urls: references(file, source),
        check: path => problem(root, file, path),
      };
    }
  }
}

export function outputDirectory() {
  return process.argv.slice(2).find(value => !value.startsWith('--')) ?? 'dist';
}
