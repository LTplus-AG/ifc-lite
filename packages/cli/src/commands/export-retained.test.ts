// SPDX-License-Identifier: MPL-2.0
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, open, readFile, realpath, rm, stat, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { exportCommand, exportFilePath } from './export.js';
import { exportKernel, retainedArtifacts as artifacts, writeArtifact } from './export-retained.js';
import { requireRetainedNode, validateEngine, type RetainedEngine } from '../retained/engine.js';
import { runRetained } from '../retained/run.js';
import { retainedReport, reportJson } from '../retained/report.js';
import { ARTIFACT_CHUNK_CHARS, partVolume, productVolume, worldPoints } from '../retained/obj.js';
import { buildHelp, buildCommandHelp } from '../help.js';
import type { RetainedShapeProduct } from '../../../wasm/pkg-retained/ifc-lite.js';

const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString();
const retainedArtifacts = (...args: Parameters<typeof artifacts>) => {
  const { obj, report, json } = artifacts(...args);
  return { obj: text(obj), report, json: text(json) };
};
const readSlice = async (path: string, from: number) => {
  const file = await open(path, 'r');
  try { return (await file.read({ position: from, length: 4096, buffer: Buffer.alloc(4096) })); } finally { await file.close(); }
};
const sliceText = ({ buffer, bytesRead }: { buffer: Buffer; bytesRead: number }) => buffer.subarray(0, bytesRead).toString();
const dirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const engine: RetainedEngine = { directory: '/unused', url: new URL('file:///unused/'), sdk: 'protocol-test', capabilities: null, manifestSha256: '0'.repeat(64) };
const shape: RetainedShapeProduct = { status: 'published', cuts: 0, consumedParts: 0, expressId: 27, ifcType: 'IfcBuildingElementProxy', marker: 'PresentationObligationsUnmet', obligationsUnmet: ['IfcAppearance'],
  parts: [{ positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2),
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1), curved: false }] };

it('#7955 M11-I reports instance candidates while every OBJ occurrence stays baked', () => {
  const key = '1'.repeat(64);
  const products = Array.from({ length: 64 }, (_, expressId) => ({ ...shape, expressId, instanceKey: key }));
  const grouped = retainedArtifacts(engine, 8, products, () => null);
  const flat = retainedArtifacts(engine, 8, products.map(({ instanceKey: _key, ...p }) => p), () => null);
  expect(grouped.obj).toBe(flat.obj);
  expect(grouped.report.products).toHaveLength(64);
  for (const product of grouped.report.products) expect(product).toHaveProperty('instanceGroup', { templateProductId: 0, key });
  const below = retainedReport(engine, 8, products.slice(0, 7), () => null);
  for (const product of below.products) expect(product).not.toHaveProperty('instanceGroup');
});

it.each([3, 11])('#7955 PR #8299 groups at the engine-provided threshold %i', threshold => {
  const key = '2'.repeat(64);
  const products = Array.from({ length: threshold + 1 }, (_, expressId) => ({ ...shape, expressId, instanceKey: key }));
  for (const count of [threshold - 1, threshold, threshold + 1]) {
    const report = retainedReport(engine, threshold, products.slice(0, count), () => null);
    for (const product of report.products) {
      if (count < threshold) expect(product).not.toHaveProperty('instanceGroup');
      else expect(product).toHaveProperty('instanceGroup', { templateProductId: 0, key });
    }
  }
});

it('#7955 validates kernel arguments before touching input or output', async () => {
  vi.stubEnv('IFCLITE_RETAINED_ENGINE', undefined);
  const dir = await mkdtemp(join(tmpdir(), 'retained-fatal-')); dirs.push(dir);
  for (const flags of [['--kernel', 'other'], ['--kernel'], ['--kernel', 'retained', '--format', 'obj'], ['--kernel', 'retained', '--format', 'csv'],
    ['--kernel', 'retained', '--format', 'obj', '--retained-engine', join(dir, 'missing')],
    ['--retained-engine', dir], ['--retained-report']]) {
    await expect(exportCommand([join(dir, 'missing.ifc'), ...flags, '--out', join(dir, 'out.obj')])).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  }
  expect(await exportKernel([], 'obj')).toBeUndefined();
  expect(await exportKernel(['--kernel', 'exact'], 'obj')).toBeUndefined();
  expect(() => requireRetainedNode('20.5.1')).toThrow(/20.6/);
  expect(() => requireRetainedNode('20.6.0')).not.toThrow();
});

it('#7955 zero publication and a corrupt later part never produce artifacts', () => {
  expect(() => retainedArtifacts(engine, 8, [], () => null)).toThrow(/0 products/);
  expect(() => retainedArtifacts(engine, 8, [{ status: 'refused', expressId: 27, ifcType: shape.ifcType, code: 'incomplete' }], () => null)).toThrow(/0 products/);
  expect(() => retainedArtifacts(engine, 8, [{ ...shape, parts: [...shape.parts, { ...shape.parts[0], indices: Uint32Array.of(999, 1, 2) }] }], () => null)).toThrow(/partial product/);
});

