/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { siteContextCommand } from './site-context.js';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'context-modes-'));
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('usage-refused'); });
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
});
afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

it('finite materialization and camera modes reject conflicting inputs before network or output (#13091)', async () => {
  for (const mode of ['--materialize-elevation', '--camera-trace']) {
    await expect(siteContextCommand([mode, 'request.json', '--centre', '1,2', '--out', join(directory, 'out')])).rejects.toThrow('usage-refused');
  }
  await expect(siteContextCommand(['--elevation-service', 'https://service.test', '--out', 'out'])).rejects.toThrow('usage-refused');
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});

it('camera replay validates every frame before issuing its first request (#13091)', async () => {
  const input = join(directory, 'trace.json');
  await writeFile(input, JSON.stringify({ version: 1, url: 'https://tiles.test/tileset.json', identityProperty: 'id',
    frames: [{ bounds: [7, 46, 8, 47] }, { bounds: [0, -91, 1, 0] }] }));
  await expect(siteContextCommand(['--camera-trace', input, '--out', join(directory, 'report.json')])).rejects.toThrow('usage-refused');
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual(['trace.json']);
});

it('materialization refuses request credentials and unsupported quality before fetching (#13091)', async () => {
  const input = join(directory, 'request.json');
  await writeFile(input, JSON.stringify({ version: 1, provider: 'copernicus-pilot', bounds: [7, 46, 8, 47], imageIndex: 99, token: 'never-use' }));
  await expect(siteContextCommand(['--materialize-elevation', input, '--out', join(directory, 'package')])).rejects.toThrow('usage-refused');
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual(['request.json']);
});
