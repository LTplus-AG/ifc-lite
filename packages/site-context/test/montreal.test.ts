/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';
import { createCrsEngine } from '@ifc-lite/geo';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as context from '../src/index.js';
import { parseContextCatalog } from '../src/catalog/validate.js';
import type { CityModelData } from '../src/city-model.js';

const {
  fetchMontrealLod2,
  fetchMontrealMnt,
  montrealLod2Snapshot,
  planContext,
  MONTREAL_LOD2_DATASET,
  MONTREAL_MNT_DATASET,
  WORLDWIDE_CONTEXT_CATALOG,
} = context;
const MONTREAL_CRS = 'EPSG:2950';
const MONTREAL_VERTICAL_CRS = 'EPSG:5713';

const fixture = (name: string) =>
  Uint8Array.from(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

const OUTREMONT_PITCHED: [number, number, number, number] = [295_620, 5_041_520, 295_645, 5_041_540];
const OUTREMONT_TIN_BOX: [number, number, number, number] = [295_620, 5_041_520, 295_640, 5_041_540];

interface ZipInputEntry {
  name: string;
  content: Uint8Array;
  method?: 0 | 8;
  flags?: number;
  corruptCrc?: boolean;
  trailingAfterDeflate?: Uint8Array;
}

function buildZip(entries: readonly ZipInputEntry[]): Uint8Array<ArrayBuffer> {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const flags = entry.flags ?? 0;
    const raw = Buffer.from(entry.content);
    const compressedBase = method === 8 ? deflateRawSync(raw) : raw;
    const payload = entry.trailingAfterDeflate
      ? Buffer.concat([compressedBase, Buffer.from(entry.trailingAfterDeflate)])
      : compressedBase;
    const checksum = entry.corruptCrc ? ((crc32(raw) ^ 0xff) >>> 0) : crc32(raw);
    const nameBuf = Buffer.from(entry.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE((flags & 0x8) ? 0 : checksum, 14);
    local.writeUInt32LE((flags & 0x8) ? 0 : payload.length, 18);
    local.writeUInt32LE((flags & 0x8) ? 0 : raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, payload);
    cdParts.push(cd, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...localParts, cdBuf, eocd]));
}

const singleZip = (name: string, text: string, method: 0 | 8 = 8) =>
  buildZip([{ name, content: new TextEncoder().encode(text), method }]);

function rangeFetch(
  archive: Uint8Array<ArrayBuffer>,
  onRequest?: (info: { method: string; range: string | null; init?: RequestInit }) => void,
): typeof globalThis.fetch {
  return async (_input, init) => {
    const method = init?.method ?? 'GET';
    const rangeHeader = new Headers(init?.headers).get('range');
    onRequest?.({ method, range: rangeHeader, init });
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Content-Length': String(archive.length) } });
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), archive.length - 1);
      const slice = archive.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${end}/${archive.length}`,
        },
      });
    }
    return new Response(archive, { status: 200, headers: { 'Content-Length': String(archive.length) } });
  };
}

const sampleBuilding = (id: string, x = 295_630, y = 5_041_530, z = 95, extra = '') =>
  `<cityObjectMember><bldg:Building gml:id="${id}">${extra}<bldg:boundedBy><bldg:RoofSurface><bldg:lod2MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">${x} ${y} ${z} ${x + 5} ${y} ${z} ${x + 5} ${y + 5} ${z + 2} ${x} ${y} ${z}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod2MultiSurface></bldg:RoofSurface></bldg:boundedBy></bldg:Building></cityObjectMember>`;

