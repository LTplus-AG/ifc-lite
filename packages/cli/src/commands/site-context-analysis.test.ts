/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skipWithoutContextWasm } from '../../../tiles3d/test/context-wasm.js';
import { siteContextCommand } from './site-context.js';

const skipContextWasm = skipWithoutContextWasm();

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-site-analysis-'));
  tempDirs.push(dir);
  return dir;
}

/** Flat 100 m x 100 m ground at 100 m with a 10 m x 10 m pad at 98 m well inside it, slopes at 1:1. */
const SLOPED_PAD_REQUEST = {
  terrain: {
    origin: [0, 0, 100],
    positions: [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0],
    indices: [0, 1, 2, 0, 2, 3],
  },
  pads: [{
    id: 'pad-1',
    polygon_xy: [[45, 45], [55, 45], [55, 55], [45, 55], [45, 45]],
    target_elevation_m: 98,
    batter_slope_ratio: 1,
  }],
};
// Slopes: 40 m of edge with a 2 m x 2 m triangle, plus four corners in planes 30 degrees apart.
const SLOPE_CUT_M3 = 80 + 32 * Math.tan(Math.PI / 12);

function captureStdout(): string[] {
  const chunks: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  });
  return chunks;
}

/** Run the real entry point, since `main()` prints the errors a command does not handle itself. */
async function runMain(dir: string, ...args: string[]) {
  const entry = fileURLToPath(new URL('../index.ts', import.meta.url));
  const preload = createRequire(import.meta.url).resolve('tsx');
  // Same source-loading setup as out-flag-main.test.ts.
  const config = join(dir, 'tsconfig.json');
  await writeFile(config, JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }));
  return spawnSync(process.execPath, ['--import', preload, entry, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, TSX_TSCONFIG_PATH: config },
  });
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe.skipIf(skipContextWasm)('CLI site-context analysis subcommands', () => {
  it('runs --earthworks with LandXML output, --solar-shadow with ephemeris, and --certify-controls', async () => {
    const dir = await makeTempDir();
    const outChunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      outChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });

    // 1. Earthworks
    const ewReq = join(dir, 'ew-req.json');
    const ewOut = join(dir, 'ew-report.json');
    const ewXml = join(dir, 'graded.xml');
    await writeFile(ewReq, JSON.stringify({
      terrain: {
        origin: [0, 0, 100],
        positions: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0],
        indices: [0, 1, 2, 0, 2, 3],
      },
      pads: [{
        id: 'pad-1',
        polygon_xy: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
        target_elevation_m: 97,
      }],
    }));
    await siteContextCommand(['--earthworks', ewReq, '--out', ewOut, '--out-landxml', ewXml, '--json']);
    const ewSummary = JSON.parse(outChunks.join('')) as { totalCutVolumeM3: number; landxmlOutput: string };
    expect(ewSummary.totalCutVolumeM3).toBeCloseTo(300, 4);
    expect(await readFile(ewXml, 'utf8')).toContain('<LandXML');

    // #14219: writing the second output must not replace the first through an alias.
    const alias = join(dir, 'same-as-report.xml');
    await link(ewOut, alias);
    const original = await readFile(ewOut, 'utf8');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await expect(siteContextCommand(['--earthworks', ewReq, '--out', ewOut, '--out-landxml', alias])).rejects.toThrow('exit');
    expect(stderr.mock.calls.flat().join('')).toContain('--out-landxml must be distinct');
    expect(await readFile(ewOut, 'utf8')).toBe(original);
    exit.mockRestore();
    stderr.mockRestore();

    // 2. Solar-shadow with automatic ephemeris generation
    outChunks.length = 0;
    const solReq = join(dir, 'sol-req.json');
    const solOut = join(dir, 'sol-report.json');
    await writeFile(solReq, JSON.stringify({
      ephemeris: { date: '2026-06-21T12:00:00Z', latitude: 47.3769, longitude: 8.5417, step_minutes: 60 },
      meshes: [{
        id: 'tower',
        role: 'subject',
        positions: [-8, -20, 0, 8, -20, 0, 8, -4, 0, -8, -4, 0, -8, -20, 35, 8, -20, 35, 8, -4, 35, -8, -4, 35],
        indices: [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 4, 5, 6, 4, 6, 7],
      }],
      samples: [{ id: 's1', owner_id: 'neighbor-a', owner_role: 'neighbor', position: [0, 4, 5], normal: [0, -1, 0] }],
      max_allowed_neighbor_loss_hours: 0.5,
    }));
    await siteContextCommand(['--solar-shadow', solReq, '--out', solOut, '--json']);
    const solSummary = JSON.parse(outChunks.join('')) as { exceededThresholdOwners: string[] };
    expect(solSummary.exceededThresholdOwners).toContain('neighbor-a');

    // 3. Certify-controls
    outChunks.length = 0;
    const certReq = join(dir, 'cert-req.json');
    const certOut = join(dir, 'receipt.json');
    await writeFile(certReq, JSON.stringify({
      horizontal_crs: 'EPSG:2056',
      vertical_crs: 'EPSG:5728',
      horizontal_tolerance_m: 0.05,
      vertical_tolerance_m: 0.05,
      grid_digests: ['a'.repeat(64)],
      controls: [{ id: 'CP-1', expected_xyz_m: [100, 200, 400], observed_xyz_m: [100.01, 200.01, 400.02] }],
    }));
    await siteContextCommand(['--certify-controls', certReq, '--out', certOut, '--json']);
    const certSummary = JSON.parse(outChunks.join('')) as { passed: boolean; receiptSha256: string };
    expect(certSummary.passed).toBe(true);
    expect(certSummary.receiptSha256).toHaveLength(64);
  });

  it('sets process.exitCode = 1 when --certify-controls fails tolerance, and refuses input clobbering or invalid JSON', async () => {
    const dir = await makeTempDir();
    const outChunks: string[] = [];
    let stderr = '';
    class Exit extends Error {}
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      outChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Exit(stderr); });

    // Failing certification writes receipt AND marks non-zero exitCode.
    const failReq = join(dir, 'cert-fail.json');
    const failOut = join(dir, 'cert-fail-out.json');
    await writeFile(failReq, JSON.stringify({
      horizontal_crs: 'EPSG:2056',
      vertical_crs: 'EPSG:5728',
      horizontal_tolerance_m: 0.01,
      vertical_tolerance_m: 0.01,
      grid_digests: ['b'.repeat(64)],
      controls: [{ id: 'CP-FAIL', expected_xyz_m: [100, 200, 400], observed_xyz_m: [100.5, 200, 400] }],
    }));
    await siteContextCommand(['--certify-controls', failReq, '--out', failOut, '--json']);
    const failSummary = JSON.parse(outChunks.join('')) as { passed: boolean };
    expect(failSummary.passed).toBe(false);
    expect(process.exitCode).toBe(1);
    const written = JSON.parse(await readFile(failOut, 'utf8')) as { passed: boolean };
    expect(written.passed).toBe(false);

    // Refuses clobbering input with --out === input.
    await expect(siteContextCommand(['--certify-controls', failReq, '--out', failReq])).rejects.toBeInstanceOf(Exit);
    expect(stderr).toContain('must not overwrite');

    // Refuses malformed JSON shape without clobbering output.
    const badReq = join(dir, 'bad.json');
    const badOut = join(dir, 'bad-out.json');
    await writeFile(badReq, JSON.stringify({ not_valid: true }));
    await writeFile(badOut, 'keep');
    await expect(siteContextCommand(['--solar-shadow', badReq, '--out', badOut])).rejects.toBeInstanceOf(Exit);
    expect(await readFile(badOut, 'utf8')).toBe('keep');
    await expect(siteContextCommand(['--earthworks', badReq, '--out', badOut])).rejects.toBeInstanceOf(Exit);
    expect(await readFile(badOut, 'utf8')).toBe('keep');
  });

  it.each([
    {
      flag: '--earthworks',
      reason: /not completely on the terrain/,
      request: { ...SLOPED_PAD_REQUEST, pads: [{ ...SLOPED_PAD_REQUEST.pads[0], polygon_xy: [[95, 45], [105, 45], [105, 55], [95, 55], [95, 45]] }] },
    },
    { flag: '--solar-shadow', reason: /requires 1\.\.50000 sample points/, request: { meshes: [], samples: [] } },
    {
      flag: '--certify-controls',
      reason: /requires 1\.\.10000 control points/,
      request: { horizontal_crs: 'EPSG:2056', vertical_crs: 'EPSG:5728', horizontal_tolerance_m: 0.05, vertical_tolerance_m: 0.05, grid_digests: [], controls: [] },
    },
  ])('prints why the core refused a $flag request (#14219)', async ({ flag, reason, request }) => {
    const dir = await makeTempDir();
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    await writeFile(input, JSON.stringify(request));
    const result = await runMain(dir, 'site-context', flag, input, '--out', output);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(reason);
    expect(result.stderr).not.toContain('undefined');
    expect(existsSync(output)).toBe(false);
  }, 90_000);

  it('names --out-landxml when that path would overwrite the input (#14219)', async () => {
    const dir = await makeTempDir();
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    const text = JSON.stringify(SLOPED_PAD_REQUEST);
    await writeFile(input, text);
    const alias = join(dir, 'alias.xml');
    await link(input, alias);
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    for (const landxml of [input, alias]) {
      stderr = '';
      await expect(siteContextCommand(['--earthworks', input, '--out', output, '--out-landxml', landxml])).rejects.toThrow('exit');
      expect(stderr).toContain('--out-landxml must not overwrite the import input');
    }
    expect(await readFile(input, 'utf8')).toBe(text);
    expect(existsSync(output)).toBe(false);
  });

  it('refuses an include_landxml that is not true or false (#14219)', async () => {
    const dir = await makeTempDir();
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    const landxml = join(dir, 'graded.xml');
    await writeFile(input, JSON.stringify({ ...SLOPED_PAD_REQUEST, include_landxml: 'false' }));
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    for (const more of [[], ['--out-landxml', landxml]]) {
      stderr = '';
      await expect(siteContextCommand(['--earthworks', input, '--out', output, ...more])).rejects.toThrow('exit');
      expect(stderr).toContain('include_landxml must be true or false');
    }
    expect(existsSync(output)).toBe(false);
    expect(existsSync(landxml)).toBe(false);
  });

  it('dates the LandXML file and leaves its text out of the report (#14219)', async () => {
    const dir = await makeTempDir();
    captureStdout();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-04T05:06:07.890Z') });
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    const landxml = join(dir, 'graded.xml');

    // The report never repeats the text next to --out-landxml, even if the request asks for it.
    for (const include_landxml of [undefined, true]) {
      await writeFile(input, JSON.stringify({ ...SLOPED_PAD_REQUEST, include_landxml }));
      await siteContextCommand(['--earthworks', input, '--out', output, '--out-landxml', landxml]);
      const xml = await readFile(landxml, 'utf8');
      expect(xml).toContain('date="2026-03-04"');
      expect(xml).toContain('time="05:06:07"');
      const report = await readFile(output, 'utf8');
      expect(report).not.toContain('<LandXML');
      expect(JSON.parse(report)).toMatchObject({ landxml_surface: null });
    }

    // Without --out-landxml the request's own flag keeps the text in the report, also dated.
    await writeFile(input, JSON.stringify({ ...SLOPED_PAD_REQUEST, include_landxml: true }));
    await siteContextCommand(['--earthworks', input, '--out', output]);
    const inline = JSON.parse(await readFile(output, 'utf8')) as { landxml_surface: string };
    expect(inline.landxml_surface).toContain('date="2026-03-04"');

    // A date and time in the request win over the clock.
    await writeFile(input, JSON.stringify({ ...SLOPED_PAD_REQUEST, landxml_date: '2025-11-12', landxml_time: '13:14:15' }));
    await siteContextCommand(['--earthworks', input, '--out', output, '--out-landxml', landxml]);
    const own = await readFile(landxml, 'utf8');
    expect(own).toContain('date="2025-11-12"');
    expect(own).toContain('time="13:14:15"');
  });

  it('reports the slope volumes apart from the pad volumes (#14219)', async () => {
    const dir = await makeTempDir();
    const outChunks = captureStdout();
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    await writeFile(input, JSON.stringify(SLOPED_PAD_REQUEST));

    await siteContextCommand(['--earthworks', input, '--out', output, '--json']);
    const summary = JSON.parse(outChunks.join('')) as Record<string, number>;
    expect(summary.totalCutVolumeM3).toBeCloseTo(200, 4);
    expect(summary.totalFillVolumeM3).toBeCloseTo(0, 4);
    expect(summary.totalNetVolumeM3).toBeCloseTo(200, 4);
    expect(summary.totalBatterCutVolumeM3).toBeCloseTo(SLOPE_CUT_M3, 4);
    expect(summary.totalBatterFillVolumeM3).toBeCloseTo(0, 4);

    outChunks.length = 0;
    await siteContextCommand(['--earthworks', input, '--out', output]);
    const text = outChunks.join('');
    expect(text).toContain('pads only cut=200.00 m³ fill=0.00 m³ net=200.00 m³ (1 pads)');
    expect(text).toContain('slopes around them cut=88.57 m³ fill=0.00 m³');
    expect(text.trimEnd().split('\n')).toHaveLength(1);
  });

  it('says where a pad has no slope and where one runs far out (#14219)', async () => {
    const dir = await makeTempDir();
    const outChunks = captureStdout();
    const input = join(dir, 'request.json');
    const output = join(dir, 'report.json');
    const [sloped] = SLOPED_PAD_REQUEST.pads;
    const beside = { id: 'pad-2', polygon_xy: [[55, 45], [65, 45], [65, 55], [55, 55], [55, 45]], target_elevation_m: 98 };
    await writeFile(input, JSON.stringify({ ...SLOPED_PAD_REQUEST, pads: [sloped, beside] }));
    await siteContextCommand(['--earthworks', input, '--out', output]);
    expect(outChunks.join('')).toContain('\n  pad pad-1: no slope fits at 2 of its corners, the ground stands vertical there\n');

    // A corner that points up a hill of 1 in 4, with slopes of 1 in 3.
    outChunks.length = 0;
    const half = Math.sqrt(50);
    const ring = [[300, 300 - half], [300 + half, 300], [300, 300 + half], [300 - half, 300], [300, 300 - half]];
    await writeFile(input, JSON.stringify({
      terrain: { origin: [0, 0, 0], positions: [0, 0, 0, 600, 0, 150, 600, 600, 150, 0, 600, 0], indices: [0, 1, 2, 0, 2, 3] },
      pads: [{ id: 'hill', polygon_xy: ring, target_elevation_m: 75, batter_slope_ratio: 3 }],
    }));
    await siteContextCommand(['--earthworks', input, '--out', output]);
    expect(outChunks.join('')).toContain('\n  pad hill: slopes reach 24.56 m around a corner, 11.29 m along the edges\n');
  });

  it('bounds --solar-shadow polar-day ephemeris intervals to 24.0 hours (#13897, #13899)', async () => {
    const dir = await makeTempDir();
    const outChunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      outChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });

    const reqHalfHour = join(dir, 'polar-30m.json');
    const outHalfHour = join(dir, 'polar-30m-out.json');
    await writeFile(reqHalfHour, JSON.stringify({
      ephemeris: { date: '2026-06-21T00:00:00Z', latitude: 78, longitude: 15, step_minutes: 30 },
      meshes: [],
      samples: [{ id: 'roof', owner_id: 'polar-1', owner_role: 'neighbor', position: [0, 0, 10], normal: [0, 0, 1] }],
    }));
    await siteContextCommand(['--solar-shadow', reqHalfHour, '--out', outHalfHour, '--json']);
    const halfSummary = JSON.parse(outChunks.join('')) as { totalSunSteps: number; totalPossibleHours: number };
    expect(halfSummary.totalSunSteps).toBe(48);
    expect(halfSummary.totalPossibleHours).toBeCloseTo(24.0, 6);

    outChunks.length = 0;
    const reqFiftyMin = join(dir, 'polar-50m.json');
    const outFiftyMin = join(dir, 'polar-50m-out.json');
    await writeFile(reqFiftyMin, JSON.stringify({
      ephemeris: { date: '2026-06-21T00:00:00Z', latitude: 78, longitude: 15, step_minutes: 50 },
      meshes: [],
      samples: [{ id: 'roof', owner_id: 'polar-1', owner_role: 'neighbor', position: [0, 0, 10], normal: [0, 0, 1] }],
    }));
    await siteContextCommand(['--solar-shadow', reqFiftyMin, '--out', outFiftyMin, '--json']);
    const fiftySummary = JSON.parse(outChunks.join('')) as { totalSunSteps: number; totalPossibleHours: number };
    expect(fiftySummary.totalSunSteps).toBe(29);
    expect(fiftySummary.totalPossibleHours).toBeCloseTo(24.0, 6);
  });
});
