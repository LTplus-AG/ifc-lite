/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { skipWithoutContextWasm } from '../../../tiles3d/test/context-wasm.js';

const skipContextWasm = skipWithoutContextWasm();

let dir = '';

/** Run the real entry point, since `main()` prints the errors a command does not handle itself. */
async function runMain(cwd: string, ...args: string[]) {
  const entry = fileURLToPath(new URL('../index.ts', import.meta.url));
  const preload = createRequire(import.meta.url).resolve('tsx');
  // Same source-loading setup as out-flag-main.test.ts.
  const config = join(cwd, 'tsconfig.json');
  await writeFile(config, JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }));
  return spawnSync(process.execPath, ['--import', preload, entry, ...args], {
    cwd, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, TSX_TSCONFIG_PATH: config },
  });
}

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe.skipIf(skipContextWasm)('CLI site-context refusals', () => {
  it.each([
    {
      flag: '--earthworks',
      reason: /not completely on the terrain/,
      request: {
        terrain: { origin: [0, 0, 100], positions: [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0], indices: [0, 1, 2, 0, 2, 3] },
        pads: [{ id: 'pad-1', polygon_xy: [[95, 45], [105, 45], [105, 55], [95, 55], [95, 45]], target_elevation_m: 98 }],
      },
    },
    { flag: '--solar-shadow', reason: /requires 1\.\.50000 sample points/, request: { meshes: [], samples: [] } },
    {
      flag: '--certify-controls',
      reason: /requires 1\.\.10000 control points/,
      request: { horizontal_crs: 'EPSG:2056', vertical_crs: 'EPSG:5728', horizontal_tolerance_m: 0.05, vertical_tolerance_m: 0.05, grid_digests: [], controls: [] },
    },
  ])('prints why the core refused a $flag request (#14219)', async ({ flag, reason, request }) => {
    dir = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-site-refusal-'));
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    await writeFile(input, JSON.stringify(request));
    const result = await runMain(dir, 'site-context', flag, input, '--out', output);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(reason);
    expect(result.stderr).not.toContain('undefined');
    expect(existsSync(output)).toBe(false);
  }, 90_000);
});
