/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/');
const BUILT_SIBLING = new RegExp(
  `^${repoRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}packages/[^/]+/(dist|pkg(?:-[^/]+)?)/`,
);

// The native BCF publication tests write real records to disk. Each write
// fsyncs its file and directories, so a test makes hundreds of fsync calls,
// and the 256-generation test makes about 4,600. On ext4 every fsync waits
// for a journal commit, and that commit also flushes whatever the other
// Vitest workers have written. When three of these files ran at once on a
// 4-core CI runner, a test that needs about 180 fsyncs (under 1 s here) took
// more than 5 s, and four tests timed out (CI run 50306244328, 2026-12-18).
// These files therefore run one at a time, after the other tests, so no
// other worker's writes are queued in front of their fsyncs.
const durable = ['src/bcf-publication-*.test.ts'];

export default defineConfig({
  test: {
    reporters: [
      'default',
      ...(process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []),
      '@mergifyio/vitest',
    ],
    projects: [
      { extends: true, test: { name: 'unit', exclude: [...configDefaults.exclude, ...durable] } },
      {
        extends: true,
        test: {
          name: 'durable',
          include: durable,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          // Real fsync latency, not a hang: these tests make hundreds of fsync calls.
          testTimeout: 20_000,
        },
      },
    ],
    server: { deps: { external: [BUILT_SIBLING] } },
  },
});
