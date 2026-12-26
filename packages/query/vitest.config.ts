/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cgroupWorkerLimit } from '../../scripts/lib/vitest-workers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Before the bare root entry (prefix match, declaration order).
      '@ifc-lite/data/yield': path.resolve(__dirname, '../data/src/yield.ts'),
      '@ifc-lite/data': path.resolve(__dirname, '../data/src/index.ts'),
      '@ifc-lite/encoding': path.resolve(__dirname, '../encoding/src/index.ts'),
      '@ifc-lite/parser': path.resolve(__dirname, '../parser/src/index.ts'),
      '@ifc-lite/load-trace': path.resolve(__dirname, '../load-trace/src/index.ts'),
      '@ifc-lite/spatial': path.resolve(__dirname, '../spatial/src/index.ts'),
      '@ifc-lite/geometry': path.resolve(__dirname, '../geometry/src/index.ts'),
      '@ifc-lite/ifcx': path.resolve(__dirname, '../ifcx/src/index.ts'),
      '@ifc-lite/pointcloud/ifcx': path.resolve(__dirname, '../pointcloud/src/ifcx.ts'),
      '@ifc-lite/pointcloud': path.resolve(__dirname, '../pointcloud/src/index.ts'),
    },
  },
  test: {
    ...cgroupWorkerLimit(),
    reporters: [
      'default',
      ...(process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []),
      '@mergifyio/vitest',
    ],
    environment: 'node',
    globals: true,
  },
});
