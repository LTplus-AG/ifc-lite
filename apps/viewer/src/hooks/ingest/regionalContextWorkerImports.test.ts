/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../..');

/** Every viewer module the worker loads, static or dynamic; type-only imports are gone after transpiling. */
function loadedFrom(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } });
    for (const { fileName } of ts.preProcessFile(outputText).importedFiles) {
      if (!/^(\.|@\/)/.test(fileName)) continue;
      const base = (fileName.startsWith('@/') ? resolve(SRC, fileName.slice(2)) : resolve(dirname(file), fileName)).replace(/\.js$/, '');
      const target = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(existsSync);
      if (target) visit(target);
    }
  };
  visit(entry);
  return [...seen].map(file => relative(SRC, file));
}

test('the surroundings worker decodes without loading the app state', () => {
  const loaded = loadedFrom(resolve(HERE, 'regionalContext.worker.ts'));
  assert.ok(loaded.includes('hooks/ingest/footprintContextDecode.ts'), 'the walk reaches the decoders');
  assert.deepEqual(loaded.filter(file => file.startsWith('store/')), []);
});
