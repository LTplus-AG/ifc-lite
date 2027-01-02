/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Copied next to the packed consumer's real docs index recipe and upload observer.
import { finish } from './observe.mjs';

let reloads = 0;
addEventListener('ifclite:wasm-asset-unavailable', () => reloads++);
try {
  const mode = location.search.slice(1);
  if (!mode) {
    await import('./recipe-index.ts');
    window.receipt = await finish();
  } else {
    // The explicit URL and the caller-owned bytes must reach the worker pool
    // without a second, implicit engine fetch. Use an identifiable query.
    const { GeometryProcessor } = await import('@ifc-lite/geometry');
    const { default: path } = await import('@ifc-lite/wasm/ifc-lite_bg.wasm?url');
    const url = new URL(path, location.href);
    url.searchParams.set('provided', mode);
    const workerWasm = mode === 'bytes' ? await (await fetch(url)).arrayBuffer() : undefined;
    const geometry = new GeometryProcessor({ enableInstancing: false, deferMainThreadInit: true, workerWasm });
    const input = new Uint8Array(await (await fetch('/model.ifc')).arrayBuffer());
    const ids = [];
    const wasmUrls = { wasm: workerWasm ? '/unused.wasm' : url.href };
    for await (const event of geometry.processAdaptive(input, { wasmUrls })) {
      if (event.type === 'batch') {
        for (const mesh of event.meshes) if (mesh.ifcType === 'IfcDoor') ids.push(mesh.expressId);
      }
    }
    window.receipt = { ids };
  }
} catch (error) {
  window.receipt = { error: error.message, cause: error.cause?.message, reloads };
}
