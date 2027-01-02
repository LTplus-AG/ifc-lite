/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { cgroupWorkerLimit } from '../../scripts/lib/vitest-workers.mjs';

export default defineConfig({
  resolve: {
    alias: {
      // Before the bare `@ifc-lite/codegen` below, as the two schema subpaths
      // already are: these keys are matched as PREFIXES in declaration order,
      // so the root entry would otherwise rewrite
      // `@ifc-lite/codegen/schema-hierarchy` into the nonexistent
      // `codegen/src/index.ts/schema-hierarchy`.
      '@ifc-lite/codegen/schema-hierarchy': path.resolve(__dirname, '../codegen/src/schema-hierarchy.ts'),
      '@ifc-lite/codegen/ifc4': path.resolve(__dirname, '../codegen/generated/ifc4/index.ts'),
      '@ifc-lite/codegen/ifc4x3': path.resolve(__dirname, '../codegen/generated/ifc4x3/index.ts'),
      '@ifc-lite/codegen': path.resolve(__dirname, '../codegen/src/index.ts'),
      // Before the bare root entry (prefix match, declaration order).
      '@ifc-lite/data/yield': path.resolve(__dirname, '../data/src/yield.ts'),
      '@ifc-lite/data': path.resolve(__dirname, '../data/src/index.ts'),
      '@ifc-lite/encoding': path.resolve(__dirname, '../encoding/src/index.ts'),
      // Before the bare root entry (prefix match, declaration order): the
      // render-frame helpers the exporters restore through are a subpath.
      '@ifc-lite/geometry/world-frame': path.resolve(__dirname, '../geometry/src/world-frame.ts'),
      '@ifc-lite/geometry/geometry-class': path.resolve(__dirname, '../geometry/src/geometry-class.ts'),
      '@ifc-lite/geometry/linear-map': path.resolve(__dirname, '../geometry/src/linear-map.ts'),
      '@ifc-lite/geometry': path.resolve(__dirname, '../geometry/src/index.ts'),
      '@ifc-lite/ifcx': path.resolve(__dirname, '../ifcx/src/index.ts'),
      // The parser's scan worker and worker-parser import it for message
      // accounting (#6957); dependency-free, publishes only `./dist`, and this
      // suite runs with nothing built.
      '@ifc-lite/load-trace': path.resolve(__dirname, '../load-trace/src/index.ts'),
      '@ifc-lite/mutations': path.resolve(__dirname, '../mutations/src/index.ts'),
      '@ifc-lite/parser': path.resolve(__dirname, '../parser/src/index.ts'),
      // ifcx imports @ifc-lite/pointcloud/ifcx; alias it to src (before the
      // bare root, prefix match) so the suite resolves without built dists.
      '@ifc-lite/pointcloud/ifcx': path.resolve(__dirname, '../pointcloud/src/ifcx.ts'),
      '@ifc-lite/pointcloud': path.resolve(__dirname, '../pointcloud/src/index.ts'),
      // `@ifc-lite/mutations` imports this; it publishes only `./dist`, and the
      // schema-conformance workflow runs this suite straight after
      // `pnpm install --ignore-scripts` with nothing built, so the bare
      // specifier fails to resolve there. Dependency-free, so src is safe.
      '@ifc-lite/regex-guard': path.resolve(__dirname, '../regex-guard/src/index.ts'),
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
  },
});
