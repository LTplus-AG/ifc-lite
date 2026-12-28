/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

  it('rejects missing operands and blank numeric operands while accepting 0 and signed numbers', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      for (const badArgs of [
        ['--latitude'],
        ['--sky'],
        ['--date'],
        ['--name'],
        ['--latitude', ''],
        ['--longitude', '   '],
        ['--elevation', ''],
      ]) {
        expect(() => parseRadianceCliOptions(badArgs, 'demo')).toThrow('exit');
      }
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }

    const signed = parseRadianceCliOptions(
      ['--latitude', '-33.8688', '--longitude', '0', '--north', '-15'],
      'demo',
    );
    expect(signed.latitude).toBeCloseTo(-33.8688, 4);
    expect(signed.longitude).toBe(0);
    expect(signed.northAngle).toBe(-15);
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
    await mkdir(dirOut);
    await exportCommand([
      BUILDING_IFC,
      '--format', 'radiance',
      '--sky', 'cie-overcast',
      '--grid-spacing', '1.5',
      '--out', dirOut,
    ]);
    expect((await readdir(join(dirOut, 'grids'))).some(name => name.endsWith('.pts'))).toBe(true);
    const rif = await readFile(join(dirOut, 'scene.rif'), 'utf-8');
    expect(rif).toContain('sky.rad');
    const sky = await readFile(join(dirOut, 'sky.rad'), 'utf-8');
    expect(sky).toContain('skyfunc');
  });

  it.skipIf(!existsSync(WASM_PATH))('refuses a first export over user grids and glazing without writing anything', async () => {
    const dir = join(tmp, 'custom');
    await mkdir(join(dir, 'grids'), { recursive: true });
    const desk = join(dir, 'grids', 'desk_2.pts');
    const glazing = join(dir, 'glazing.rad');
    await writeFile(desk, '1 1 0.8 0 0 1\n');
    await writeFile(glazing, '# custom glass\n');

    await expect(exportCommand([BUILDING_IFC, '--format', 'radiance', '--out', dir]))
      .rejects.toThrow(/new or empty directory/);
    expect(await readFile(desk, 'utf8')).toBe('1 1 0.8 0 0 1\n');
    expect(await readFile(glazing, 'utf8')).toBe('# custom glass\n');
    expect((await readdir(dir)).sort()).toEqual(['glazing.rad', 'grids']);
    expect(await readdir(join(dir, 'grids'))).toEqual(['desk_2.pts']);
  });

  it.skipIf(!existsSync(WASM_PATH))('keeps a prior scene intact when a renamed room would leave a stale grid', async () => {
    const dir = join(tmp, 'prior');
    const args = ['--format', 'radiance', '--out', dir];
    await exportCommand([BUILDING_IFC, ...args]);
    const grids = join(dir, 'grids');
    const before = (await readdir(grids)).sort();
    const oldGrid = join(grids, 'living_room_89.pts');
    const points = await readFile(oldGrid);
    const editedSky = join(dir, 'sky.rad');
    await writeFile(editedSky, '# edited sky\n');

    const renamed = join(tmp, 'renamed.ifc');
    const model = await readFile(BUILDING_IFC, 'utf8');
    await writeFile(renamed, model.replace("'living room'", "'study'"));
    await expect(exportCommand([renamed, ...args])).rejects.toThrow(/new or empty directory/);
    expect((await readdir(grids)).sort()).toEqual(before);
    expect(await readFile(oldGrid)).toEqual(points);
    expect(await readFile(editedSky, 'utf8')).toBe('# edited sky\n');
  });
});
