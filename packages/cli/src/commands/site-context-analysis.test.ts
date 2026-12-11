/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { siteContextCommand } from './site-context.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-cli-site-analysis-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('CLI site-context analysis subcommands', () => {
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
    await expect(siteContextCommand(['--earthworks', badReq, '--out', badOut])).rejects.toBeInstanceOf(Exit);
    expect(await readFile(badOut, 'utf8')).toBe('keep');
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
