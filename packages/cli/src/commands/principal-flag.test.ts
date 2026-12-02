/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `layer publish` refuses a blank `--principal` with a usage error and stores nothing (PR #12203). */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layerPublishCommand } from './layer-publish.js';
import { getRef } from './layer-store.js';
import { FIRE, makeDelta, setupMain, tmpStore } from './layer-test-helpers.js';

afterEach(() => vi.restoreAllMocks());

describe('layer publish --principal', () => {
  it.each(['', '   '])('refuses %j', async (principal) => {
    const store = tmpStore();
    setupMain(store);
    const deltaPath = join(store.dir, 'delta.ifcx');
    writeFileSync(deltaPath, JSON.stringify(makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }])));
    const before = getRef(store, 'main')?.layers;
    vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('__fatal__'); }) as unknown as (code?: string | number | null) => never);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(layerPublishCommand([deltaPath, '--store', store.dir, '--base', 'main', '--intent', 'x', '--principal', principal]))
      .rejects.toThrow('__fatal__');
    expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toContain('--principal must name someone');
    expect(getRef(store, 'main')?.layers).toEqual(before);
  });
});
