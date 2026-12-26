/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseRadianceBundle } from '@ifc-lite/export';
import { exportCommand } from './export.js';
import { parseRadianceCliOptions } from './export-radiance.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WASM_PATH = join(__dirname, '../../../wasm/pkg/ifc-lite_bg.wasm');
const BUILDING_IFC = join(__dirname, '../../../../apps/viewer/public/samples/building-architecture.ifc');

let tmp: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-radiance-'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('CLI export --format radiance', () => {
  it('parses valid CLI options for radiance', () => {
    const rad = parseRadianceCliOptions(
      [
        '--latitude', '47.3769',
        '--longitude', '8.5417',
        '--elevation', '408',
        '--date', '2026-06-21T12:00:00Z',
        '--sky', 'cie-overcast',
        '--workplane-height', '0.85',
        '--grid-spacing', '0.5',
        '--glazing-transmittance', '0.65',
      ],
      'demo',
    );
    expect(rad.name).toBe('demo');
    expect(rad.latitude).toBeCloseTo(47.3769, 4);
    expect(rad.longitude).toBeCloseTo(8.5417, 4);
    expect(rad.elevation).toBe(408);
    expect(rad.skyType).toBe('cie-overcast');
    expect(rad.workplaneHeight).toBe(0.85);
    expect(rad.gridSpacing).toBe(0.5);
    expect(rad.defaultGlazingTransmittance).toBe(0.65);

    expect(parseRadianceCliOptions(['--turbidity', '4'], 'demo').turbidity).toBe(4);
    expect(
      parseRadianceCliOptions(['--sky', 'uniform', '--horizontal-illuminance', '10000'], 'demo'),
    ).toMatchObject({ skyType: 'uniform', horizontalIlluminance: 10_000 });
  });

  it('refuses the intermediate sky, and a uniform sky without its illuminance', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(() => parseRadianceCliOptions(['--sky', 'cie-intermediate'], 'demo')).toThrow('exit');
      expect(stderr.mock.calls.flat().join('')).toContain('intermediate sky is not supported');
      expect(() => parseRadianceCliOptions(['--sky', 'uniform'], 'demo')).toThrow('exit');
      expect(stderr.mock.calls.flat().join('')).toContain('--horizontal-illuminance');
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
  });

  it.skipIf(!existsSync(WASM_PATH))('writes a Radiance ZIP bundle and directory with sensor grids', async () => {
    const zipOut = join(tmp, 'daylight.zip');
    await exportCommand([
      BUILDING_IFC,
      '--format', 'radiance',
      '--latitude', '47.3769',
      '--longitude', '8.5417',
      '--date', '2026-06-21T12:00:00Z',
      '--grid-spacing', '1.0',
      '--out', zipOut,
    ]);

    const zipBytes = new Uint8Array(await readFile(zipOut));
    const parsed = parseRadianceBundle(zipBytes);
    expect(parsed.materials.length).toBeGreaterThan(0);
    expect(parsed.files['scene.rif']).toContain('materials.rad');
    expect(Object.keys(parsed.grids).length).toBeGreaterThan(0);

    const dirOut = join(tmp, 'daylight-dir');
    // Pre-seed a stale exporter-generated grid (`*_<id>.pts`) and a user-added custom grid.
    await mkdir(join(dirOut, 'grids'), { recursive: true });
    const stalePts = join(dirOut, 'grids', 'stale_old_room_999.pts');
    const userPts = join(dirOut, 'grids', 'custom-desk-grid.pts');
    await writeFile(stalePts, '0 0 0.8 0 0 1\n', 'utf-8');
    await writeFile(userPts, '1 1 0.8 0 0 1\n', 'utf-8');
    await exportCommand([
      BUILDING_IFC,
      '--format', 'radiance',
      '--sky', 'cie-overcast',
      '--grid-spacing', '1.5',
      '--out', dirOut,
    ]);
    expect(existsSync(stalePts)).toBe(false);
    expect(existsSync(userPts)).toBe(true);
    const rif = await readFile(join(dirOut, 'scene.rif'), 'utf-8');
    expect(rif).toContain('sky.rad');
    const sky = await readFile(join(dirOut, 'sky.rad'), 'utf-8');
    expect(sky).toContain('skyfunc');
  });
});
