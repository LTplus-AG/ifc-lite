/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs inside a Node worker thread: gives `geometry.worker.js` the few browser
 * globals it uses, then loads it. See `node-worker.ts`.
 */
import { readFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';

const events = new EventTarget();
globalThis.self = globalThis;
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
globalThis.postMessage = (message, options) =>
  parentPort.postMessage(message, Array.isArray(options) ? options : options?.transfer);

// Node's fetch can't read file URLs, and the worker fetches its WASM binary from one.
const networkFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (!url.startsWith('file:')) return networkFetch(input, init);
  return new Response(await readFile(new URL(url)), { headers: { 'content-type': 'application/wasm' } });
};

const early = [];
let loaded = false;
function deliver(data) {
  globalThis.onmessage?.(new MessageEvent('message', { data }));
  events.dispatchEvent(new MessageEvent('message', { data }));
}
parentPort.on('message', (data) => (loaded ? deliver(data) : early.push(data)));
await import(workerData);
loaded = true;
early.splice(0).forEach(deliver);
