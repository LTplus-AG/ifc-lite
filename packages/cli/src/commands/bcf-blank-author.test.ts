/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `bcf create` / `bcf add-comment` exit with a usage error on a blank --author. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bcfCommand } from './bcf.js';

afterEach(() => vi.restoreAllMocks());

// A scratch path: without the guard (main), `bcf create` really writes --out.
const out = join(mkdtempSync(join(tmpdir(), 'ifc-lite-bcf-author-')), 'never.bcf');

describe('bcf --author', () => {
  it.each([
    ['create', ['--title', 'X', '--out', out]],
    ['add-comment', ['--file', out, '--text', 'x', '--out', out]],
  ])('%s refuses a blank author', async (sub, rest) => {
    vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('__fatal__'); }) as unknown as (code?: string | number | null) => never);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(bcfCommand([sub, ...rest, '--author', '  '])).rejects.toThrow('__fatal__');
    expect(String(stderr.mock.calls[0]?.[0])).toContain('--author must name someone');
  });
});
