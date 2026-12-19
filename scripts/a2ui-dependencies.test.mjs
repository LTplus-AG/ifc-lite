/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import root from '../package.json' with { type: 'json' };
import viewer from '../apps/viewer/package.json' with { type: 'json' };
import catalog from '../packages/a2ui/package.json' with { type: 'json' };
import mcp from '../packages/mcp/package.json' with { type: 'json' };

// A core-only update leaves the renderer and agent on different schema types
// and silently stops applying version-specific Zod patches (#14271).
test('A2UI consumers pin one web core and have a Zod patch for each binding', () => {
  for (const pkg of [catalog, viewer, mcp]) {
    const bindings = { ...pkg.devDependencies, ...pkg.dependencies };
    assert.equal(bindings['@a2ui/web_core'], catalog.dependencies['@a2ui/web_core'], pkg.name);
    for (const [name, version] of Object.entries(bindings)) {
      if (!name.startsWith('@a2ui/')) continue;
      const binding = `${name}@${version}`;
      assert.ok(root.pnpm.patchedDependencies[binding], `Missing workspace patch for ${binding} in ${pkg.name}`);
    }
  }
});
