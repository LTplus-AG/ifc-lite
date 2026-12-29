/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const service = process.env.CERTIFY_SERVICE_URL ?? 'http://127.0.0.1:3006';

export default defineConfig({
  // From source: the deploy builds this page before any package has a dist/.
  resolve: { alias: { '@ifc-lite/certify-receipt/browser': fileURLToPath(new URL('../../packages/certify-receipt/src/browser.ts', import.meta.url)) } },
  server: { port: 5186, proxy: { '/api': service, '/.well-known': service } },
  preview: { port: 5187, proxy: { '/api': service, '/.well-known': service } },
  build: { target: 'es2022', assetsInlineLimit: 0 },
});
