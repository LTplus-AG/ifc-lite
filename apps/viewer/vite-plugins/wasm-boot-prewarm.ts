/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Plugin } from 'vite';

/**
 * Injects a small (~350 B) inline `<script>` into built `index.html` that starts
 * `WebAssembly.compileStreaming(fetch(wasmUrl))` during HTML parse — overlapping
 * the 11 MB engine download and compilation with main-thread JS parse and React
 * mount instead of waiting for post-mount `requestIdleCallback`.
 *
 * Adds 0 bytes to `viewer-eager-js-bytes` (classic inline script, not a module
 * entry or modulepreload). Preserves every affordability/safety gate from
 * `lib/wasm-prewarm.ts`: skips metered (`saveData`), `2g`/`slow-2g`, non-SIMD
 * browsers, OAuth callbacks, and `?processed=` routes (allowing `?model=` URLs
 * to overlap WASM fetch and compilation with boot).
 *
 * `packages/geometry/src/wasm-shared-module.ts` adopts `globalThis.__ifcLiteWasmBoot`
 * only on exact resolved URL match and falls back cleanly on any failure.
 */
export function wasmBootPrewarm(): Plugin {
  let base = '/';
  return {
    name: 'ifc-lite:wasm-boot-prewarm',
    apply: 'build',
    configResolved(config) {
      base = config.base.endsWith('/') ? config.base : `${config.base}/`;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle || (ctx.path && !/(?:^|\/)index\.html$/.test(ctx.path))) return html;
        const wasmAsset = Object.keys(ctx.bundle).find((k) => /(?:^|\/)ifc-lite_bg-[^/]+\.wasm$/.test(k));
        if (!wasmAsset) return html;
        const wasmUrl = `${base}${wasmAsset.replace(/^\/+/, '')}`;
        const snippet = [
          '(function(){try{',
          'var c=navigator.connection;',
          'if(c&&(c.saveData||/^(?:2g|slow-2g)$/.test(c.effectiveType||"")))return;',
          'if(/[?&]processed=/i.test(location.search)||/(?:^|\\/)oauth\\b/i.test(location.pathname))return;',
          'if(typeof WebAssembly!=="object"||typeof WebAssembly.compileStreaming!=="function")return;',
          'if(!WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11])))return;',
          `var u=${JSON.stringify(wasmUrl).replace(/</g, '\\u003c')};`,
          'window.__ifcLiteWasmBoot={url:new URL(u,document.baseURI).href,promise:WebAssembly.compileStreaming(fetch(u)).catch(function(){return null;})};',
          '}catch(e){}})();',
        ].join('');
        return {
          html,
          tags: [{ tag: 'script', children: snippet, injectTo: 'head' }],
        };
      },
    },
  };
}