it('#7955 shape-only OBJ transforms world f64 points to Y-up and keeps refusal origins', () => {
  const refusal = { status: 'refused' as const, expressId: 80, ifcType: shape.ifcType, code: 'material_layer_strategy' as const,
    origin: { site: 'product', entity: 80, cause: 'material' } };
  const { obj, report, json } = retainedArtifacts(engine, 8, [refusal, shape], id => `guid-${id}`);
  expect(obj).toContain('# PresentationObligationsUnmet');
  expect(obj).toContain('v 10.000000 30.000000 -20.000000');
  expect(obj).toContain('f 1 2 3');
  expect(obj).not.toContain('_80');
  expect(report.summary).toEqual({ layeredProducts: 0, bands: 0, candidates: 2, published: 1, coverage: 0.5, byCode: { material_layer_strategy: 1 } });
  expect(report.products.map(p => p.id)).toEqual([27, 80]);
  expect(report.products[1]).toMatchObject({ globalId: 'guid-80', code: refusal.code, origin: refusal.origin });
  expect(report.products[1]).not.toHaveProperty('parts');
  expect(json).toBe(text(reportJson(retainedReport(engine, 8, [shape, refusal], id => `guid-${id}`))));
  expect(buildHelp('test')).not.toContain('--kernel');
  expect(buildCommandHelp('test', 'export')).toContain('--retained-engine');
});

it('#7955 bad manifest hashes are fatal before engine imports or output writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'retained-digest-')); dirs.push(dir);
  // validateEngine canonicalises; macOS tmpdir() sits under the /var -> /private/var symlink.
  const canonicalDir = await realpath(dir);
  const paths = ['pkg-retained/ifc-lite.js', 'pkg-retained/ifc-lite_bg.wasm', 'pkg-retained/package.json',
    'smlib/node/client.mjs', 'smlib/node/worker.mjs', 'smlib/node/hooks.mjs', 'smlib/worker.mjs', 'smlib/module.mjs',
    'smlib/sweep.mjs', 'smlib/sweep-contract.mjs', 'smlib/contract.mjs',
    'smlib/ifclite_smlib_browser.mjs', 'smlib/ifclite_smlib_browser.wasm', 'LICENSES/SMLib/LICENSE',
    'LICENSES/SMLib/THIRD_PARTY_NOTICES.md', 'LICENSES/ifc-lite/LICENSE', 'THIRD_PARTY_NOTICES.txt'];
  const content = 'must never execute';
  const assets = [];
  for (const path of paths) {
    const value = path === 'pkg-retained/ifc-lite.js'
      ? 'not valid JavaScript; inventory validation must not execute this'
      : path === 'pkg-retained/package.json' ? '{"type":"module"}'
      : path === 'smlib/node/hooks.mjs' ? 'export {};' : content;
    await mkdir(join(dir, path, '..'), { recursive: true }); await writeFile(join(dir, path), value);
    assets.push({ path, bytes: value.length, sha256: createHash('sha256').update(value).digest('hex') });
  }
  await writeFile(join(dir, 'engine-manifest.json'), JSON.stringify({ format: 'ifc-lite.retained-engine/1', sdk: { revision: '0'.repeat(40) }, capabilities: null, assets }));
  // PR #8299: dev/preview servers validate inert assets without executing engine code.
  expect((await validateEngine(dir)).directory).toBe(canonicalDir);
  // Refs #7955: an internally consistent inventory still requires the root notice.
  const manifestBytes = await readFile(join(dir, 'engine-manifest.json'));
  const withoutNotice = JSON.parse(manifestBytes.toString());
  withoutNotice.assets = assets.filter(asset => asset.path !== 'THIRD_PARTY_NOTICES.txt');
  await rm(join(dir, 'THIRD_PARTY_NOTICES.txt'));
  await writeFile(join(dir, 'engine-manifest.json'), JSON.stringify(withoutNotice));
  await expect(validateEngine(dir)).rejects.toThrow(/inventory is incomplete \(missing: THIRD_PARTY_NOTICES\.txt\); re-stage the engine/);
  await writeFile(join(dir, 'THIRD_PARTY_NOTICES.txt'), content);
  await writeFile(join(dir, 'engine-manifest.json'), manifestBytes);
  vi.stubEnv('IFCLITE_RETAINED_ENGINE', dir);
  expect((await exportKernel(['--kernel', 'retained'], 'obj'))?.directory).toBe(canonicalDir);
  await writeFile(join(dir, paths[0]), 'tampered');
  await expect(exportCommand(['missing.ifc', '--format', 'obj', '--kernel', 'retained', '--retained-engine', dir,
    '--out', join(dir, 'out.obj'), '--retained-report', join(dir, 'report.json')])).rejects.toThrow(/hash mismatch/);
  await expect(readFile(join(dir, 'out.obj'))).rejects.toThrow();
  await expect(readFile(join(dir, 'report.json'))).rejects.toThrow();
});

it('#7955 PR #8299 rejects stale engine exports only when running the engine', async () => {
  // Refs #7955: an engine staged before the threshold export names the re-stage remedy.
  const stale = await mkdtemp(join(tmpdir(), 'retained-stale-')); dirs.push(stale);
  for (const path of ['pkg-retained/ifc-lite.js', 'pkg-retained/ifc-lite_bg.wasm', 'pkg-retained/package.json', 'smlib/node/hooks.mjs']) {
    const value = path === 'pkg-retained/ifc-lite.js' ? 'export default async function init() {}'
      : path === 'pkg-retained/package.json' ? '{"type":"module"}'
      : path === 'smlib/node/hooks.mjs' ? 'export {};' : 'unused';
    await mkdir(join(stale, path, '..'), { recursive: true }); await writeFile(join(stale, path), value);
  }
  await expect(runRetained({ ...engine, url: pathToFileURL(`${stale}/`) }, new Uint8Array())).rejects.toThrow(
    'Retained engine predates the instancing threshold export; re-stage the engine with the current scripts/stage-cli-retained-engine.mjs');
});

