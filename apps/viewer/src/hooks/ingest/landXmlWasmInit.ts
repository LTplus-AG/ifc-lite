/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init, { IfcAPI } from '@ifc-lite/wasm';
import { ensureWasmExtras, freeWasmInstanceQuietly } from '@ifc-lite/geometry';

function isCreateRequire(value: unknown): value is (url: string) => { resolve(specifier: string): string } {
  return typeof value === 'function';
}

function isReadFile(value: unknown): value is (path: string) => Promise<Uint8Array> {
  return typeof value === 'function';
}

/** Initialize the browser binding, including Node's file-backed wasm path. */
export async function initLandXmlWasm(): Promise<void> {
  const process = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (!process?.versions?.node) {
    await Promise.all([init(), ensureWasmExtras()]);
    return;
  }

  // Keep Node built-ins behind the runtime gate so Vite never resolves them
  // in the browser bundle.
  const nodeModule: unknown = await import(/* @vite-ignore */ 'node:module');
  const nodeFs: unknown = await import(/* @vite-ignore */ 'node:fs/promises');
  const createRequire = typeof nodeModule === 'object' && nodeModule !== null
    ? Reflect.get(nodeModule, 'createRequire')
    : undefined;
  const readFile = typeof nodeFs === 'object' && nodeFs !== null
    ? Reflect.get(nodeFs, 'readFile')
    : undefined;
  if (!isCreateRequire(createRequire) || !isReadFile(readFile)) {
    throw new Error('Node built-in module loaders are unavailable for LandXML wasm initialization.');
  }
  const wasmPath = createRequire(import.meta.url).resolve('@ifc-lite/wasm/ifc-lite_bg.wasm');
  const bytes = await readFile(wasmPath);
  await init({ module_or_path: bytes });
  await ensureWasmExtras();
}

export async function withLandXmlWasmApi<T>(fn: (api: IfcAPI) => T | Promise<T>): Promise<T> {
  await initLandXmlWasm();
  const api = new IfcAPI();
  try { return await fn(api); }
  finally { freeWasmInstanceQuietly(api); }
}
