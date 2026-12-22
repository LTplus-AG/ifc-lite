/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { siteContextCommand } from './site-context.js';

// The prebuilt-WASM PR build has no wasm-pack, so it cannot supply this file. Only a job that sets
// the variable may skip; anywhere else a missing file fails these tests (#14364).
const contextWasm = new URL('../../../tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url);
const skipContextWasm = process.env.IFC_LITE_ALLOW_MISSING_CONTEXT_WASM === '1' && !existsSync(contextWasm);

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('CLI --plan-corridor and --import-footprints --massing via real Rust WASM', () => {
  const frame = (zone: 34 | 35) => ({
    id: `EPSG:327${zone}`,
    qualification: `Southern UTM ${zone}S control`,
    geographic_bounds: zone === 34 ? [18.0, -34.5, 19.0, -33.5] : [24.0, -34.5, 25.0, -33.5],
    metric_bounds: [-100, -100, 200, 100],
  });
  const corridor = (zone: 34 | 35, partitions: object[]) => JSON.stringify({
    points: [[0, 0], [50, 0], [100, 0]],
    request: {
      frame: frame(zone), distance_range_m: [0, 100], half_width_m: 15, chord_error_m: 0.5, max_step_m: 50,
      max_evaluations: 1000, max_work_units: 1000, max_windows: 64, partitions,
    },
  });

  it.skipIf(skipContextWasm)('plans a southern-hemisphere corridor per frame and writes chainage receipts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-cli-corridor-'));
    dirs.push(dir);
    const reqPath = join(dir, 'corridor.json');
    const outPath = join(dir, 'plan.json');
    for (const zone of [34, 35] as const) {
      const frame_id = `EPSG:327${zone}`;
      await writeFile(reqPath, corridor(zone, [
        { source: `utm${zone}s-west`, frame_id, distance_range_m: [0, 50] },
        { source: `utm${zone}s-east`, frame_id, distance_range_m: [50, 100] },
      ]));
      await siteContextCommand(['--plan-corridor', reqPath, '--out', outPath, '--json']);
      const report = JSON.parse(await readFile(outPath, 'utf8'));
      expect(report.stop).toBe('complete');
      expect(report.plannedDistanceEndMetres).toBe(100);
      expect(report.plannedWindows).toBe(report.plan.windows.length);
      expect(report.receivedWindows).toBe(0);
      expect(report.coverage.complete).toBe(false);
      expect(report.coverage.receivedRanges).toEqual([]);
      expect(report.coverage.omittedRanges).toEqual([[0, 100]]);
      expect(report.plan.windows.every((w: { frame_id: string }) => w.frame_id === frame_id)).toBe(true);
    }
  });

  it.skipIf(skipContextWasm)('refuses to relabel one axis into a second frame (#14197)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-cli-corridor-'));
    dirs.push(dir);
    const reqPath = join(dir, 'corridor.json');
    const outPath = join(dir, 'plan.json');
    await writeFile(reqPath, corridor(34, [
      { source: 'utm34s', frame_id: 'EPSG:32734', distance_range_m: [0, 50] },
      { source: 'utm35s', frame_id: 'EPSG:32735', distance_range_m: [50, 100], frame: frame(35) },
    ]));
    let stderr = '';
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((text) => { stderr += text; return true; });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    try {
      await expect(siteContextCommand(['--plan-corridor', reqPath, '--out', outPath, '--json'])).rejects.toThrow('exit');
    } finally {
      write.mockRestore();
      exit.mockRestore();
    }
    expect(stderr).toContain('plan one request per frame');
    await expect(readFile(outPath)).rejects.toThrow(/ENOENT/);
  });

  it('imports footprints with opt-in estimated 3D massing via shared Rust extrusion', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-cli-massing-'));
    dirs.push(dir);
    const inPath = join(dir, 'footprints.json');
    const outPath = join(dir, 'massing.glb');
    await writeFile(inPath, JSON.stringify({
      version: '2.0',
      complete: true,
      diagnostics: [],
      metadata: {
        artifact_kind: 'context-footprint-intermediate-v1',
        horizontal_crs: 'OGC:CRS84',
        height_reference: 'unknown',
        massing: 'disabled',
        trusted_placement: false,
        attribution: 'Overture CLI massing test',
      },
      features: [{
        id: 'bldg-massing-1',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '0103000000', source_height: null, source_min_height: null },
        origin: [8.54, 47.37, 0],
        mesh: {
          positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'footprint', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [], lod: '0', semantic: null }],
        },
      }],
    }));

    await siteContextCommand(['--import-footprints', inPath, '--target-crs', 'EPSG:32632', '--massing', 'estimated', '--out', outPath, '--json']);
    const glb = await readFile(outPath);
    expect(glb.subarray(0, 4).toString('ascii')).toBe('glTF');
    expect(glb.byteLength).toBeGreaterThan(256);
  });
});