const sampleCityGml = (body: string, srsAttr = '', envelope = '295600 5041500 85 295700 5041600 110') => {
  const [lx, ly, lz, ux, uy, uz] = envelope.split(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:app="http://www.opengis.net/citygml/appearance/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope ${srsAttr} srsDimension="3"><gml:lowerCorner>${lx} ${ly} ${lz}</gml:lowerCorner><gml:upperCorner>${ux} ${uy} ${uz}</gml:upperCorner></gml:Envelope></gml:boundedBy>
  ${body}
</CityModel>`;
};

describe('Montréal official LoD2 and CGVD28 MNT provider', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers degraded CC BY 4.0 catalog descriptors gated on montreal-download-transport (B1)', () => {
    expect(WORLDWIDE_CONTEXT_CATALOG.datasets.some(d => d.datasetId === 'montreal-lod2')).toBe(true);
    expect(WORLDWIDE_CONTEXT_CATALOG.datasets.some(d => d.datasetId === 'montreal-mnt')).toBe(true);
    const catalog = parseContextCatalog({
      schemaVersion: 1,
      revision: 'test',
      datasets: [MONTREAL_LOD2_DATASET, MONTREAL_MNT_DATASET],
    });
    for (const dataset of catalog.datasets) {
      expect(dataset.status).toBe('degraded');
      expect(dataset.requiredCapabilities).toContain('montreal-download-transport');
      expect(dataset.frame).toMatchObject({ crs: MONTREAL_CRS, verticalCrs: MONTREAL_VERTICAL_CRS });
      expect(dataset.attribution[0]).toMatchObject({
        text: 'Ville de Montréal via Données Québec',
        licence: 'CC BY 4.0',
        termsUrl: 'https://www.donneesquebec.ca/licence/#cc-by',
      });
    }
    const outremontWgs84: [number, number, number, number] = [-73.62, 45.512, -73.615, 45.516];
    const withoutTransport = planContext({
      bounds: outremontWgs84,
      layers: ['terrain', 'buildings'],
      availableAdapters: ['montreal-lod2', 'montreal-mnt'],
      availableCapabilities: ['citygml-2.0', 'height-grid'],
    }, catalog);
    expect(withoutTransport.layers.every(l => l.patches.every(p => p.choices.length === 0))).toBe(true);

    const withTransport = planContext({
      bounds: outremontWgs84,
      layers: ['terrain', 'buildings'],
      availableAdapters: ['montreal-lod2', 'montreal-mnt'],
      availableCapabilities: ['citygml-2.0', 'height-grid', 'montreal-download-transport'],
    }, catalog);
    expect(withTransport.layers.map(l => l.patches[0]?.choices[0]?.datasetId)).toEqual(['montreal-mnt', 'montreal-lod2']);
  });

  it('projects the verified Outremont control point in NAD83(CSRS) MTM zone 8', async () => {
    const crs = await createCrsEngine().resolveCrs({ epsg: 2950 });
    const projected = crs?.fromWgs84([-73.61749738, 45.51435827]);
    if (!projected) throw new Error('Montréal EPSG:2950 control did not project');
    expect(Math.hypot(projected[0] - 295_620, projected[1] - 5_041_610)).toBeLessThan(1.0);
  });

  it('reads nested Outremont LoD2 ZIP via bounded HTTP Range, strips appearances, and retains pitched roof faces', async () => {
    const archive = fixture('montreal-outremont-lod2.zip');
    const seen: Array<{ method: string; range: string | null; init?: RequestInit }> = [];
    const result = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      expectedVerticalCrs: MONTREAL_VERTICAL_CRS,
      fetch: rangeFetch(archive, info => seen.push(info)),
    });

    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const { init } of seen) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    }
    expect(result.coverage.status).toBe('complete');
    expect(result.usage).toMatchObject({ archives: 1, tiles: 1, buildings: 1 });
    expect(result.pages).toHaveLength(1);

    const xml = new TextDecoder().decode(result.pages[0]);
    expect(xml).toContain('gml:id="1352993"');
    expect(xml).not.toContain('gml:id="1352802"');
    expect(xml).not.toContain('<app:appearance');
    expect(xml).toContain('srsName="EPSG:2950"');

    const roofSurface = /<bldg:RoofSurface[\s\S]*?<\/bldg:RoofSurface>/.exec(xml)?.[0] ?? '';
    const roofPolys = [...roofSurface.matchAll(/<gml:Polygon[\s\S]*?<\/gml:Polygon>/g)];
    expect(roofPolys.length).toBe(34);
    const pitchedCount = roofPolys.filter(match => {
      const zs: number[] = [];
      for (const pos of match[0].matchAll(/<gml:posList[^>]*>([^<]+)<\/gml:posList>/g)) {
        const nums = pos[1].trim().split(/\s+/).map(Number);
        for (let i = 2; i < nums.length; i += 3) zs.push(nums[i]);
      }
      return zs.length >= 3 && Math.max(...zs) - Math.min(...zs) > 1.0;
    }).length;
    expect(pitchedCount).toBe(30);

    const decoded: CityModelData = {
      version: '2.0',
      metadata: { referenceSystem: MONTREAL_CRS },
      complete: true,
      diagnostics: [],
      features: [{
        id: '1352993',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: {},
        origin: [295_633.741, 5_041_528.336, 95.199],
        mesh: {
          positions: [0, 0, 0, 4, 0, 0, 2, 4, 3.2],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2],
          parts: [{ name: 'RoofSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '2', semantic: 'RoofSurface' }],
        },
      }],
    };
    const snapshot = await montrealLod2Snapshot(result, () => decoded);
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:2950', verticalCrs: 'EPSG:5713' });
    const [layer] = snapshot.layers;
    if (!layer) throw new Error('Expected buildings layer');
    expect(layer.complete).toBe(true);
    expect(layer.features).toHaveLength(1);
    expect(layer.features[0]?.id).toBe('1352993');
    expect(layer.features[0]?.mesh?.parts?.some(p => p.name === 'roof')).toBe(true);
  });

  it('skips non-intersecting large tiles after 64 KiB envelope probe and treats full GML in large outer ZIP as complete (B2, M3)', async () => {
    // Tile 1: outside bounds, padded with incompressible >140 KiB texture payload inside outer ZIP.
    const farGml = sampleCityGml(sampleBuilding('far1', 296_900, 5_042_800), '', '296800 5042700 80 297000 5042900 100');
    let seed = 0x12345678;
    const pad = Uint8Array.from({ length: 140_000 }, () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return (seed >>> 24) & 0xff;
    });
    const farInnerZip = buildZip([
      { name: 'O01_2020.gml', content: new TextEncoder().encode(farGml), method: 8 },
      { name: 'O01_2020_Appearance/tex.jpg', content: pad, method: 0 },
    ]);
    // Tile 2: intersects bounds, followed by texture bytes inside inner ZIP so outer range is smaller than total archive.
    const nearGml = sampleCityGml(sampleBuilding('near1', 295_630, 5_041_530));
    const nearInnerZip = buildZip([
      { name: 'O03_2020.gml', content: new TextEncoder().encode(nearGml), method: 8 },
      { name: 'O03_2020_Appearance/tex.jpg', content: pad, method: 0 },
    ]);
    const outerZip = buildZip([
      { name: 'O01_2020_GML.zip', content: farInnerZip, method: 8 },
      { name: 'O03_2020_GML.zip', content: nearInnerZip, method: 8 },
    ]);
    const ranges: string[] = [];
    const result = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: rangeFetch(outerZip, info => { if (info.range) ranges.push(info.range); }),
    });
    expect(result.coverage.status).toBe('complete');
    expect(result.usage.buildings).toBe(1);
    // Tile 1 needed only its 64 KiB probe (0-65535); it never fetched bytes 65536+.
    expect(ranges.some(r => r === 'bytes=0-65535')).toBe(true);
    expect(ranges.some(r => r.startsWith('bytes=65536-'))).toBe(false);
  });

  it('handles trailing bytes after a deflate stream (known size and bit-3) without dropping buildings (M4)', async () => {
    const gmlBytes = new TextEncoder().encode(sampleCityGml(
      sampleBuilding('first1', 295_625, 5_041_525) + sampleBuilding('last2', 295_635, 5_041_535),
    ));
    const garbage = Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
    const innerBit3 = buildZip([{
      name: 'O03_2020.gml',
      content: gmlBytes,
      method: 8,
      flags: 0x8,
      trailingAfterDeflate: garbage,
    }]);
    const outer = buildZip([
      { name: 'O03_2020_GML.zip', content: innerBit3, method: 8, flags: 0x8 },
      { name: 'extra.txt', content: new TextEncoder().encode('trailing entry'), method: 0 },
    ]);
    const result = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(outer) });
    expect(result.coverage.status).toBe('complete');
    expect(result.usage.buildings).toBe(2);
    const xml = new TextDecoder().decode(result.pages[0]);
    expect(xml).toContain('gml:id="first1"');
    expect(xml).toContain('gml:id="last2"');
  });

  it('strips >2 MiB appearances and self-closing appearances, omits malformed buildings per-member, and supports core:CityModel (M5, Minor)', async () => {
    const hugeAppearance = `<app:appearance>${'0.123456 '.repeat(260_000)}</app:appearance>`;
    const selfClosingAppearance = '<app:appearance theme="none"/>';
    const validLarge = sampleBuilding('big-ok', 295_628, 5_041_528, 95, hugeAppearance + selfClosingAppearance);
    const badMissingId = '<core:cityObjectMember><bldg:Building><gml:posList srsDimension="3">295630 5041530 95 295635 5041530 95 295635 5041535 97 295630 5041530 95</gml:posList></bldg:Building></core:cityObjectMember>';
    const badElevation = sampleBuilding('too-high', 295_630, 5_041_530, 900).replaceAll('cityObjectMember', 'core:cityObjectMember');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:app="http://www.opengis.net/citygml/appearance/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope srsDimension="3"><gml:lowerCorner>295600 5041500 85</gml:lowerCorner><gml:upperCorner>295700 5041600 110</gml:upperCorner></gml:Envelope></gml:boundedBy>
  ${validLarge.replaceAll('cityObjectMember', 'core:cityObjectMember')}
  ${badMissingId}
  ${badElevation}
</core:CityModel>`;
    const result = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(singleZip('core.gml', xml)) });
    expect(result.usage.buildings).toBe(1);
    expect(result.pages).toHaveLength(1);
    const outXml = new TextDecoder().decode(result.pages[0]);
    expect(outXml).toContain('gml:id="big-ok"');
    expect(outXml).toContain('</core:CityModel>');
    expect(outXml).not.toContain('app:appearance');
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons).toEqual([
      'Montréal LoD2 omitted 2 invalid or out-of-range building(s) in tile core.gml.',
    ]);
  });

  it('canonicalizes equivalent accepted srsName values like urn:ogc:def:crs:EPSG::2950 to EPSG:2950 (M6)', async () => {
    const xml = sampleCityGml(sampleBuilding('urn1'), 'srsName="urn:ogc:def:crs:EPSG::2950"');
    const result = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(singleZip('urn.gml', xml)) });
    expect(result.coverage.status).toBe('complete');
    expect(result.usage.buildings).toBe(1);
    const cropped = new TextDecoder().decode(result.pages[0]);
    expect(cropped).toContain('srsName="EPSG:2950"');
    expect(cropped).not.toContain('urn:ogc:def:crs:EPSG::2950');
  });

  it('reports partial coverage when a bounded HTTP Range stops before CityModel close and when tiles exceed cap', async () => {
    const archive = fixture('montreal-outremont-lod2.zip');
    let rangeCalls = 0;
    const truncated = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: async (_input, init) => {
        if (init?.method === 'HEAD') {
          return new Response(null, { status: 200, headers: { 'Content-Length': String(archive.length) } });
        }
        const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
        if (!range) return new Response(archive, { status: 200 });
        rangeCalls += 1;
        const start = Number(range[1]);
        const end = Math.min(Number(range[2]), archive.length - 1);
        const cutEnd = rangeCalls === 2 ? Math.min(end, 7800) : end;
        const slice = archive.slice(start, cutEnd + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'Content-Length': String(slice.length), 'Content-Range': `bytes ${start}-${cutEnd}/${archive.length}` },
        });
      },
    });
    expect(truncated.coverage.status).toBe('partial');
    expect(truncated.coverage.reasons).toEqual([expect.stringContaining('truncated at transfer budget; partial sample retained.')]);
    expect(truncated.usage.buildings).toBe(1);

    // Archive with 7 GML tiles reports the tile cap explicitly.
    const sevenTiles = buildZip(Array.from({ length: 7 }, (_, i) => ({
      name: `T0${i + 1}.gml`,
      content: new TextEncoder().encode(sampleCityGml(sampleBuilding(`b${i}`, 296_900, 5_042_800), '', '296800 5042700 80 297000 5042900 100')),
    })));
    const capped = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(sevenTiles) });
    expect(capped.coverage.reasons).toContain('Montréal LoD2 archive outremont-01-03 capped at 6 tiles; 1 additional tile(s) omitted.');

    // Misaligned 206 Content-Range start offset is rejected explicitly.
    const badRange = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: async (_input, init) => {
        if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Length': '1000' } });
        return new Response(new Uint8Array(100), { status: 206, headers: { 'Content-Range': 'bytes 50-149/1000' } });
      },
    });
    expect(badRange.coverage.reasons[0]).toMatch(/range start mismatch/);
  });

  it('decodes Outremont 2015 MNT TIN, skips oversize archives via HEAD without downloading, and verifies stored CRC / single GML (B2, Minor)', async () => {
    const tinZip = fixture('montreal-outremont-mnt.zip');
    const result = await fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      expectedVerticalCrs: MONTREAL_VERTICAL_CRS,
      fetch: async (_input, init) => {
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
        if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Length': String(tinZip.length) } });
        return new Response(tinZip, { status: 200 });
      },
    });
    expect(result.bytes).not.toBeNull();
    expect(result.source.outputFrame).toEqual({ crs: 'EPSG:2950', verticalCrs: 'EPSG:5713' });
    expect(result.coverage.status).toBe('complete');
    expect(result.usage.triangles).toBe(287);
    expect(result.usage.validSamples).toBe(result.usage.samples);

    const grid = JSON.parse(new TextDecoder().decode(result.bytes!)) as {
      positions: number[][];
      valid: boolean[];
      metadata: Record<string, unknown>;
    };
    expect(grid.metadata).toMatchObject({ referenceSystem: 'EPSG:2950', verticalCrs: 'EPSG:5713', verticalDatum: 'CGVD28' });
    const zs = grid.positions.filter((_, i) => grid.valid[i]).map(p => p[2]);
    expect(Math.min(...zs)).toBeGreaterThan(85);
    expect(Math.max(...zs)).toBeLessThan(102);

    // Oversize MNT archive (70 MB > 56 MiB cap) is skipped on HEAD without downloading any body bytes.
    const methods: string[] = [];
    const skippedOversize = await fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      fetch: async (_input, init) => {
        methods.push(init?.method ?? 'GET');
        return new Response(null, { status: 200, headers: { 'Content-Length': String(70 * 1024 * 1024) } });
      },
    });
    expect(methods).toEqual(['HEAD']);
    expect(skippedOversize.usage.bytes).toBe(0);
    expect(skippedOversize.coverage.reasons[0]).toMatch(/archive size exceeds transfer budget/);

    // Stored (method 0) TIN ZIP verifies CRC-32; corrupt CRC and multi-GML ZIPs are rejected.
    const tinText = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">
      <gml:posList srsDimension="3">295618 5041518 90 295645 5041518 90 295630 5041545 92 295618 5041518 90</gml:posList>
    </CityModel>`;
    const corruptStored = buildZip([{ name: 'tin.gml', content: new TextEncoder().encode(tinText), method: 0, corruptCrc: true }]);
    const corruptRes = await fetchMontrealMnt({ bounds: OUTREMONT_TIN_BOX, fetch: async () => new Response(corruptStored) });
    expect(corruptRes.bytes).toBeNull();
    expect(corruptRes.coverage.reasons[0]).toMatch(/integrity check/);

    const twoGmls = buildZip([
      { name: 'a.gml', content: new TextEncoder().encode(tinText) },
      { name: 'b.gml', content: new TextEncoder().encode(tinText) },
    ]);
    const twoGmlRes = await fetchMontrealMnt({ bounds: OUTREMONT_TIN_BOX, fetch: async () => new Response(twoGmls) });
    expect(twoGmlRes.bytes).toBeNull();
    expect(twoGmlRes.coverage.reasons[0]).toMatch(/exactly one GML member/);
  });

  it('commits MNT samples atomically and catches single-quoted and late-stream foreign srsName (M1, M2)', async () => {
    const fetchSpy = vi.fn<typeof globalThis.fetch>();
    await expect(fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      expectedVerticalCrs: 'EPSG:6647',
      fetch: fetchSpy,
    })).rejects.toThrow(/CGVD28.*EPSG:5713.*EPSG:6647/);
    await expect(fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      expectedVerticalCrs: 'EPSG:3855',
      fetch: fetchSpy,
    })).rejects.toThrow(/CGVD28.*EPSG:5713.*EPSG:3855/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Single-quoted foreign srsName='EPSG:6647' in LoD2 is fatal and never downgraded to an omission.
    const singleQuoteLod2 = sampleCityGml(sampleBuilding('b1', 295_630, 5_041_530, 95, `<gml:Envelope srsName='EPSG:6647'/>`));
    await expect(fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: rangeFetch(singleZip('bad-sq.gml', singleQuoteLod2)),
    })).rejects.toThrow(/datum mismatch.*EPSG:6647/);

    // Late foreign srsName='EPSG:6647' appearing after 10 KiB of valid triangles rejects fatally (M1 + M2).
    const validTri = `<gml:Triangle><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">295618 5041518 90 295645 5041518 90 295630 5041545 92 295618 5041518 90</gml:posList></gml:LinearRing></gml:exterior></gml:Triangle>\n`;
    const lateWrongTin = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">