it('#7955 OBJ uses Rust fixed-six formatting, including exact ties and signed zero', () => {
  const part = { ...shape.parts[0], positions: Float64Array.of(1 / 128, 0, -1 / 128, 1, 0, 0, 0, 1, 0),
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) };
  const { obj } = retainedArtifacts(engine, 8, [{ ...shape, parts: [part] }], () => null);
  expect(obj).toContain('v 0.007812 -0.007812 -0.000000');
});

it('reads the input path after value-taking flags', () => {
  expect(exportFilePath(['--kernel', 'retained', '--retained-engine', '/engine', 'model.ifc', '--format', 'obj']))
    .toBe('model.ifc');
  expect(exportFilePath(['--format', 'obj', 'model.ifc'])).toBe('model.ifc');
  expect(exportFilePath(['model.ifc', '--format', 'csv'])).toBe('model.ifc');
  expect(exportFilePath(['--format', 'obj'])).toBeUndefined();
});


it('#7955 M11-0 report emits optional channels and OBJ indexes per-corner normals across parts', () => {
  const part = { ...shape.parts[0], normals: Float64Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    color: [1, 0, 0, 1] as [number, number, number, number], materialName: 'surface', geometryItemId: 13,
    faces: { table: ['#13:cap(end)'], triangles: Uint32Array.of(0) } };
  const { obj, report } = retainedArtifacts(engine, 8, [{ ...shape, parts: [part, shape.parts[0], part],
    instanceKey: 'a'.repeat(64) }], () => null);
  expect(report.format).toBe('ifc-lite.retained-report/1');
  expect(obj).toContain('vn 0.000000 1.000000 -0.000000');
  expect(obj).toContain('f 1//1 2//2 3//3');
  expect(obj).toContain('f 4 5 6');
  expect(obj).toContain('f 7//4 8//5 9//6');
  const channels = { color: [1, 0, 0, 1], materialName: 'surface', geometryItemId: 13,
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], faces: [{ key: '#13:cap(end)', triangles: 1, areaM2: 0.5 }] };
  const parts = (report.products[0] as unknown as { parts: Record<string, unknown>[] }).parts;
  expect(parts).toHaveLength(3);
  expect(parts[0]).toMatchObject(channels);
  expect(parts[2]).toMatchObject(channels);
  for (const key of ['color', 'materialName', 'geometryItemId', 'materialId', 'normals', 'faces']) {
    expect(parts[1]).not.toHaveProperty(key);
  }
  expect(report.products[0]).not.toHaveProperty('instanceGroup');
  expect(() => retainedArtifacts(engine, 8, [{ ...shape, parts: [{ ...part, normals: Float64Array.of(0, 0, 1) }] }], () => null)).toThrow(/corner normals/);
  const signed = retainedArtifacts(engine, 8, [{ ...shape, parts: [{ ...part, normals: Float64Array.of(-0, -0, 1, 0, -0, 1, -0, 0, 1) }] }], () => null);
  const written = (signed.report.products[0] as unknown as { parts: { normals: number[] }[] }).parts[0].normals;
  // JSON has no -0: a written -0 would not round-trip. Removing the `v + 0` canonicalisation fails here.
  expect(written.some(v => Object.is(v, -0))).toBe(false);
});

it('#7955 M4 OBJ labels bands and reports their closed volumes', () => {
  // A single open triangle has zero divergence volume at its own origin;
  // the retained volume certificate must survive export of the open band.
  const band = { ...shape.parts[0], layer: { index: 1, materialId: 20 }, cappedVolumeM3: 5.4 };
  const { obj, report } = retainedArtifacts(engine, 8, [{ ...shape, parts: [band] }], () => null);
  expect(obj).toContain('# layer 1 material #20\nf 1 2 3');
  expect(report.summary).toMatchObject({ layeredProducts: 1, bands: 1 });
  expect(report.products[0]).toMatchObject({ parts: [{ layer: { index: 1, materialId: 20 }, volumeM3: 5.4 }] });
  expect(() => retainedArtifacts(engine, 8, [{ ...shape, parts: [{ ...band, cappedVolumeM3: undefined }] }], () => null)).toThrow(/closed band volume/);
});

it('#7955 M4 open parts measure the closed assembly with a common origin', () => {
  // Unit tetrahedron: det(eX,eY,eZ)/6 = 1/6. Partition its outer skin into
  // two open meshes with different first vertices; neither has its own volume.
  const first = { ...shape.parts[0], layer: { index: 0, materialId: 16 }, cappedVolumeM3: 1 / 12,
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1), indices: Uint32Array.of(0, 2, 1, 0, 1, 3) };
  const second = { ...first, layer: { index: 1, materialId: 20 },
    positions: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0), indices: Uint32Array.of(3, 2, 1, 0, 1, 2) };
  const report = retainedReport(engine, 8, [{ ...shape, parts: [first, second] }], () => null);
  expect(report.products[0]).toMatchObject({ volumeM3: expect.closeTo(1 / 6, 14) });
});

