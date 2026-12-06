/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildServiceWorkerSource, collectPrecacheUrls } from '../../vite-plugins/offline-sw.js';

describe('offlineServiceWorker Vite plugin', () => {
  it('collects index shell, transitive entry imports, CSS, and critical OPFS reopen chunks', () => {
    const urls = collectPrecacheUrls({
      'index.html': {
        type: 'asset',
        source: '<html><head><link rel="stylesheet" href="/assets/main.css"><script type="module" src="/assets/entry.js"></script></head></html>',
      },
      'assets/entry.js': {
        type: 'chunk',
        isEntry: true,
        imports: ['assets/vendor.js'],
        viteMetadata: { importedCss: new Set(['assets/extra.css']) },
      },
      'assets/vendor.js': { type: 'chunk', isEntry: false, imports: [] },
      'assets/opfsReopen-abc123.js': { type: 'chunk', isEntry: false, imports: ['assets/opfs-store-def456.js'] },
      'assets/opfs-store-def456.js': { type: 'chunk', isEntry: false, imports: [] },
      'assets/cesium-huge.js': { type: 'chunk', isEntry: false, imports: [] },
      'assets/entry.js.map': { type: 'asset', source: '{}' },
    });

    assert.ok(urls.includes('/'));
    assert.ok(urls.includes('/index.html'));
    assert.ok(urls.includes('/manifest.json'));
    assert.ok(urls.includes('/assets/entry.js'));
    assert.ok(urls.includes('/assets/vendor.js'));
    assert.ok(urls.includes('/assets/main.css'));
    assert.ok(urls.includes('/assets/extra.css'));
    assert.ok(urls.includes('/assets/opfsReopen-abc123.js'));
    assert.ok(urls.includes('/assets/opfs-store-def456.js'));
    // Unrelated heavy optional bundles stay runtime-cached, not precached
    assert.equal(urls.includes('/assets/cesium-huge.js'), false);
    assert.equal(urls.includes('/assets/entry.js.map'), false);
  });

  it('emits syntactically valid SW code that preserves COOP/COEP headers and bypasses API/OAuth routes', () => {
    const source = buildServiceWorkerSource('ifc-lite-shell-deadbeef1234', ['/', '/index.html', '/assets/entry.js']);
    // Compiles cleanly in strict JS mode
    assert.doesNotThrow(() => new vm.Script(source, { filename: 'sw.js' }));
    assert.match(source, /Cross-Origin-Opener-Policy/);
    assert.match(source, /Cross-Origin-Embedder-Policy/);
    assert.match(source, /credentialless/);
    assert.match(source, /\/api\//);
    assert.match(source, /\/oauth\//);
    assert.match(source, /ifc-lite-shell-deadbeef1234/);
  });
});
