/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: `parser.worker.ts` must never pull the inline scan worker
 * (`scan-worker-inline.ts`, `scan-worker-source.ts`, `scan-worker-lexing.ts`)
 * into its module graph, while the published `@ifc-lite/parser` package must
 * still ship both worker files (`parser.worker.js` and `scan-worker-inline.js`
 * + `scan-worker-source.js`).
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = resolve(PKG_DIR, 'src');
const DIST_DIR = resolve(PKG_DIR, 'dist');
const ENTRY = resolve(SRC_DIR, 'parser.worker.ts');

const FORBIDDEN = new Set([
  'scan-worker-inline.ts',
  'scan-worker-source.ts',
  'scan-worker-lexing.ts',
]);

function runtimeSpecifiers(filePath: string): string[] {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const specs: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const isTypeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((el) => el.isTypeOnly)));
      if (!isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const isTypeOnly =
        node.isTypeOnly ||
        (node.exportClause !== undefined &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((el) => el.isTypeOnly));
      if (!isTypeOnly) {
        specs.push(node.moduleSpecifier.text);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return specs;
}

describe('parser.worker module graph excludes inline scan worker', () => {
  it('does not statically reach scan-worker-inline, scan-worker-source, or scan-worker-lexing', () => {
    const visited = new Map<string, string[]>();
    const queue: Array<{ file: string; chain: string[] }> = [{ file: ENTRY, chain: ['parser.worker.ts'] }];

    while (queue.length > 0) {
      const next = queue.shift()!;
      if (visited.has(next.file)) continue;
      visited.set(next.file, next.chain);
      if (!existsSync(next.file)) continue;

      for (const spec of runtimeSpecifiers(next.file)) {
        if (!spec.startsWith('.')) continue;
        const target = resolve(dirname(next.file), spec.replace(/\.js$/, '.ts'));
        if (!visited.has(target)) {
          queue.push({ file: target, chain: [...next.chain, relative(SRC_DIR, target)] });
        }
      }
    }

    // Non-vacuity: the walk really traversed the worker's columnar build graph.
    expect(visited.has(resolve(SRC_DIR, 'columnar-store-builder.ts'))).toBe(true);

    const hits: string[] = [];
    for (const [file, chain] of visited) {
      const rel = relative(SRC_DIR, file);
      if (FORBIDDEN.has(rel)) {
        hits.push(chain.join(' -> '));
      }
    }
    expect(hits, `parser.worker.ts reaches inline scan-worker modules:\n${hits.join('\n')}`).toEqual([]);
  });

  it('keeps both parser.worker and scan-worker files in the published package layout', () => {
    const pkgJson = JSON.parse(readFileSync(resolve(PKG_DIR, 'package.json'), 'utf8')) as { files?: string[] };
    expect((pkgJson.files ?? []).some((entry) => entry === 'dist')).toBe(true);
    expect(existsSync(resolve(SRC_DIR, 'parser.worker.ts'))).toBe(true);
    expect(existsSync(resolve(SRC_DIR, 'scan-worker-inline.ts'))).toBe(true);
    expect(existsSync(resolve(SRC_DIR, 'scan-worker-source.ts'))).toBe(true);

    if (existsSync(DIST_DIR)) {
      expect(existsSync(resolve(DIST_DIR, 'parser.worker.js'))).toBe(true);
      expect(existsSync(resolve(DIST_DIR, 'scan-worker-inline.js'))).toBe(true);
      expect(existsSync(resolve(DIST_DIR, 'scan-worker-source.js'))).toBe(true);
    }
  });
});