it('#7955 M4 phase samples do not change the reproducible CLI report', () => {
  const first = retainedReport(engine, 8, [{ ...shape, bandMs: 1, capMs: 2, maxSnapMetres: 1e-7 }], () => null);
  const second = retainedReport(engine, 8, [{ ...shape, bandMs: 5, capMs: 9, maxSnapMetres: 2e-7 }], () => null);
  expect(text(reportJson(first))).toBe(text(reportJson(second)));
  expect(first.products[0]).not.toHaveProperty('bandMs');
  expect(first.products[0]).not.toHaveProperty('capMs');
  expect(first.products[0]).not.toHaveProperty('maxSnapMetres');
});

// #7955 M11-Z: consumers enforce the marker/obligation contract for both states.
it('M11-Z accepts final products in OBJ and the stable report, retaining shape-only behavior', () => {
  const final: RetainedShapeProduct = { ...shape, marker: 'final', obligationsUnmet: [] };
  const result = retainedArtifacts(engine, 8, [final], () => null);
  expect(result.obj).toContain('# retained final\n# final\n');
  expect(result.obj).not.toContain('obligations unmet');
  expect(result.report.products[0]).toMatchObject({ marker: 'final', obligationsUnmet: [] });
  const mixed = retainedArtifacts(engine, 8, [final, { ...shape, expressId: 28 }], () => null);
  expect(mixed.obj).toContain('# PresentationObligationsUnmet');
  expect(mixed.report.products[1]).toMatchObject({ marker: 'PresentationObligationsUnmet', obligationsUnmet: ['IfcAppearance'] });
  expect(() => retainedArtifacts(engine, 8, [{ ...final, marker: 'PresentationObligationsUnmet' }], () => null)).toThrow(/Invalid retained publication/);
  expect(() => retainedArtifacts(engine, 8, [{ ...shape, marker: 'final' }], () => null)).toThrow(/Invalid retained publication/);
});

// #7955 Holter: 54,536 published products make a >1 GB OBJ and report. Each exceeded V8's
// string limit in one join/stringify, so the export failed after its whole run. The long
// IFC type name reaches that size cheaply; nothing else here depends on it.
it('#7955 writes artifacts larger than the maximum string length byte for byte', async () => {
  const limit = (await import('node:buffer')).constants.MAX_STRING_LENGTH;
  const typeChars = 4 << 20, count = Math.ceil(limit / typeChars) + 1;
  const ifcType = `Ifc${'A'.repeat(typeChars)}`;
  const products = Array.from({ length: count }, (_, expressId) => ({ ...shape, expressId, ifcType }));
  const { obj, json } = artifacts(engine, 8, products, () => null);
  const size = (chunks: Buffer[]) => chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  expect(size(obj)).toBeGreaterThan(limit);
  expect(size(json)).toBeGreaterThan(limit);
  const dir = await mkdtemp(join(tmpdir(), 'retained-artifact-'));
  dirs.push(dir);
  await writeArtifact(json, join(dir, 'report.json'));
  await writeArtifact(obj, join(dir, 'model.obj'));
  expect((await stat(join(dir, 'report.json'))).size).toBe(size(json));
  expect((await stat(join(dir, 'model.obj'))).size).toBe(size(obj));
  const objTail = sliceText(await readSlice(join(dir, 'model.obj'), size(obj) - 64));
  expect(objTail.endsWith(`f ${count * 3 - 2} ${count * 3 - 1} ${count * 3}\n`)).toBe(true);
  const reportTail = sliceText(await readSlice(join(dir, 'report.json'), size(json) - 2));
  expect(reportTail).toBe('}\n');
}, 120_000);

it('#7955 the chunked report equals one JSON.stringify, split or not', () => {
  const products = [{ ...shape, expressId: 27 }, { ...shape, expressId: 28 }];
  const report = retainedReport(engine, 8, products, () => null);
  const whole = text(reportJson(report));
  expect(JSON.parse(whole).products).toHaveLength(2);
  const sortedStringify = JSON.stringify(report, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value, 2);
  expect(whole).toBe(`${sortedStringify}\n`);
  const empty = retainedReport(engine, 8, [], () => null);
  expect(JSON.parse(text(reportJson(empty))).products).toEqual([]);
  // A chunk boundary falls between lines and never reorders them.
  const large = Array.from({ length: 3 }, (_, expressId) => ({ ...shape, expressId, ifcType: `Ifc${'B'.repeat(ARTIFACT_CHUNK_CHARS)}` }));
  const { obj } = artifacts(engine, 8, large, () => null);
  expect(obj.length).toBeGreaterThan(1);
  expect(text(obj).split('\n').filter(line => line.startsWith('o ')).map(line => line.slice(line.lastIndexOf('_') + 1))).toEqual(['0', '1', '2']);
});

// #16171. Omitting or reversing a face through the origin does not change
// the tetrahedron sum. A plausible number alone cannot certify the surface.
const tetra = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
const inward = [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2];
function shell(indices: number[], second?: number[]) {
  const vertices = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  const extra = second ? vertices.map((x, i) => i % 3 === 0 ? x + 3 : x) : [];
  return { ...shape.parts[0], positions: Float64Array.from([...vertices, ...extra]),
    indices: Uint32Array.from([...indices, ...(second ?? []).map(i => i + 4)]) };
}

