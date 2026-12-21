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

it('camera replay validates every frame and enforces explicit trusted origin before issuing its first request (#13091)', async () => {
  const input = join(directory, 'trace.json');
  await writeFile(input, JSON.stringify({ version: 1, url: 'https://tiles.test/tileset.json', identityProperty: 'id',
    frames: [{ bounds: [7, 46, 8, 47] }, { bounds: [0, -91, 1, 0] }] }));
  // Missing --tileset-origin is refused before any fetch.
  await expect(siteContextCommand(['--camera-trace', input, '--out', join(directory, 'report.json')])).rejects.toThrow('usage-refused');
  // Standalone --tileset-origin without --camera-trace is refused.
  await expect(siteContextCommand(['--tileset-origin', 'https://tiles.test', '--out', join(directory, 'report.json')])).rejects.toThrow('usage-refused');
  // Invalid frame is still refused before any network activity even with matching --tileset-origin.
  await expect(siteContextCommand(['--camera-trace', input, '--tileset-origin', 'https://tiles.test', '--out', join(directory, 'report.json')])).rejects.toThrow('usage-refused');
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual(['trace.json']);
});

it('camera replay refuses credentials, insecure HTTP, cross-origin targets and redirects (#13091)', async () => {
  const validFrames = [{ bounds: [7, 46, 8, 47] }];
  const badCases: Array<{ url: string; origin: string }> = [
    { url: 'https://user:pass@tiles.test/tileset.json', origin: 'https://tiles.test' },
    { url: 'https://tiles.test/tileset.json', origin: 'https://user:pass@tiles.test' },
    { url: 'http://tiles.test/tileset.json', origin: 'http://tiles.test' },
    { url: 'https://evil.test/tileset.json', origin: 'https://tiles.test' },
    { url: 'https://tiles.test/tileset.json', origin: 'https://tiles.test/subpath' },
  ];
  for (let i = 0; i < badCases.length; i++) {
    const input = join(directory, `bad-${i}.json`);
    await writeFile(input, JSON.stringify({ version: 1, url: badCases[i].url, identityProperty: 'id', frames: validFrames }));
    await expect(siteContextCommand(['--camera-trace', input, '--tileset-origin', badCases[i].origin, '--out', join(directory, `out-${i}.json`)])).rejects.toThrow('usage-refused');
  }
  expect(globalThis.fetch).not.toHaveBeenCalled();

  // Verify the transport passed to TilesetCameraSession enforces redirect:'error' and credentials:'omit'.
  const input = join(directory, 'good.json');
  const out = join(directory, 'good-report.json');
  await writeFile(input, JSON.stringify({ version: 1, url: 'https://tiles.test/tileset.json', identityProperty: 'id', frames: validFrames }));
  const seen: Array<{ url: string; redirect?: RequestInit['redirect']; credentials?: RequestInit['credentials'] }> = [];
  const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    seen.push({ url, redirect: init?.redirect, credentials: init?.credentials });
    return new Response(JSON.stringify({
      asset: { version: '1.0' },
      geometricError: 0,
      root: { boundingVolume: { region: [0.1, 0.7, 0.2, 0.9, 0, 100] }, geometricError: 0 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  await siteContextCommand(['--camera-trace', input, '--tileset-origin', 'https://tiles.test', '--out', out, '--json'], { fetch: mockFetch });
  expect(seen).toEqual([{ url: 'https://tiles.test/tileset.json', redirect: 'error', credentials: 'omit' }]);
});

it('materialization refuses request credentials and unsupported quality before fetching (#13091)', async () => {
  const input = join(directory, 'request.json');
  await writeFile(input, JSON.stringify({ version: 1, provider: 'copernicus-pilot', bounds: [7, 46, 8, 47], imageIndex: 99, token: 'never-use' }));
  await expect(siteContextCommand(['--materialize-elevation', input, '--out', join(directory, 'package')])).rejects.toThrow('usage-refused');
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual(['request.json']);
});
