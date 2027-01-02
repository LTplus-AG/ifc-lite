/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { create } from 'tar';
import { afterEach, expect, it, vi } from 'vitest';
import { publishedWorkerAssetsPresent } from '../src/utils/published-worker-assets.js';

let source = '';
let reads = 0;
let tokens = 0;

// Replace only npm pack. The archive, tokenizer and file checks run normally.
vi.mock('node:child_process', () => ({
  execFileSync(_command: string, args: string[]) {
    const cwd = args[args.indexOf('--pack-destination') + 1];
    writeFileSync(join(cwd, 'entry.mjs'), source);
    writeFileSync(join(cwd, 'ok.worker.js'), '');
    create({ cwd, file: join(cwd, 'test.tgz'), prefix: 'package', sync: true, gzip: true }, ['entry.mjs', 'ok.worker.js']);
    return JSON.stringify([{ filename: 'test.tgz' }]);
  },
}));

vi.mock('acorn', async importOriginal => {
  const acorn = await importOriginal<typeof import('acorn')>();
  return {
    ...acorn,
    *tokenizer(...args: Parameters<typeof acorn.tokenizer>) {
      for (const token of acorn.tokenizer(...args)) {
        tokens++;
        const type = token.type;
        Object.defineProperty(token, 'type', { get() { reads++; return type; } });
        yield token;
      }
    },
  };
});

afterEach(() => vi.restoreAllMocks());

it.each([16, 256, 4096])('checks worker URLs without rescanning %i unrelated calls (#15259)', count => {
  source = `
    // new URL('./comment.worker.js', import.meta.url)
    new Other('./other.worker.js', import.meta.url);
    new URL('./wrong.worker.js', import.meta.other);
    new URL('./ok.worker.js?module', import.meta.url);
    ${'render(new Point(1, 2));\n'.repeat(count)}
    new URL(new URL('./first.worker.mjs?v=1', import.meta.url), location);
    new URL('./second.worker.js#part', import.meta.url);
    new URL('./first.worker.mjs?v=1', import.meta.url);
  `;
  reads = tokens = 0;
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  expect(publishedWorkerAssetsPresent('fixture', '1.0.0')).toBe(false);
  expect(warn.mock.calls).toEqual([[
    'Skipping fixture@1.0.0: worker assets are absent from its tarball: ' +
    'package/entry.mjs: ./first.worker.mjs?v=1, package/entry.mjs: ./second.worker.js#part, package/entry.mjs: ./first.worker.mjs?v=1',
  ]]);
  expect(tokens).toBeGreaterThan(count);
  expect(reads).toBeLessThanOrEqual(tokens * 2);
});

it('accepts a shipped worker after a partial match and ignores string contents (#15259)', () => {
  source = `
    const example = "new URL('./absent.worker.js', import.meta.url)";
    new URL('./ignored.worker.js', base);
    new URL(/* relative */ './ok.worker.js', import.meta.url);
  `;
  expect(publishedWorkerAssetsPresent('fixture', '1.0.0')).toBe(true);
});