it.each([
  ['missing face', shell(tetra.slice(3))],
  ['one reversed face', shell([0, 1, 2, ...tetra.slice(3)])],
  ['inward shell', shell(inward)],
  ['paired edges used twice', shell([...tetra, ...tetra])],
  ['one inward component', shell(tetra, inward)],
] as const)('#16171 retained OBJ remains available but reports null for a %s', (_, invalid) => {
  const validPart = shell(tetra);
  const { obj, json } = retainedArtifacts(engine, 8, [{ ...shape, parts: [validPart, invalid] }], () => null);
  const objLines = obj.split('\n');
  const vLines = objLines.filter(line => line.startsWith('v '));
  const fLines = objLines.filter(line => line.startsWith('f '));
  const validVerts = validPart.positions.length / 3;
  const validFaces = validPart.indices.length / 3;
  expect(vLines).toHaveLength(validVerts + invalid.positions.length / 3);
  expect(fLines).toHaveLength(validFaces + invalid.indices.length / 3);
  expect(fLines.slice(validFaces).every(line =>
    line.slice(2).split(' ').every(tok => Number(tok.split('/')[0]) > validVerts)
  )).toBe(true);
  expect(JSON.parse(json).products[0]).toMatchObject({
    status: 'published', volumeM3: null,
    parts: [{ volumeM3: expect.closeTo(1 / 6, 14) }, { volumeM3: null }],
  });
});

