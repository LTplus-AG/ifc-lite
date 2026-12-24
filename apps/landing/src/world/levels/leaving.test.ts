/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Texture } from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { LevelContext, LoadLevel } from '../contract.js';
import { testCard } from '../test-card.js';
import { load as city } from './city/index.js';
import { load as site } from './site/index.js';

const world = fileURLToPath(new URL('../../../public/world/', import.meta.url));
const netFetch = globalThis.fetch;
/** Of the browser the levels only ask for these two. */
const browser = {
  // The leaves are painted on a canvas. What they look like does not matter here.
  document: { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => undefined, set: () => true }) }) },
  matchMedia: () => ({ matches: false }),
};

before(() => {
  // The files as they are, from the disk.
  globalThis.fetch = async (path, init) => {
    const bytes = await readFile(String(path));
    init?.signal?.throwIfAborted();
    return new Response(bytes);
  };
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, value });
});

after(() => {
  globalThis.fetch = netFetch;
  for (const name of Object.keys(browser)) Reflect.deleteProperty(globalThis, name);
});

function contextFor(renderer: LevelContext['renderer'], signal: AbortSignal, onAsk: (path: string) => void): LevelContext {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const asset = (path: string): string => {
    onAsk(path);
    return world + path;
  };
  return {
    renderer, signal, asset,
    quality: 'low',
    invalidate: () => undefined,
    texture: async () => new Texture(),
    gltf: async (path) => {
      const { buffer, byteOffset, byteLength } = await readFile(asset(path));
      return loader.parseAsync(buffer.slice(byteOffset, byteOffset + byteLength), '');
    },
  };
}

const levels: [string, LoadLevel, string][] = [['site', site, 'life/site-routes.json'], ['city', city, 'life/steamer.bin']];

for (const [name, load, lastFile] of levels) {
  test(`${name}: a visitor who leaves while it is put on the graphics card leaves nothing there`, async () => {
    const whole = testCard();
    const abort = new AbortController();
    const level = await load(contextFor(whole.renderer, abort.signal, () => undefined));
    assert.ok(whole.done.length > 3 && whole.held().length > 0, 'nothing was put on the card, so this shows nothing');
    level.dispose();
    abort.abort();
    assert.deepEqual(whole.held(), [], 'the level does not free everything itself');

    for (let last = 1; last <= whole.done.length; last += 1) {
      if (whole.done[last - 1].kind === 'clear') continue; // The draw follows in the same breath.
      const leaving = new AbortController();
      const { renderer, held, done } = testCard((_, count) => { if (count === last) leaving.abort(); });
      await assert.rejects(load(contextFor(renderer, leaving.signal, () => undefined)), { name: 'AbortError' });
      assert.equal(done.length, last, `drawn on after step ${last}`);
      assert.deepEqual(held(), [], `something stayed after step ${last}`);
    }
  });

  test(`${name}: a visitor who leaves before that gets nothing on the graphics card`, async () => {
    const leaving = new AbortController();
    const { renderer, held, done } = testCard();
    await assert.rejects(load(contextFor(renderer, leaving.signal, (path) => { if (path === lastFile) leaving.abort(); })), { name: 'AbortError' });
    assert.equal(done.length + held().length, 0);
  });
}
