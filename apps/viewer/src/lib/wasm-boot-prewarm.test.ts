/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import vm from 'node:vm';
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

interface BootSandboxOptions {
  href?: string;
  connection?: { saveData?: boolean; effectiveType?: string };
  simdSupported?: boolean;
}

function runBootSnippet(snippet: string, options: BootSandboxOptions = {}) {
  const url = new URL(options.href ?? 'https://viewer.test/');
  const fetched: string[] = [];
  let compileStreamingCalls = 0;
  const fakeModule = { tag: 'compiled-wasm' };
  const windowObj: { __ifcLiteWasmBoot?: { url: string; promise: Promise<unknown> } } = {};
  const sandbox = {
    window: windowObj,
    location: { search: url.search, pathname: url.pathname, href: url.href },
    navigator: { connection: options.connection },
    document: { baseURI: url.href },
    URL,
    Uint8Array,
    fetch: (input: string) => {
      fetched.push(input);
      return Promise.resolve({ ok: true });
    },
    WebAssembly: {
      validate: () => options.simdSupported ?? true,
      compileStreaming: async (_response: Promise<unknown>) => {
        compileStreamingCalls++;
        return fakeModule;
      },
    },
  };
  vm.runInNewContext(snippet, sandbox);
  return { windowObj, fetched, compileStreamingCalls, fakeModule };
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
    assert.match(result.tags[0].children, /processed=/);
    assert.match(result.tags[0].children, /WebAssembly\.validate/);
  });

  it('prewarms WASM on ?model= URLs while preserving processed, oauth, network, and SIMD gates', async () => {
    const out = runTransform({ 'assets/ifc-lite_bg-AbC123.wasm': { type: 'asset' } });
    const snippet = (out as { tags: Array<{ children: string }> }).tags[0].children;

    // ?model= loads an .ifc in client WASM and must overlap fetch+compile with boot.
    const onModel = runBootSnippet(snippet, { href: 'https://viewer.test/?model=https%3A%2F%2Fcdn.test%2Fhouse.ifc' });
    assert.deepEqual(onModel.fetched, ['/assets/ifc-lite_bg-AbC123.wasm']);
    assert.equal(onModel.compileStreamingCalls, 1);
    assert.equal(onModel.windowObj.__ifcLiteWasmBoot?.url, 'https://viewer.test/assets/ifc-lite_bg-AbC123.wasm');
    assert.equal(await onModel.windowObj.__ifcLiteWasmBoot?.promise, onModel.fakeModule);

    // Preserved skip gates: ?processed=, OAuth callback, saveData, 2g/slow-2g, non-SIMD.
    const skippedCases: Array<[string, BootSandboxOptions]> = [
      ['?processed= hash', { href: 'https://viewer.test/?processed=abcdef' }],
      ['&processed= alongside ?model=', { href: 'https://viewer.test/?model=a.ifc&processed=abcdef' }],
      ['oauth callback route', { href: 'https://viewer.test/oauth/callback?code=123' }],
      ['saveData enabled', { href: 'https://viewer.test/?model=a.ifc', connection: { saveData: true } }],
      ['2g connection', { href: 'https://viewer.test/?model=a.ifc', connection: { effectiveType: '2g' } }],
      ['slow-2g connection', { href: 'https://viewer.test/?model=a.ifc', connection: { effectiveType: 'slow-2g' } }],
      ['non-SIMD browser', { href: 'https://viewer.test/?model=a.ifc', simdSupported: false }],
    ];
    for (const [label, opts] of skippedCases) {
      const res = runBootSnippet(snippet, opts);
      assert.equal(res.fetched.length, 0, `${label} must not fetch wasm`);
      assert.equal(res.compileStreamingCalls, 0, `${label} must not call compileStreaming`);
      assert.equal(res.windowObj.__ifcLiteWasmBoot, undefined, `${label} must not set __ifcLiteWasmBoot`);
    }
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