it('#16171 retained volume rejects open, non-manifold, degenerate, coplanar, reflected and pinched shells', () => {
  // Single open triangle (the default shape fixture).
  expect(retainedReport(engine, 8, [shape], () => null).products[0]).toMatchObject({
    volumeM3: null, parts: [{ volumeM3: null }],
  });
  // Two outward tetrahedra sharing edge (0, 1): every edge is paired, but (0, 1) has multiplicity [2, 2].
  const nonManifoldEdge = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1),
    indices: Uint32Array.of(...tetra, 0, 4, 1, 0, 1, 5, 0, 5, 4, 1, 4, 5),
  };
  // Single edge-connected component with a non-manifold pinch vertex: cube with opposite corners
  // moved to (0.5, 0.5, 0.5) using face diagonals avoiding those corners (two disjoint fans at one vertex).
  const pinchedCube = {
    ...shape.parts[0],
    positions: Float64Array.of(
      0.5, 0.5, 0.5, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 0.5, 0.5, 0.5, 0, 1, 1,
    ),
    indices: Uint32Array.of(
      0, 3, 1, 1, 3, 2,
      4, 5, 7, 5, 6, 7,
      0, 1, 4, 1, 5, 4,
      2, 3, 7, 2, 7, 6,
      0, 4, 3, 3, 4, 7,
      1, 2, 5, 2, 6, 5,
    ),
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
  };
  // Outward 2x tetrahedron (+4/3) touching an inward 1x tetrahedron (-1/6) only at vertex (0, 0, 0).
  const pinchPositions = Float64Array.of(0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, -1, 0, 0, 0, -1, 0, 0, 0, -1);
  const pinchInward = {
    ...shape.parts[0],
    positions: pinchPositions,
    indices: Uint32Array.of(...tetra, 0, 5, 4, 0, 4, 6, 0, 6, 5, 4, 5, 6),
  };
  const pinchOutward = {
    ...pinchInward,
    indices: Uint32Array.of(...tetra, 0, 4, 5, 0, 6, 4, 0, 5, 6, 4, 6, 5),
  };
  // Two opposing triangles form a closed pancake with zero volume.
  const pancake = { ...shape.parts[0], indices: Uint32Array.of(0, 1, 2, 0, 2, 1) };
  // Collapsed edge: distinct indices pointing to identical coordinates.
  const collapsed = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 0, 0, 0, 1, 0, 0),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 1),
  };
  // Repeated-corner triangle appended to an otherwise closed tetrahedron: native
  // compare (rust/retained-native/examples/compare/metrics.rs:79-90) records the
  // self-edge (a, a) as [1, 0] != [1, 1] -> closed=false, so volumeM3 is null.
  const repeatedCornerOnClosed = {
    ...shell(tetra),
    indices: Uint32Array.of(...tetra, 0, 0, 1),
  };
  // Distinct collinear corners forming a zero-area triangle on a closed tetrahedron:
  // contributes 0 volume and native metrics.rs counts defects == 0 (closed=true).
  const collinearFace = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.5, 0, 0),
    indices: Uint32Array.of(0, 2, 4, 2, 1, 4, 1, 0, 4, ...tetra.slice(3)),
  };
  // Coplanar corners on z = x + y whose naive determinant leaves ~4.6e-18 rounding noise,
  // both at the origin and translated to survey-scale coordinates.
  const coplanar = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0.7, 1.7, 1, 0, 1, 0, 0.1, 0.1),
    indices: Uint32Array.from(tetra),
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
  };
  const coplanarTranslated = {
    ...coplanar,
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2_600_000, 1_200_000, 500, 1),
  };
  // Survey-scale coplanar coordinates authored directly in positions (or origin-folded before
  // partVolume) carry f64 representation noise and must still return null.
  const surveyRaw = [
    2_600_000, 1_200_000, 500,
    2_600_100, 1_200_000.7, 501.7,
    2_600_100, 1_200_000, 501,
    2_600_000, 1_200_010, 510,
  ];
  const identity = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const coplanarSurveyRaw = {
    ...shape.parts[0],
    positions: Float64Array.from(surveyRaw),
    indices: Uint32Array.from(tetra),
    worldFromObject: identity,
  };
  const coplanarSurveyFolded = {
    ...coplanarSurveyRaw,
    positions: Float64Array.from(surveyRaw, (v, i) => v - surveyRaw[i % 3]),
  };
  const surveyRaw5M = [
    2_600_000, 5_000_000, 500,
    2_600_100, 5_000_000.1, 500.1,
    2_600_100, 5_000_000, 500,
    2_600_000, 5_000_010, 510,
  ];
  const coplanarSurvey5MFolded = {
    ...coplanarSurveyRaw,
    positions: Float64Array.from(surveyRaw5M, (v, i) => v - surveyRaw5M[i % 3]),
  };
  // Singular transform projecting onto z = x + y at a georeferenced offset.
  const singularOblique = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0.7, 0.3, 1, 0, 0.5, 0, 0.1, 0.9),
    indices: Uint32Array.from(tetra),
    worldFromObject: Float64Array.of(1, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 2_600_000, 1_200_000, 500, 1),
  };
  // Unbaked reflection matrix turns outward object indices inward in world space.
  const reflectedMatrix = Float64Array.of(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1);
  const unbakedReflection = { ...shell(tetra), worldFromObject: reflectedMatrix };
  const bakedReflection = { ...shell(inward), worldFromObject: reflectedMatrix };
  // Singular matrix flattening four distinct corners into z = 0 gives zero volume.
  const flatMatrix = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  const flattened = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0.25, 0.25, 1),
    indices: Uint32Array.from(tetra),
    worldFromObject: flatMatrix,
  };
  // Extreme coordinates, out-of-range determinants, and underflowing coplanar shapes
  // return null rather than a wrong number.
  const outOfRangeCoord = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1e12),
    indices: Uint32Array.from(tetra),
    worldFromObject: identity,
  };
  const tinyDet = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1),
    indices: Uint32Array.from(tetra),
    worldFromObject: Float64Array.of(1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1),
  };
  const s = 2 ** -538, z = 2 ** 76;
  const underflowCoplanar = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, s, 0, z, 0, s, z, 2 * s, 5 * s, 7 * z),
    indices: Uint32Array.from(tetra),
    worldFromObject: Float64Array.of(1 / s, 0, 0, 0, 0, 1 / s, 0, 0, 0, 0, 1 / z, 0, 0, 0, 0, 1),
  };

  for (const invalid of [
    nonManifoldEdge, pinchedCube, pinchInward, pancake, collapsed, repeatedCornerOnClosed,
    coplanar, coplanarTranslated, coplanarSurveyRaw, coplanarSurveyFolded, coplanarSurvey5MFolded,
    singularOblique, unbakedReflection, flattened, outOfRangeCoord, tinyDet, underflowCoplanar,
  ]) {
    expect(partVolume(invalid)).toBeNull();
    expect(productVolume([shell(tetra), invalid])).toBeNull();
  }
  expect(partVolume(collinearFace)).toBeCloseTo(1 / 6, 14);
  expect(partVolume(pinchOutward)).toBeCloseTo(1.5, 14);
  expect(partVolume(bakedReflection)).toBeCloseTo(1 / 6, 14);
  // Rotated millimetre-to-metre placement (det ~ 1e-9) stays within normal range.
  const rad = Math.PI / 18, sc = 0.001, c = Math.cos(rad) * sc, sn = Math.sin(rad) * sc;
  const rotatedMm = {
    ...shape.parts[0],
    positions: Float64Array.of(0, 0, 0, 1000, 0, 0, 0, 1000, 0, 0, 0, 1000),
    indices: Uint32Array.from(tetra),
    worldFromObject: Float64Array.of(c, sn, 0, 0, -sn, c, 0, 0, 0, 0, sc, 0, 0, 0, 0, 1),
  };
  expect(partVolume(rotatedMm)).toBeCloseTo(1 / 6, 14);
  // Ultra-thin tetrahedron near f64 cancellation may return null or the true volume, never a wrong number.
  const thinPositions = Float64Array.of(0, 0, 0, 1, 0, 1, 0, 1, 1, 1, 1, 2.0000000000000075);
  const thinExpected = 1.2582527612418441e-15;
  for (const rot of [tetra, [2, 1, 0, 1, 3, 0, 3, 2, 0, 2, 3, 1]]) {
    const v = partVolume({ ...shape.parts[0], positions: thinPositions, indices: Uint32Array.from(rot), worldFromObject: identity });
    expect(v === null || Math.abs(v - thinExpected) < 1e-20).toBe(true);
  }

  expect(productVolume([])).toBeNull();
  // Corrupt later part still fails even after a valid-syntax open part.
  expect(() => productVolume([
    shell(tetra.slice(3)),
    { ...shell(tetra), indices: Uint32Array.of(999, 1, 2) },
  ])).toThrow(/partial product/);
});

