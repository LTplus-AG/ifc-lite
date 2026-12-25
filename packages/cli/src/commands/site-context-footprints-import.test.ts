/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { decodeContextSnapshotGlb } from '@ifc-lite/site-context';
import { siteContextCommand } from './site-context.js';

let directory: string;
let stdout: string;
let stderr: string;
class Exit extends Error {}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'footprint-import-')); stdout = ''; stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Exit(stderr); });
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline import attempted network'));
});
afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

// #13091 invariant: importing a prepared footprint never creates measured heights.
function prepared(): string {
  return JSON.stringify({ version: '2.0', complete: true, diagnostics: [],
    metadata: { artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false },
    features: [{ id: 'source-footprint', object_type: 'Building', parents: [], children: [],
      attributes: { source_wkb_hex: '010300000000000000', source_height: 17.5, source_min_height: null }, origin: [8, 47, 0],
      mesh: { positions: [0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2], parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }] } }],
  });
}
it('runs the public CLI to produce an offline planar snapshot with original evidence and warnings', async () => {
  const input = join(directory, 'prepared.json'), output = join(directory, 'preview.glb');
  await writeFile(input, prepared());
  await siteContextCommand(['--import-footprints', input, '--target-crs', 'EPSG:32632', '--out', output, '--json']);
  const report = JSON.parse(stdout);
  expect(report).toMatchObject({ format: 'FootprintPreview', objects: 1, frame: { crs: 'EPSG:32632', verticalCrs: null } });
  expect(report.warnings.join(' ')).toContain('VISUALIZATION PLANE ONLY');
  const snapshot = await decodeContextSnapshotGlb(await readFile(output));
  expect(snapshot.sources[0].id).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(snapshot.layers[0].features[0].attributes).toMatchObject({ FootprintPreview: { Attributes: { source: { source_height: 17.5, source_min_height: null, source_wkb_hex: '010300000000000000' } } } });
  expect(snapshot.layers[0].features[0].mesh?.positions[3]).toBeGreaterThan(70);
  expect(snapshot.originHeight?.terrainHeight).toBeNull();
  expect(await readFile(input, 'utf8')).toBe(prepared());
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
it.each(['same', 'symlink', 'hardlink'])('refuses %s output aliases', async kind => {
  const input = join(directory, 'prepared.json'); let output = input;
  await writeFile(input, prepared());
  if (kind === 'symlink') { output = join(directory, 'alias'); await symlink(input, output); }
  if (kind === 'hardlink') { output = join(directory, 'alias'); await link(input, output); }
  await expect(siteContextCommand(['--import-footprints', input, '--target-crs', 'EPSG:32632', '--out', output])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('must not overwrite');
  expect(await readFile(input, 'utf8')).toBe(prepared());
});
it.each(['{}', 'invalid JSON'])('preserves existing output on invalid input %s', async bytes => {
  const input = join(directory, 'prepared.json'), output = join(directory, 'preview.glb');
  await writeFile(input, bytes); await writeFile(output, 'preserve');
  await expect(siteContextCommand(['--import-footprints', input, '--target-crs', 'EPSG:32632', '--out', output])).rejects.toBeInstanceOf(Exit);
  expect(await readFile(output, 'utf8')).toBe('preserve');
});
it('requires explicit target and refuses conflicting generation options', async () => {
  for (const flags of [[], ['--target-crs', 'EPSG:32632', '--offline'], ['--target-crs', 'EPSG:32632', '--radius', '10']]) {
    await expect(siteContextCommand(['--import-footprints', 'prepared.json', '--out', 'preview.glb', ...flags])).rejects.toBeInstanceOf(Exit);
  }
  expect(stderr).toContain('--import-footprints requires');
});

it('surfaces explicit warnings and an empty buildings layer when importing an empty footprint intermediate (#15131)', async () => {
  const input = join(directory, 'empty.json'), output = join(directory, 'empty.glb');
  await writeFile(input, JSON.stringify({
    version: '2.0', complete: true,
    diagnostics: [{ code: 'overture-buildings-empty', object_id: null, message: 'Overture lists no buildings in this area.' }],
    metadata: { artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false },
    features: [],
  }));
  await siteContextCommand(['--import-footprints', input, '--target-crs', 'EPSG:32632', '--out', output, '--json']);
  const report = JSON.parse(stdout) as { objects: number; warnings: string[] };
  expect(report.objects).toBe(0);
  expect(report.warnings.some(warning => warning.includes('Overture lists no buildings in this area.'))).toBe(true);
  const snapshot = await decodeContextSnapshotGlb(await readFile(output));
  expect(snapshot.layers).toHaveLength(1);
  expect(snapshot.layers[0].kind).toBe('buildings');
  expect(snapshot.layers[0].features).toEqual([]);
  expect(snapshot.layers[0].complete).toBe(false);
  expect(snapshot.layers[0].issues.some(issue => issue.code === 'overture-buildings-empty')).toBe(true);
});
