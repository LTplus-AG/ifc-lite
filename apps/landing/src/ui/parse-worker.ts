/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads an IFC file and makes its triangles, off the page's thread, with the engine the npm packages ship. */
import type { IfcAPI } from '@ifc-lite/wasm';
import { workerScope } from '../worker-scope.js';
import { measure, type Measured } from './measure.js';

/** A small file the engine reads first, unmeasured: its first run also pays for starting up. */
const WARM_UP = '/samples/hello-wall.ifc';

export type Request = { url: string; name: string } | { file: File };
export type Answer =
  | { kind: 'step'; step: 'load' | 'read' }
  | ({ kind: 'done' } & Measured)
  | { kind: 'failed'; reason: string };
/** `alive` comes with every piece of a download and every part of the work: whoever waits can tell slow from stuck. */
export type Reply = Answer | { kind: 'alive' };

interface Engine { default(options: { module_or_path: Response }): Promise<unknown>; IfcAPI: new () => IfcAPI }

const scope = workerScope<Request, Reply>();
const say = (reply: Reply): void => scope.postMessage(reply);
const alive = (): void => say({ kind: 'alive' });

/** One function with `i8x16.popcnt`: it is valid only where the engine's own SIMD code is. The viewer asks the same. */
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

let engine: Promise<IfcAPI> | undefined;
async function load(): Promise<IfcAPI> {
  if (typeof WebAssembly === 'undefined' || !WebAssembly.validate(SIMD)) throw new Error('this browser cannot run the engine. It needs WebAssembly with SIMD.');
  // Not bundled: the engine is fetched when it is asked for, and only then.
  const url = `${location.origin}/wasm/ifc-lite.js`;
  const module = (await import(/* @vite-ignore */ url)) as Engine;
  await module.default({ module_or_path: await download('/wasm/ifc-lite_bg.wasm') });
  const api = new module.IfcAPI();
  measure(api, await bytesOf({ url: WARM_UP, name: WARM_UP }), WARM_UP);
  return api;
}

async function bytesOf(request: Request): Promise<Uint8Array> {
  const response = 'file' in request ? heard(new Response(request.file)) : await download(request.url);
  return new Uint8Array(await response.arrayBuffer());
}

async function download(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return heard(response);
}

/** The same response, with a sign of life for every piece that comes. */
function heard(response: Response): Response {
  if (!response.body) return response;
  const pieces = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(piece, into) {
      alive();
      into.enqueue(piece);
    },
  });
  // The engine is compiled while it comes, if the type says what it is.
  return new Response(response.body.pipeThrough(pieces), { headers: { 'content-type': response.headers.get('content-type') ?? '' } });
}

scope.addEventListener('message', ({ data }) => {
  void (async () => {
    if (!engine) say({ kind: 'step', step: 'load' });
    engine ??= load();
    const [api, bytes] = await Promise.all([engine, bytesOf(data)]);
    say({ kind: 'step', step: 'read' });
    say({ kind: 'done', ...measure(api, bytes, 'file' in data ? data.file.name : data.name, alive) });
  })().catch((error: unknown) => {
    // The page ends this worker now: an engine that failed once cannot be trusted with the next file.
    say({ kind: 'failed', reason: error instanceof Error ? error.message : String(error) });
  });
});