it('#16171 mixed layered and non-layer products validate non-layer parts and band volumes', () => {
  const bandA = { ...shape.parts[0], layer: { index: 0, materialId: 16 }, cappedVolumeM3: 1 / 12,
    positions: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1), indices: Uint32Array.of(0, 2, 1, 0, 1, 3) };
  const bandB = { ...bandA, layer: { index: 1, materialId: 20 },
    positions: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0), indices: Uint32Array.of(3, 2, 1, 0, 1, 2) };
  const openNonLayer = shell(tetra.slice(3));
  // An invalid non-layer part alongside valid wall bands yields product volumeM3: null.
  expect(productVolume([bandA, bandB, openNonLayer])).toBeNull();
  const mixedInvalid = retainedReport(engine, 8, [{ ...shape, parts: [bandA, bandB, openNonLayer] }], () => null);
  expect(mixedInvalid.products[0]).toMatchObject({
    volumeM3: null,
    parts: [
      { volumeM3: expect.closeTo(1 / 12, 14) },
      { volumeM3: expect.closeTo(1 / 12, 14) },
      { volumeM3: null },
    ],
  });
  // A valid closed non-layer part alongside valid wall bands adds to the layered assembly volume.
  expect(productVolume([bandA, bandB, shell(tetra)])).toBeCloseTo(1 / 3, 14);
  const mixedValid = retainedReport(engine, 8, [{ ...shape, parts: [bandA, bandB, shell(tetra)] }], () => null);
  expect(mixedValid.products[0]).toMatchObject({ volumeM3: expect.closeTo(1 / 3, 14) });
  // Direct productVolume still validates missing cappedVolumeM3 on layered parts.
  expect(() => productVolume([{ ...bandA, cappedVolumeM3: undefined }, bandB])).toThrow(/closed band volume/);
});

it('#16171 retained volume accepts separate outward shells, unwelded -0/+0 corners and far coordinates', () => {
  const unwelded = shell(tetra);
  const coords = tetra.flatMap(i => Array.from(unwelded.positions.subarray(i * 3, i * 3 + 3)));
  // Flip one corner's zero to -0 to ensure -0 and +0 share a canonical vertex.
  coords[0] = -0;
  const unweldedPart = {
    ...unwelded,
    positions: Float64Array.from(coords),
    indices: Uint32Array.from(tetra.keys()),
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
  };
  // Two distant outward components in one part stay certified as closed outward
  // and keep main's world-coordinate volume formula to the bit.
  const farOffset = [2_600_000, 1_200_000, 500];
  const baseVerts = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  const farVerts = baseVerts.map((v, i) => v + farOffset[i % 3]);
  const distantTwo = {
    ...shape.parts[0],
    positions: Float64Array.from([...baseVerts, ...farVerts]),
    indices: Uint32Array.from([...tetra, ...tetra.map(i => i + 4)]),
    worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
  };
  const parts = [shell(tetra, tetra), unweldedPart, distantTwo];
  const { json } = retainedArtifacts(engine, 8, [{ ...shape, parts }], () => null);
  const distantPts = worldPoints(distantTwo);
  const distantMain = Math.abs(mainSignedVolume(distantPts, distantTwo.indices, distantPts[0]));
  const parsedMulti = JSON.parse(json).products[0];
  expect(parsedMulti.parts[0].volumeM3).toBeCloseTo(1 / 3, 14);
  expect(parsedMulti.parts[1].volumeM3).toBeCloseTo(1 / 6, 14);
  expect(Object.is(parsedMulti.parts[2].volumeM3, distantMain)).toBe(true);
  expect(Object.is(parsedMulti.volumeM3, parsedMulti.parts[0].volumeM3 + parsedMulti.parts[1].volumeM3 + distantMain)).toBe(true);
});

it('#16171 subtracts enclosed hollows and handles rotated map coordinates, inner solids and invalid cavities', () => {
  const identity = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const boxFaces = [
    0, 2, 1, 0, 3, 2, // z = lo (-Z)
    4, 5, 6, 4, 6, 7, // z = hi (+Z)
    0, 1, 5, 0, 5, 4, // y = lo (-Y)
    2, 3, 7, 2, 7, 6, // y = hi (+Y)
    0, 4, 7, 0, 7, 3, // x = lo (-X)
    1, 2, 6, 1, 6, 5, // x = hi (+X)
  ];
  const flipFaces = (f: number[]) => {
    const out: number[] = [];
    for (let i = 0; i < f.length; i += 3) out.push(f[i], f[i + 2], f[i + 1]);
    return out;
  };
  const boxVerts = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ];
  const combineBoxes = (boxes: Array<{ v: number[]; inward?: boolean }>, m = identity) => ({
    ...shape.parts[0],
    positions: Float64Array.from(boxes.flatMap(b => b.v)),
    indices: Uint32Array.from(boxes.flatMap((b, k) => (b.inward ? flipFaces(boxFaces) : boxFaces).map(i => i + k * 8))),
    worldFromObject: m,
  });

  // Cube [0,4]^3 (64) with enclosed hollow [1,3]^3 (-8) = 56.
  const hollowCube = combineBoxes([
    { v: boxVerts(0, 0, 0, 4, 4, 4) },
    { v: boxVerts(1, 1, 1, 3, 3, 3), inward: true },
  ]);
  expect(partVolume(hollowCube)).toBeCloseTo(56, 12);

  // Same hollow cube turned (37 deg around Z) and placed at map coordinates.
  const ang = (37 * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
  const mapMatrix = Float64Array.of(ca, sa, 0, 0, -sa, ca, 0, 0, 0, 0, 1, 0, 2_600_000, 1_200_000, 500, 1);
  const rotatedHollow = { ...hollowCube, worldFromObject: mapMatrix };
  expect(partVolume(rotatedHollow)).toBeCloseTo(56, 6);
  expect(Object.is(partVolume(rotatedHollow), mainPartVolume(rotatedHollow))).toBe(true);

  // Solid standing free inside a hollow: [0,4]^3 (64) - [1,3]^3 (8) + [1.5,2.5]^3 (1) = 57.
  const nestedSolid = combineBoxes([
    { v: boxVerts(0, 0, 0, 4, 4, 4) },
    { v: boxVerts(1, 1, 1, 3, 3, 3), inward: true },
    { v: boxVerts(1.5, 1.5, 1.5, 2.5, 2.5, 2.5) },
  ]);
  expect(partVolume(nestedSolid)).toBeCloseTo(57, 12);

  // Inward cube alone, inward cube beside outward cube, hollow inside hollow, and hollow on outer surface -> null.
  const inwardAlone = combineBoxes([{ v: boxVerts(0, 0, 0, 2, 2, 2), inward: true }]);
  const inwardBeside = combineBoxes([
    { v: boxVerts(0, 0, 0, 2, 2, 2) },
    { v: boxVerts(5, 0, 0, 7, 2, 2), inward: true },
  ]);
  const hollowInHollow = combineBoxes([
    { v: boxVerts(0, 0, 0, 6, 6, 6) },
    { v: boxVerts(1, 1, 1, 5, 5, 5), inward: true },
    { v: boxVerts(2, 2, 2, 4, 4, 4), inward: true },
  ]);
  const hollowOnSurface = combineBoxes([
    { v: boxVerts(0, 0, 0, 4, 4, 4) },
    { v: boxVerts(0, 1, 1, 4, 3, 3), inward: true },
  ]);
  for (const invalid of [inwardAlone, inwardBeside, hollowInHollow, hollowOnSurface]) {
    expect(partVolume(invalid)).toBeNull();
    expect(productVolume([hollowCube, invalid])).toBeNull();
  }
});

