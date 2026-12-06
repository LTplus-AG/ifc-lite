/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wasmBootPrewarm } from '../../vite-plugins/wasm-boot-prewarm.js';

function runTransform(
  bundle: Record<string, unknown>,
  base = '/',
  path = '/index.html',
): string | { html: string; tags: Array<{ tag: string; children: string; injectTo: string }> } {
  const plugin = wasmBootPrewarm();
  const configResolved = plugin.configResolved as (config: { base: string }) => void;
  configResolved({ base });
  const hook = plugin.transformIndexHtml as {
    handler: (html: string, ctx: { path?: string; bundle?: Record<string, unknown> }) => string | { html: string; tags: Array<{ tag: string; children: string; injectTo: string }> };
  };
  return hook.handler('<html><head></head><body></body></html>', { path, bundle });
}

describe('wasmBootPrewarm Vite plugin', () => {
  it('injects an inline head script targeting the emitted hashed wasm asset', () => {
    const out = runTransform({ 'assets/ifc-lite_bg-AbC123.wasm': { type: 'asset' } });
    assert.equal(typeof out, 'object');
    const result = out as { html: string; tags: Array<{ tag: string; children: string; injectTo: string }> };
    assert.equal(result.tags.length, 1);
    assert.equal(result.tags[0].tag, 'script');
    assert.equal(result.tags[0].injectTo, 'head');
    assert.match(result.tags[0].children, /\/assets\/ifc-lite_bg-AbC123\.wasm/);
    assert.match(result.tags[0].children, /__ifcLiteWasmBoot/);
    assert.match(result.tags[0].children, /saveData/);
    assert.match(result.tags[0].children, /slow-2g/);
    assert.match(result.tags[0].children, /processed\|model/);
    assert.match(result.tags[0].children, /WebAssembly\.validate/);
  });

  it('respects a non-root base prefix and skips when no engine wasm asset is in the bundle', () => {
    const withBase = runTransform({ 'assets/dpl_1/ifc-lite_bg-XYZ.wasm': { type: 'asset' } }, '/viewer');
    const result = withBase as { tags: Array<{ children: string }> };
    assert.match(result.tags[0].children, /\/viewer\/assets\/dpl_1\/ifc-lite_bg-XYZ\.wasm/);

    const unchanged = runTransform({ 'assets/main-123.js': { type: 'chunk' } });
    assert.equal(typeof unchanged, 'string');

    const probeHtml = runTransform({ 'assets/ifc-lite_bg-AbC123.wasm': { type: 'asset' } }, '/', '/laz-probe.html');
    assert.equal(typeof probeHtml, 'string', 'non-index HTML entries skip the viewer engine boot prewarm');
  });
});
