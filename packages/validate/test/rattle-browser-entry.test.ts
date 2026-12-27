/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The browser entry point must not pull in the Node-only Rattle adapter. */

import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('keeps child_process and the adapter out of the main entry', async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'esm', metafile: true, logLevel: 'silent',
  });
  expect(Object.keys(result.metafile.inputs).filter(file => file.includes('/rattle/'))).toEqual([]);
  expect(result.outputFiles[0].text).not.toMatch(/child_process|node:/);
}, 60_000);