function mainSignedVolume(points: number[][], indices: Uint32Array, origin: number[]): number {
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = Array.from(indices.subarray(i, i + 3), index => points[index].map((v, j) => v - origin[j]));
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return volume;
}

function mainPartVolume(part: RetainedShapeProduct['parts'][number]): number {
  const pts = worldPoints(part);
  return Math.abs(mainSignedVolume(pts, part.indices, pts[0]));
}

it('#16218 closed outward volumes match main world-coordinate formula to the bit at map coordinates', () => {
  const boxFaces = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  const flipFaces = (f: number[]) => {
    const out: number[] = [];
    for (let i = 0; i < f.length; i += 3) out.push(f[i], f[i + 2], f[i + 1]);
    return out;
  };
  const boxVerts = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ];
  const ang = (37 * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
  const v5cMatrix = Float64Array.of(ca, sa, 0, 0, -sa, ca, 0, 0, 0, 0, 1, 0, 1_508_050.69, 5_039_449.46, 0, 1);

  // 1. Turned thin wall at issue_098_wall_V5C map coordinates (10 m x 0.2 m x 3 m).
  const turnedWall = {
    ...shape.parts[0],
    positions: Float64Array.from(boxVerts(0, 0, 0, 10, 0.2, 3)),
    indices: Uint32Array.from(boxFaces),
    worldFromObject: v5cMatrix,
  };
  const wallMain = mainPartVolume(turnedWall);
  expect(Object.is(partVolume(turnedWall), wallMain)).toBe(true);
  expect(Object.is(productVolume([turnedWall]), wallMain)).toBe(true);
  expect(Object.is(retainedReport(engine, 8, [{ ...shape, parts: [turnedWall] }], () => null).products[0].volumeM3, wallMain)).toBe(true);

  // 2. Solid with an enclosed hollow at the same map coordinates.
  const hollowWall = {
    ...shape.parts[0],
    positions: Float64Array.from([...boxVerts(0, 0, 0, 4, 4, 4), ...boxVerts(1, 1, 1, 3, 3, 3)]),
    indices: Uint32Array.from([...boxFaces, ...flipFaces(boxFaces).map(i => i + 8)]),
    worldFromObject: v5cMatrix,
  };
  const hollowMain = mainPartVolume(hollowWall);
  expect(Object.is(partVolume(hollowWall), hollowMain)).toBe(true);

  // 3. Two non-layer parts summed in main's exact order.
  const twoParts = [turnedWall, hollowWall];
  const twoMain = wallMain + hollowMain;
  expect(Object.is(productVolume(twoParts), twoMain)).toBe(true);
  expect(Object.is(retainedReport(engine, 8, [{ ...shape, parts: twoParts }], () => null).products[0].volumeM3, twoMain)).toBe(true);

  // 4. Layered + mixed product at map coordinates uses one shared origin (parts[0][0]) as on main.
  const bandA = {
    ...shape.parts[0],
    layer: { index: 0, materialId: 16 },
    cappedVolumeM3: 3,
    positions: Float64Array.from(boxVerts(0, 0, 0, 10, 0.1, 3)),
    indices: Uint32Array.from(boxFaces.slice(0, 18)),
    worldFromObject: v5cMatrix,
  };
  const bandB = {
    ...bandA,
    layer: { index: 1, materialId: 20 },
    positions: Float64Array.from(boxVerts(0, 0.1, 0, 10, 0.2, 3)),
    indices: Uint32Array.from(boxFaces.slice(18)),
  };
  const mixed = [bandA, bandB, turnedWall];
  const origin = worldPoints(mixed[0])[0];
  const mixedMain = Math.abs(mixed.reduce((s, p) => s + mainSignedVolume(worldPoints(p), p.indices, origin), 0));
  expect(Object.is(productVolume(mixed), mixedMain)).toBe(true);
  expect(Object.is(retainedReport(engine, 8, [{ ...shape, parts: mixed }], () => null).products[0].volumeM3, mixedMain)).toBe(true);
});
