/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as context from '@ifc-lite/site-context';
import { siteContextCommand } from './site-context.js';

// Discussion #13091, W01: inspection stays offline and retains unknown declarations.
const document: context.SiteContextDocument = {
  crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2600000, 1200000, 0],
  layers: [{
    kind: 'terrain', complete: false, attribution: [{ datasetId: 'terrain-source', text: 'Terrain credit', licence: 'Unverified', termsUrl: 'https://example.invalid/terms', restrictions: [], termsVerifiedOn: null }],
    issues: [{ code: 'missing-terrain', severity: 'warning', message: 'Terrain not available' }],
    features: [{ id: 'terrain:missing', ifcType: 'IfcGeographicElement', name: 'Missing terrain',
      origin: [2600000, 1200000, 0], mesh: null, attributes: {}, provenance: {} }],
  }],
};
let dir: string;
let stdout: string;
let stderr: string;
class Exit extends Error {}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ifc-snapshot-inspect-'));
  stdout = ''; stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Exit(); });
});
afterEach(async () => { vi.restoreAllMocks(); await rm(dir, { recursive: true, force: true }); });

for (const version of [1, 2]) {
  it(`inspects schema ${version} through the command without fetching or writing`, async () => {
    const file = join(dir, 'context.glb');
    const bytes = version === 1 ? context.encodeSiteContextGlb(document)
      : await context.encodeContextSnapshotGlb(context.contextSnapshotFromSiteContext(document));
    await writeFile(file, bytes);
    const fetch = vi.fn(() => { throw new Error('inspection attempted network'); });
    const geodata = { get requestCount(): number { throw new Error('inspection constructed geodata'); } };
    // A getter proves the branch exits before using generation dependencies.
    await siteContextCommand(['--inspect', file, '--json'], { fetch, get geodata() { void geodata.requestCount; return undefined; } });
    const report = JSON.parse(stdout);
    expect(report.formatVersion).toBe(version);
    expect(report.viewerSupported).toBe(true);
    expect(report.frame.crs).toBe('EPSG:2056');
    expect(report.layers[0]).toMatchObject({ features: 1, vertices: 0, triangles: 0, complete: false });
    expect(report.layers[0].issues[0].message).toBe('Terrain not available');
    expect(report.attribution[0]).toMatchObject({ text: 'Terrain credit', termsVerifiedOn: null });
    expect(report.layers[0].coverage.status).not.toBe('complete');
    expect(report.sources.length).toBeGreaterThan(0);
    for (const source of report.sources) expect(Object.values(source.rights)).toEqual(Array(5).fill('unknown'));
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual(['context.glb']);
  });
}

it.each([
  ['model.ifc'], ['--out', 'result.glb'], ['--radius', '100'], ['--offline'], ['--cache-dir', 'cache'], ['--format', '2'],
])('refuses inspection conflicts before opening input: %s', async (...flags) => {
  await expect(siteContextCommand(['--inspect', join(dir, 'absent.glb'), ...flags])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('--inspect accepts only');
  expect(await readdir(dir)).toEqual([]);
});

it('rejects an invalid format before loading a model or accessing geodata', async () => {
  await expect(siteContextCommand(['missing.ifc', '--out', join(dir, 'result.glb'), '--format', '3'], {
    get geodata(): never { throw new Error('generation started'); },
  })).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('--format must be 1 or 2');
  expect(await readdir(dir)).toEqual([]);
});

it('reports malformed GLB and oversized local files as command errors', async () => {
  const file = join(dir, 'bad.glb');
  await writeFile(file, 'invalid GLB');
  await expect(siteContextCommand(['--inspect', file])).rejects.toBeInstanceOf(Exit);
  const handle = await open(file, 'w');
  try { await handle.truncate(128 * 1024 * 1024 + 1); } finally { await handle.close(); }
  await expect(siteContextCommand(['--inspect', file])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('128 MiB limit');
});

it('prints unknown frame values and declared restrictions in human inspection', async () => {
  const snapshot = context.contextSnapshotFromSiteContext(document);
  snapshot.frame.crs = null;
  snapshot.frame.verticalCrs = null;
  snapshot.sources[0].operation = { kind: 'unknown', description: 'The target is unlocated; no placement was established.', accuracyMetres: null };
  snapshot.sources[0].rights.export = 'deny';
  const file = join(dir, 'unlocated.glb');
  await writeFile(file, await context.encodeContextSnapshotGlb(snapshot));
  await siteContextCommand(['--inspect', file]);
  expect(stdout).toContain('schema 2');
  expect(stdout).toContain('"crs":null');
  expect(stdout).toContain('"export":"deny"');
  expect(stdout).toContain('"offline":"unknown"');
  expect(stdout).toContain('Terrain credit');
  expect(stdout).toContain('Terrain not available');
});
