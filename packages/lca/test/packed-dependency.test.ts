/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('the packed LCA matcher installs the verified public AI release', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ifc-lca-pack-'));
  try {
    const archive = join(directory, 'lca.tgz');
    const cwd = fileURLToPath(new URL('..', import.meta.url));
    const args = ['pack', '--out', archive];
    const pnpm = process.env.npm_execpath;
    if (pnpm?.endsWith('.cjs')) {
      execFileSync(process.execPath, [pnpm, ...args], { cwd });
    } else {
      execFileSync('pnpm', args, { cwd });
    }
    const packedManifest = execFileSync('tar', ['-xOf', archive, 'package/package.json'], {
      encoding: 'utf8',
    });
    const manifest = JSON.parse(packedManifest);
    expect(manifest.dependencies['@ifc-lite/ai']).toBe('0.2.4');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
