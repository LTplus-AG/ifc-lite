/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cgroupWorkerLimit } from '../../scripts/lib/vitest-workers.mjs';

export default defineConfig({
  resolve: { alias: { '@ifc-lite/certify-receipt/browser': fileURLToPath(new URL('../../packages/certify-receipt/src/browser.ts', import.meta.url)) } },
  test: {
    ...cgroupWorkerLimit(),
    reporters: [
      'default',
      ...(process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []),
      '@mergifyio/vitest',
    ],
  },
});
