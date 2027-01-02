/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** For tests: levels made of their real files, read from the disk. Importing this also stands in for what they ask of a browser. */
import { readFile } from 'node:fs/promises';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Texture } from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { LevelContext } from '../contract.js';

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

export function contextFor(renderer: LevelContext['renderer'], signal: AbortSignal, onAsk: (path: string) => void = () => undefined, quality: LevelContext['quality'] = 'low'): LevelContext {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const asset = (path: string): string => {
    onAsk(path);
    return world + path;
  };
  return {
    renderer, signal, asset,
    quality,
    invalidate: () => undefined,
    texture: async () => new Texture(),
    gltf: async (path) => {
      const { buffer, byteOffset, byteLength } = await readFile(asset(path));
      return loader.parseAsync(buffer.slice(byteOffset, byteOffset + byteLength), '');
    },
  };
}
