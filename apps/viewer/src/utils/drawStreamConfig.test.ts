/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DRAW_STREAM_CONFIG } from '@ifc-lite/renderer';
import { configureDrawStream, getDrawStreamConfig } from './drawStreamConfig.js';
import type { DrawStreamConfig } from '@ifc-lite/renderer';

function setSearch(search: string): void {
  Object.defineProperty(globalThis, 'location', { value: { search }, configurable: true, writable: true });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'location');
});

const quietly = (run: () => boolean): boolean => {
  const log = console.log;
  console.log = () => {};
  try { return run(); } finally { console.log = log; }
};

describe('draw stream tuning', () => {
  it('leaves the renderer at its defaults with no param set', () => {
    assert.deepEqual(getDrawStreamConfig(), { ...DEFAULT_DRAW_STREAM_CONFIG });
    const applied: DrawStreamConfig[] = [];
    assert.equal(configureDrawStream({ setDrawStreamConfig: (c) => applied.push(c) }), false);
    assert.deepEqual(applied, [], 'the renderer is left untouched');
  });

  it('reads one m6.<key> URL param per key', () => {
    setSearch('?m6.hlod=1&m6.hlodPx=3&m6.bundles=0');
    const config = getDrawStreamConfig();
    assert.deepEqual([config.hlod, config.hlodPx, config.bundles, config.arena], [true, 3, false, false]);
    const applied: DrawStreamConfig[] = [];
    assert.equal(quietly(() => configureDrawStream({ setDrawStreamConfig: (c) => applied.push(c) })), true);
    assert.deepEqual(applied, [config]);
  });

  it('ignores the retired m6.stream switch: the stream cannot be turned off', () => {
    setSearch('?m6.stream=0');
    assert.deepEqual(getDrawStreamConfig(), { ...DEFAULT_DRAW_STREAM_CONFIG });
  });

  it('never switches a path on from a malformed value', () => {
    setSearch('?m6.arena=yes&m6.hlodPx=-1');
    const config = getDrawStreamConfig();
    assert.deepEqual([config.arena, config.hlodPx], [false, DEFAULT_DRAW_STREAM_CONFIG.hlodPx]);
  });
});