${validTri.repeat(80)}
<gml:Envelope srsName='EPSG:6647'/>
</CityModel>`;
    await expect(fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      fetch: async (_u, init) => init?.method === 'HEAD'
        ? new Response(null, { status: 200 })
        : new Response(singleZip('late-bad.gml', lateWrongTin)),
    })).rejects.toThrow(/datum mismatch.*EPSG:6647/);

    // montrealLod2Snapshot refuses non-CGVD28 source frame declarations.
    const wrongSource = {
      id: MONTREAL_LOD2_DATASET.datasetId,
      name: MONTREAL_LOD2_DATASET.datasetId,
      format: 'CityGML' as const,
      providerId: MONTREAL_LOD2_DATASET.providerId,
      datasetId: MONTREAL_LOD2_DATASET.datasetId,
      release: MONTREAL_LOD2_DATASET.release,
      originalFrame: { ...MONTREAL_LOD2_DATASET.frame, verticalCrs: 'EPSG:6647' },
      rights: MONTREAL_LOD2_DATASET.rights,
      attribution: MONTREAL_LOD2_DATASET.attribution,
      provenance: {},
    };
    const dummyModel: CityModelData = { version: '2.0', metadata: { referenceSystem: 'EPSG:2950' }, complete: true, diagnostics: [], features: [] };
    await expect(montrealLod2Snapshot({
      pages: [],
      source: wrongSource,
      coverage: { status: 'complete', requestedExtent: OUTREMONT_PITCHED, receivedExtent: OUTREMONT_PITCHED, reasons: [] },
      usage: { requests: 0, bytes: 0, archives: 0, tiles: 0, buildings: 0 },
    }, () => dummyModel)).rejects.toThrow(/source frame mismatch/);
  });

  it('refuses out-of-envelope bounds and reports uncovered Montréal boroughs honestly without fetching', async () => {
    await expect(fetchMontrealLod2({ bounds: [0, 0, 100, 100] })).rejects.toThrow(/EPSG:2950/);
    await expect(fetchMontrealMnt({ bounds: [295_000, 5_041_000, 297_000, 5_042_000] })).rejects.toThrow(/1 km/);

    const fetchSpy = vi.fn<typeof globalThis.fetch>();
    const uncovered = await fetchMontrealLod2({
      bounds: [305_000, 5_051_000, 305_200, 5_051_200],
      fetch: fetchSpy,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(uncovered.pages).toHaveLength(0);
    expect(uncovered.coverage.status).toBe('partial');
    expect(uncovered.coverage.reasons).toEqual(['Montréal LoD2 catalogue has no 2020 GML archive covering this area.']);
  });

  it('hardens LoD2 coverage union, unclosed members, provenance commit, and exhausted probes', async () => {
    // Request inside Outremont bbox whose tile envelope lies outside -> partial (never complete).
    const farOnly = sampleCityGml(sampleBuilding('far', 296_900, 5_042_800), '', '296800 5042700 80 297000 5042900 100');
    const missUnion = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(singleZip('far.gml', farOnly)) });
    expect(missUnion.usage.buildings).toBe(0);
    expect(missUnion.coverage.status).toBe('partial');
    expect(missUnion.coverage.reasons).toContain('Montréal LoD2 tiles do not cover the full requested extent.');

    // Request straddling tile envelope and uncovered ground -> partial.
    const halfOnly = sampleCityGml(sampleBuilding('b1', 295_625, 5_041_525), '', '295600 5041500 85 295630 5041600 110');
    const straddle = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(singleZip('half.gml', halfOnly)) });
    expect(straddle.coverage.status).toBe('partial');
    expect(straddle.coverage.reasons).toContain('Montréal LoD2 tiles do not cover the full requested extent.');

    // Unclosed final cityObjectMember followed by </CityModel> stays partial.
    const unclosed = sampleCityGml(`${sampleBuilding('ok1')}<cityObjectMember><bldg:Building gml:id="cut">`);
    const unclosedRes = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(singleZip('cut.gml', unclosed)) });
    expect(unclosedRes.usage.buildings).toBe(1);
    expect(unclosedRes.coverage.status).toBe('partial');
    expect(unclosedRes.coverage.reasons.some(r => r.includes('truncated at transfer budget'))).toBe(true);

    // Earlier committed page retains archive provenance even if a later tile fails.
    const goodTile = new TextEncoder().encode(sampleCityGml(sampleBuilding('ok1')));
    const badHeader = Buffer.alloc(30 + 7);
    badHeader.writeUInt32LE(0x04034b50, 0);
    badHeader.writeUInt16LE(99, 8);
    badHeader.writeUInt16LE(7, 26);
    badHeader.write('bad.gml', 30);
    const mixedArchive = buildZip([
      { name: 'ok.gml', content: goodTile, method: 0 },
      { name: 'bad.zip', content: badHeader, method: 0 },
    ]);
    const mixed = await fetchMontrealLod2({ bounds: OUTREMONT_PITCHED, fetch: rangeFetch(mixedArchive) });
    expect(mixed.usage.buildings).toBe(1);
    expect(mixed.usage.archives).toBe(1);
    expect(mixed.source.provenance?.archives).toEqual(['outremont-01-03']);
    expect(mixed.coverage.status).toBe('partial');

    // Probe exhausting remaining transfer budget records an omission reason when probe cannot unpack.
    const largeTileGml = new TextEncoder().encode(`${sampleCityGml(sampleBuilding('big1'))}<!--${'x'.repeat(70_000)}-->`);
    const padBytes = new Uint8Array(32 * 1024 * 1024 - largeTileGml.length - 1000);
    const bigOuter = buildZip([
      { name: 'pad.txt', content: padBytes, method: 0 },
      { name: 'tile.gml', content: largeTileGml, method: 0 },
    ]);
    let getIdx = 0;
    const exhaustedProbe = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: async (_input, init) => {
        if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Length': String(bigOuter.length) } });
        getIdx += 1;
        if (getIdx === 1) return new Response(bigOuter, { status: 200 });
        const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
        const start = m ? Number(m[1]) : 0;
        const end = m ? Number(m[2]) : start;
        return new Response(new Uint8Array(end - start + 1), {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/${bigOuter.length}` },
        });
      },
    });
    expect(exhaustedProbe.coverage.status).toBe('partial');
    expect(exhaustedProbe.coverage.reasons.some(r => r.includes('omitted: transfer budget exhausted.'))).toBe(true);

    // Over-budget streamed chunk updates shared byte accounting so following archives are skipped without fetching.
    const vmBounds: [number, number, number, number] = [298_000, 5_040_000, 298_020, 5_040_020];
    const requestedUrls: string[] = [];
    const overBudget = await fetchMontrealLod2({
      bounds: vmBounds,
      fetch: async (input, init) => {
        requestedUrls.push(`${init?.method ?? 'GET'} ${String(input)}`);
        if (init?.method === 'HEAD') return new Response(null, { status: 405 });
        return new Response(new Uint8Array(33 * 1024 * 1024), { status: 200 });
      },
    });
    expect(overBudget.usage.bytes).toBeGreaterThanOrEqual(32 * 1024 * 1024);
    expect(requestedUrls.filter(u => u.includes('vm_2020_gml_07_12'))).toHaveLength(0);
    expect(overBudget.coverage.reasons.some(r => r.includes('ville-marie-07-12 omitted: transfer budget exhausted.'))).toBe(true);
  });

  it('rejects split padded, multiline, and substring-spoofed srsName values and unfinished MNT XML', async () => {
    // Compound CRS boundary matching rejects numeric substring spoofs and extra codes, keeps valid 2950/5713 forms.
    for (const bad of ['EPSG:29500 + EPSG:57130', 'EPSG:2950 + EPSG:9999 + EPSG:5713']) {
      await expect(fetchMontrealLod2({
        bounds: OUTREMONT_PITCHED,
        fetch: rangeFetch(singleZip('spoof.gml', sampleCityGml(sampleBuilding('s1'), `srsName="${bad}"`))),
      })).rejects.toThrow(/mismatch/);
    }
    for (const ok of ['EPSG:2950 + EPSG:5713', 'EPSG:2950 + CGVD28']) {
      const okRes = await fetchMontrealLod2({
        bounds: OUTREMONT_PITCHED,
        fetch: rangeFetch(singleZip('ok.gml', sampleCityGml(sampleBuilding('ok1'), `srsName="${ok}"`))),
      });
      expect(okRes.usage.buildings).toBe(1);
    }

    // Multiline foreign srsName is caught in both LoD2 and MNT.
    const multilineLod2 = sampleCityGml(sampleBuilding('ml1'), 'srsName="\nEPSG:6647\n"');
    await expect(fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: rangeFetch(singleZip('ml.gml', multilineLod2)),
    })).rejects.toThrow(/datum mismatch.*EPSG:6647/);

    const validTri = `<gml:Triangle><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">295618 5041518 90 295645 5041518 90 295630 5041545 92 295618 5041518 90</gml:posList></gml:LinearRing></gml:exterior></gml:Triangle>\n`;
    const multilineMnt = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">${validTri}<gml:Envelope srsName="\nEPSG:6647\n"/></CityModel>`;
    await expect(fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('ml-mnt.gml', multilineMnt)),
    })).rejects.toThrow(/datum mismatch.*EPSG:6647/);

    // Split >128-char padded foreign srsName across DecompressionStream chunks is caught and rejected.
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let seed = 0x2468ace1;
    let noise = '';
    for (let i = 0; i < 65_250; i++) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      noise += alphabet[seed % alphabet.length];
    }
    const padded = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml"><!--${noise}--><gml:Envelope srsName='${' '.repeat(220)}EPSG:6647'/></CityModel>`;
    await expect(fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('pad-mnt.gml', padded, 8)),
    })).rejects.toThrow(/datum mismatch.*EPSG:6647/);

    // Split whitespace between srsName and '=' across DecompressionStream chunks is caught via trailingKey.
    const paddedBeforeEq = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml"><!--${noise}--><gml:Envelope srsName${' '.repeat(220)}='EPSG:6647'/></CityModel>`;
    await expect(fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('pad-eq-mnt.gml', paddedBeforeEq, 8)),
    })).rejects.toThrow(/datum mismatch.*EPSG:6647/);

    // Unfinished MNT GML lacking </CityModel> is rejected before committing samples.
    const unfinishedMnt = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">${validTri}`;
    const unfinishedRes = await fetchMontrealMnt({
      bounds: [295_629, 5_041_520, 295_631, 5_041_522],
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('eof-mnt.gml', unfinishedMnt)),
    });
    expect(unfinishedRes.bytes).toBeNull();
    expect(unfinishedRes.usage.validSamples).toBe(0);
    expect(unfinishedRes.coverage.reasons[0]).toMatch(/missing <\/CityModel>/);

    // Unclosed srsName at EOF in MNT omits the archive before committing samples.
    const unclosedSrsMnt = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">${validTri}<gml:Envelope srsName="EPSG:2950`;
    const unclosedSrsRes = await fetchMontrealMnt({
      bounds: [295_629, 5_041_520, 295_631, 5_041_522],
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('unclosed-srs.gml', unclosedSrsMnt)),
    });
    expect(unclosedSrsRes.bytes).toBeNull();
    expect(unclosedSrsRes.usage.validSamples).toBe(0);
    expect(unclosedSrsRes.coverage.reasons[0]).toMatch(/unclosed srsName/);

    // XML-escaped HTTP crs-compound and MTM 8 + CGVD28 are accepted; bare MTM 8 alone is rejected.
    for (const ok of [
      'http://www.opengis.net/def/crs-compound?1=http://www.opengis.net/def/crs/EPSG/0/2950&amp;2=http://www.opengis.net/def/crs/EPSG/0/5713',
      'MTM 8 + CGVD28',
    ]) {
      const okRes = await fetchMontrealLod2({
        bounds: OUTREMONT_PITCHED,
        fetch: rangeFetch(singleZip('ok-crs.gml', sampleCityGml(sampleBuilding('ok1'), `srsName="${ok}"`))),
      });
      expect(okRes.usage.buildings).toBe(1);
    }
    await expect(fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: rangeFetch(singleZip('bare-mtm8.gml', sampleCityGml(sampleBuilding('b1'), 'srsName="MTM 8"'))),
    })).rejects.toThrow(/mismatch/);
  });

  it('matches an analytical sloped plane at cell centres and leaves uncovered corners invalid', async () => {
    const slopeGml = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">
      <gml:posList srsDimension="3">295620 5041520 50 295630 5041520 52 295620 5041530 55 295620 5041520 50</gml:posList>
    </CityModel>`;
    const slopeRes = await fetchMontrealMnt({
      bounds: [295_620, 5_041_520, 295_624, 5_041_524],
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('slope.gml', slopeGml)),
    });
    expect(slopeRes.bytes).not.toBeNull();
    const grid = JSON.parse(new TextDecoder().decode(slopeRes.bytes!)) as {
      positions: Array<[number, number, number]>;
      valid: boolean[];
    };
    const [px, py, pz] = grid.positions[0]!;
    expect(grid.valid[0]).toBe(true);
    expect(pz).toBeCloseTo(50 + 0.2 * (px - 295_620) + 0.5 * (py - 5_041_520), 6);

    const outsideGml = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">
      <gml:posList srsDimension="3">295620 5041520 50 295622 5041520 52 295620 5041522 55 295620 5041520 50</gml:posList>
    </CityModel>`;
    const cornerRes = await fetchMontrealMnt({
      bounds: [295_620, 5_041_520, 295_624, 5_041_524],
      fetch: async (_u, init) => init?.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(singleZip('corner.gml', outsideGml)),
    });
    const cornerGrid = JSON.parse(new TextDecoder().decode(cornerRes.bytes!)) as { valid: boolean[] };
    expect(cornerGrid.valid[0]).toBe(true);
    expect(cornerGrid.valid[cornerGrid.valid.length - 1]).toBe(false);
    expect(cornerRes.coverage.status).toBe('partial');
  });
});
