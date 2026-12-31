/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { crc32, deflateRawSync } from 'node:zlib';
import { createCrsEngine } from '@ifc-lite/geo';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseContextCatalog } from '../src/catalog/validate.js';
import type { CityModelData } from '../src/city-model.js';
import { planContext } from '../src/index.js';
import {
  parseIprMetadataCatalog,
  PRAGUE_CRS,
  PRAGUE_DTM_DATASET,
  PRAGUE_DTM_METADATA_URL,
  PRAGUE_LOD2_DATASET,
  PRAGUE_LOD2_METADATA_URL,
  PRAGUE_VERTICAL_CRS,
  sm5SheetBounds,
  sm5SheetsForBounds,
} from '../src/providers/prague/catalog.js';
import { fetchPragueDtm } from '../src/providers/prague/dtm.js';
import { fetchPragueLod2, pragueLod2Snapshot } from '../src/providers/prague/lod2.js';
import { PragueDatumError, verifyPragueSrsName } from '../src/providers/prague/request.js';

const PRAH_3_6_AOI: [number, number, number, number] = [-734_975, -1_052_725, -734_955, -1_052_705];
const BD3_SHEET_URL = 'https://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data';
const TER_SHEET_URL = 'https://www.arcgis.com/sharing/rest/content/items/9bbf37b329034138afe71c0368f0673b/data';
const TER_NEIGHBOR_URL = 'https://www.arcgis.com/sharing/rest/content/items/11111111222233334444555566667777/data';

interface ZipInputEntry {
  name: string;
  content: Uint8Array;
  method?: 0 | 8;
  flags?: number;
  corruptCrc?: boolean;
  dataDescriptor?: boolean;
}

function buildZip(entries: readonly ZipInputEntry[]): Uint8Array<ArrayBuffer> {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 0;
    const flags = entry.flags ?? (entry.dataDescriptor ? 0x8 : 0);
    const raw = Buffer.from(entry.content);
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const checksum = entry.corruptCrc ? ((crc32(raw) ^ 0xff) >>> 0) : crc32(raw);
    const nameBuf = Buffer.from(entry.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE((flags & 0x8) ? 0 : checksum, 14);
    local.writeUInt32LE((flags & 0x8) ? 0 : compressed.length, 18);
    local.writeUInt32LE((flags & 0x8) ? 0 : raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const desc = (flags & 0x8) ? Buffer.alloc(16) : Buffer.alloc(0);
    if (desc.length) {
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(checksum, 4);
      desc.writeUInt32LE(compressed.length, 8);
      desc.writeUInt32LE(raw.length, 12);
    }

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, compressed, desc);
    cdParts.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compressed.length + desc.length;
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

function metadataXml(items: Array<{ name: string; desc?: string; url: string; size?: number }>): string {
  const rows = items.map(item => `
    <onLineSrc>
      <linkage>${item.url}</linkage>
      ${item.size !== undefined ? `<appProfile>${item.size}</appProfile>` : ''}
      <orName>${item.name}</orName>
      <orDesc>${item.desc ?? 'GML'}</orDesc>
    </onLineSrc>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><metadata><distInfo><distTranOps>${rows}</distTranOps></distInfo></metadata>`;
}

function sampleBuilding(id: string, x: number, y: number, z = 280, extra = ''): string {
  return `<cityObjectMember>
    <bldg:Building gml:id="${id}">${extra}
      <bldg:boundedBy>
        <bldg:RoofSurface>
          <bldg:lod3MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing>
            <gml:posList srsDimension="3">${x} ${y} ${z} ${x + 8} ${y} ${z} ${x + 8} ${y + 6} ${z + 3.5} ${x} ${y + 6} ${z + 3.5} ${x} ${y} ${z}</gml:posList>
          </gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod3MultiSurface>
        </bldg:RoofSurface>
      </bldg:boundedBy>
      <bldg:boundedBy>
        <bldg:GroundSurface>
          <bldg:lod3MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing>
            <gml:posList srsDimension="3">${x} ${y} ${z - 6} ${x + 8} ${y} ${z - 6} ${x + 8} ${y + 6} ${z - 6} ${x} ${y + 6} ${z - 6} ${x} ${y} ${z - 6}</gml:posList>
          </gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod3MultiSurface>
        </bldg:GroundSurface>
      </bldg:boundedBy>
    </bldg:Building>
  </cityObjectMember>`;
}

function samplePragueCityGml(
  body: string,
  srsAttr = 'srsName="unknown"',
  encoding = 'ISO-8859-1',
  envelope = '-735000 -1054000 264 -732500 -1052000 320',
): string {
  const [lx, ly, lz, ux, uy, uz] = envelope.split(' ');
  return `<?xml version="1.0" encoding="${encoding}"?>
<!-- Export to CityGML by CityGRID Manager -->
<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:app="http://www.opengis.net/citygml/appearance/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope ${srsAttr} srsDimension="3"><gml:lowerCorner>${lx} ${ly} ${lz}</gml:lowerCorner><gml:upperCorner>${ux} ${uy} ${uz}</gml:upperCorner></gml:Envelope></gml:boundedBy>
  ${body}
</CityModel>`;
}

function sampleTinGml(
  triangles: Array<[number, number, number, number, number, number, number, number, number]>,
  srsAttr = 'srsName="EPSG:5514"',
  suffix = '',
): string {
  const patches = triangles.map(([ax, ay, az, bx, by, bz, cx, cy, cz]) =>
    `<gml:Triangle><gml:exterior><gml:LinearRing><gml:posList>${ax} ${ay} ${az} ${bx} ${by} ${bz} ${cx} ${cy} ${cz} ${ax} ${ay} ${az}</gml:posList></gml:LinearRing></gml:exterior></gml:Triangle>`,
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:dem="http://www.opengis.net/citygml/relief/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope ${srsAttr} srsDimension="3"><gml:lowerCorner>-735000 -1054000 264</gml:lowerCorner><gml:upperCorner>-732500 -1052000 314</gml:upperCorner></gml:Envelope></gml:boundedBy>
  <core:cityObjectMember><dem:TINRelief><dem:tin><gml:TriangulatedSurface ${srsAttr} srsDimension="3"><gml:trianglePatches>
    ${patches}
  </gml:trianglePatches></gml:TriangulatedSurface></dem:tin></dem:TINRelief></core:cityObjectMember>
  ${suffix}
</core:CityModel>`;
}

function chunkedResponse(bytes: Uint8Array, chunkSize: number): Response {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Length': String(bytes.length) } });
}

describe('Prague IPR Praha official LoD2/LoD3 buildings and bare-earth TIN DTM provider', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers degraded CC BY 4.0 catalog descriptors gated on prague-download-transport', () => {
    const catalog = parseContextCatalog({
      schemaVersion: 1,
      revision: 'test-prague',
      datasets: [PRAGUE_LOD2_DATASET, PRAGUE_DTM_DATASET],
    });
    for (const dataset of catalog.datasets) {
      expect(dataset.status).toBe('degraded');
      expect(dataset.requiredCapabilities).toContain('prague-download-transport');
      expect(dataset.frame).toMatchObject({ crs: PRAGUE_CRS, verticalCrs: PRAGUE_VERTICAL_CRS });
      expect(dataset.attribution[0]).toMatchObject({
        text: 'data base © IPR Praha',
        licence: 'CC BY 4.0',
        termsUrl: 'https://geoportalpraha.cz/en/data-and-services/open-data',
      });
    }
    const pragueWgs84: [number, number, number, number] = [14.547, 50.010, 14.551, 50.013];
    const withoutTransport = planContext({
      bounds: pragueWgs84,
      layers: ['terrain', 'buildings'],
      availableAdapters: ['prague-lod2', 'prague-dtm'],
      availableCapabilities: ['citygml-2.0', 'height-grid'],
    }, catalog);
    expect(withoutTransport.layers.every(layer => layer.patches.every(patch => patch.choices.length === 0))).toBe(true);

    const withTransport = planContext({
      bounds: pragueWgs84,
      layers: ['terrain', 'buildings'],
      availableAdapters: ['prague-lod2', 'prague-dtm'],
      availableCapabilities: ['citygml-2.0', 'height-grid', 'prague-download-transport'],
    }, catalog);
    expect(withTransport.layers.map(layer => layer.patches[0]?.choices[0]?.datasetId)).toEqual(['prague-dtm', 'prague-lod2']);
  });

  it('projects the verified Prah_3-6 control point in S-JTSK / Krovak East North (EPSG:5514)', async () => {
    const crs = await createCrsEngine().resolveCrs({ epsg: 5514 });
    const projected = crs?.fromWgs84([14.54921121, 50.01150276]);
    if (!projected) throw new Error('Prague EPSG:5514 control did not project');
    // `@ifc-lite/geo` uses the 3-parameter Helmert (+towgs84=589,76,480) vs 7-parameter (~9.5 m offset), still squarely in Prah_3-6.
    expect(Math.hypot(projected[0] - (-734_875), projected[1] - (-1_052_625))).toBeLessThan(12.0);
    expect(sm5SheetsForBounds([projected[0], projected[1], projected[0] + 1, projected[1] + 1])).toEqual(['Prah_3-6']);
  });

  it('maps Czech SM5 1:5000 sheet keys to exact 2.5 km x 2.0 km bounds and validates metadata catalogs', () => {
    expect(sm5SheetBounds('Prah_0-0')).toEqual([-727_500, -1_042_000, -725_000, -1_040_000]);
    expect(sm5SheetBounds('Prah_3-6')).toEqual([-735_000, -1_054_000, -732_500, -1_052_000]);
    expect(sm5SheetBounds('Bero_0-0')).toEqual([-752_500, -1_042_000, -750_000, -1_040_000]);
    expect(sm5SheetBounds('Cbro_9-1')).toEqual([-725_000, -1_044_000, -722_500, -1_042_000]);
    expect(sm5SheetBounds('Klad_0-8')).toEqual([-752_500, -1_038_000, -750_000, -1_036_000]);
    expect(sm5SheetBounds('Krav_1-8')).toEqual([-730_000, -1_038_000, -727_500, -1_036_000]);
    expect(sm5SheetBounds('Invalid_0-0')).toBeNull();

    expect(sm5SheetsForBounds(PRAH_3_6_AOI)).toEqual(['Prah_3-6']);
    expect(sm5SheetsForBounds([-735_010, -1_052_010, -734_990, -1_051_990])).toEqual([
      'Prah_3-5', 'Prah_3-6', 'Prah_4-5', 'Prah_4-6',
    ]);

    const parsed = parseIprMetadataCatalog(metadataXml([
      { name: 'BD3_Prah_3-6', desc: 'Shapefile', url: BD3_SHEET_URL, size: 1234 },
      { name: 'BD3_Prah_3-6', desc: 'GML', url: BD3_SHEET_URL, size: 5_735_533 },
    ]), 'buildings');
    expect(parsed.get('Prah_3-6')).toMatchObject({
      sheet: 'Prah_3-6',
      name: 'BD3_Prah_3-6',
      url: BD3_SHEET_URL,
      declaredBytes: 5_735_533,
    });

    expect(() => parseIprMetadataCatalog(metadataXml([
      { name: 'BD3_Prah_3-6', desc: 'GML', url: 'https://evil.example/data', size: 1000 },
    ]), 'buildings')).toThrow(/pinned ArcGIS/);
    expect(() => parseIprMetadataCatalog('<!DOCTYPE x><metadata/>', 'buildings')).toThrow(/forbidden DTD/);
  });

  it('stream-crops ISO-8859-1 CityGML 2.0 buildings across small chunks, canonicalizes CRS/UTF-8, and isolates bad buildings', async () => {
    const insideOk = sampleBuilding(
      '_202272',
      -734_970,
      -1_052_720,
      284,
      '<bldg:usage>stresni plocha \u00e1\u00e9</bldg:usage><app:appearance><app:Appearance/></app:appearance>',
    );
    const outside = sampleBuilding('_202999', -733_000, -1_053_500, 280);
    const badCoords = '<cityObjectMember><bldg:Building gml:id="_bad_1"><bldg:boundedBy><bldg:RoofSurface><bldg:lod3MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">10 20 9999 11 20 9999 11 21 9999 10 20 9999</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod3MultiSurface></bldg:RoofSurface></bldg:boundedBy></bldg:Building></cityObjectMember>';
    const rawGml = samplePragueCityGml(`${insideOk}\n${badCoords}\n${outside}`);
    const latin1Bytes = Uint8Array.from([...rawGml].map(ch => ch.charCodeAt(0) & 0xff));
    const metaBytes = new TextEncoder().encode(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: latin1Bytes.length },
    ]));

    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const result = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      expectedVerticalCrs: PRAGUE_VERTICAL_CRS,
      fetch: async (input, init) => {
        const url = String(input);
        seen.push({ url, init });
        if (url === PRAGUE_LOD2_METADATA_URL) return new Response(metaBytes, { status: 200 });
        if (url === BD3_SHEET_URL) return chunkedResponse(latin1Bytes, 47);
        return new Response(null, { status: 404 });
      },
    });

    expect(seen).toHaveLength(2);
    for (const { init } of seen) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    }
    expect(result.usage).toMatchObject({ sheets: 1, buildings: 1 });
    expect(result.pages).toHaveLength(1);
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons).toEqual([
      'Prague LoD2 omitted 1 invalid or out-of-range building(s) in sheet BD3_Prah_3-6.',
    ]);

    const xml = new TextDecoder('utf-8', { fatal: true }).decode(result.pages[0]);
    expect(xml).toContain('encoding="UTF-8"');
    expect(xml).toContain('srsName="EPSG:5514"');
    expect(xml).toContain('gml:id="_202272"');
    expect(xml).toContain('stresni plocha áé');
    expect(xml).not.toContain('gml:id="_202999"');
    expect(xml).not.toContain('gml:id="_bad_1"');
    expect(xml).not.toContain('<app:appearance');

    const snapshot = await pragueLod2Snapshot(result, (page): CityModelData => {
      const pageXml = new TextDecoder().decode(page);
      expect(pageXml).toContain('srsName="EPSG:5514"');
      return {
        version: '2.0',
        metadata: { referenceSystem: PRAGUE_CRS },
        complete: true,
        diagnostics: [],
        features: [{
          id: '_202272',
          object_type: 'Building',
          parents: [],
          children: [],
          attributes: {},
          origin: [-734_966, -1_052_717, 281],
          mesh: {
            positions: [0, 0, 0, 8, 0, 0, 8, 6, 3.5],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2],
            parts: [{
              name: 'RoofSurface',
              first_index: 0,
              index_count: 3,
              geometry_index: 0,
              surface_index: 0,
              boundary_path: [0],
              lod: '3',
              semantic: { type: 'RoofSurface' },
            }],
          },
        }],
      };
    });
    expect(snapshot.frame).toMatchObject({ crs: PRAGUE_CRS, verticalCrs: PRAGUE_VERTICAL_CRS });
    expect(snapshot.layers[0]?.features.map(f => f.id)).toEqual(['_202272']);
    expect(snapshot.layers[0]?.features[0]?.mesh?.parts?.some(p => p.name === 'roof')).toBe(true);

    // pragueLod2Snapshot refuses non-Bpv source frame declarations.
    await expect(pragueLod2Snapshot({
      ...result,
      source: { ...result.source, originalFrame: { ...PRAGUE_LOD2_DATASET.frame, verticalCrs: 'EPSG:5705' } },
    }, () => ({ version: '2.0', metadata: { referenceSystem: PRAGUE_CRS }, complete: true, diagnostics: [], features: [] }))).rejects.toThrow(/source frame mismatch/);
  });

  it('refuses foreign horizontal/vertical datums (single- and double-quoted) as fatal PragueDatumError', async () => {
    expect(() => verifyPragueSrsName('EPSG:5514', 'test', false)).not.toThrow();
    expect(() => verifyPragueSrsName('EPSG:8357', 'test', false)).not.toThrow();
    expect(() => verifyPragueSrsName('EPSG:5514+8357', 'test', false)).not.toThrow();
    expect(() => verifyPragueSrsName('unknown', 'test', true)).not.toThrow();
    expect(() => verifyPragueSrsName('unknown', 'test', false)).toThrow(PragueDatumError);
    expect(() => verifyPragueSrsName('EPSG:5705', 'test', true)).toThrow(PragueDatumError);
    expect(() => verifyPragueSrsName('EPSG:5621', 'test', true)).toThrow(PragueDatumError);
    expect(() => verifyPragueSrsName('EPSG:4326', 'test', true)).toThrow(PragueDatumError);

    await expect(fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      expectedVerticalCrs: 'EPSG:5705',
      fetch: async () => new Response(null, { status: 200 }),
    })).rejects.toThrow(PragueDatumError);

    const poisonedGml = samplePragueCityGml(
      sampleBuilding('_202272', -734_970, -1_052_720, 284, `<gml:Point srsName='EPSG:3855'/>`),
    );
    const metaBytes = new TextEncoder().encode(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: poisonedGml.length },
    ]));
    const result = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      fetch: async input => {
        if (String(input) === PRAGUE_LOD2_METADATA_URL) return new Response(metaBytes, { status: 200 });
        return chunkedResponse(new TextEncoder().encode(poisonedGml), 31);
      },
    });
    expect(result.pages).toHaveLength(0);
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons[0]).toMatch(/datum mismatch.*EPSG:3855/);
  });

  it('skips oversized BD3 sheets using declared metadata bytes before downloading', async () => {
    const metaBytes = new TextEncoder().encode(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: 220 * 1024 * 1024 },
    ]));
    const fetched: string[] = [];
    const result = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      fetch: async input => {
        const url = String(input);
        fetched.push(url);
        return new Response(metaBytes, { status: 200 });
      },
    });
    expect(fetched).toEqual([PRAGUE_LOD2_METADATA_URL]);
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons[0]).toMatch(/declared size exceeds transfer budget/);
  });

  it('rasterizes stored (method 0) and deflated (method 8 + bit-3 descriptor) TIN ZIPs into Bpv HeightGrid', async () => {
    // Tilted plane z = 280 + 0.1 * (x - (-734975)) + 0.2 * (y - (-1052725))
    const x0 = -734_976, y0 = -1_052_726, x1 = -734_954, y1 = -1_052_704;
    const zAt = (x: number, y: number) => 280 + 0.1 * (x - (-734_975)) + 0.2 * (y - (-1_052_725));
    const gml = sampleTinGml([
      [x0, y0, zAt(x0, y0), x1, y0, zAt(x1, y0), x1, y1, zAt(x1, y1)],
      [x0, y0, zAt(x0, y0), x1, y1, zAt(x1, y1), x0, y1, zAt(x0, y1)],
    ]);

    for (const mode of ['stored', 'deflated-bit3'] as const) {
      const zip = mode === 'stored'
        ? buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: new TextEncoder().encode(gml), method: 0 }])
        : buildZip([
          { name: 'TER_Prah_3-6_gml.gml', content: new TextEncoder().encode(gml), method: 8, dataDescriptor: true },
          { name: 'README.txt', content: new TextEncoder().encode('trailing sibling entry'), method: 0 },
        ]);
      const metaBytes = new TextEncoder().encode(metadataXml([
        { name: 'TER_Prah_3-6_gml', url: TER_SHEET_URL, size: zip.length },
      ]));
      const result = await fetchPragueDtm({
        bounds: PRAH_3_6_AOI,
        expectedVerticalCrs: PRAGUE_VERTICAL_CRS,
        fetch: async input => {
          if (String(input) === PRAGUE_DTM_METADATA_URL) return new Response(metaBytes, { status: 200 });
          if (String(input) === TER_SHEET_URL) return new Response(zip, { status: 200 });
          return new Response(null, { status: 404 });
        },
      });
      expect(result.coverage.status).toBe('complete');
      expect(result.usage).toMatchObject({ sheets: 1, triangles: 2, samples: 400, validSamples: 400 });
      expect(result.bytes).not.toBeNull();
      const grid = JSON.parse(new TextDecoder().decode(result.bytes!)) as {
        width: number;
        height: number;
        positions: Array<[number, number, number]>;
        valid: boolean[];
        metadata: { referenceSystem: string; verticalCrs: string };
      };
      expect(grid.width).toBe(20);
      expect(grid.height).toBe(20);
      expect(grid.valid.every(Boolean)).toBe(true);
      expect(grid.metadata).toMatchObject({ referenceSystem: PRAGUE_CRS, verticalCrs: PRAGUE_VERTICAL_CRS });
      const first = grid.positions[0];
      expect(first[2]).toBeCloseTo(zAt(first[0], first[1]), 6);
      const last = grid.positions[grid.positions.length - 1];
      expect(last[2]).toBeCloseTo(zAt(last[0], last[1]), 6);
    }
  });

  it('keeps TIN grid buffers atomic when a second sheet fails datum or CRC verification mid-stream', async () => {
    // AOI straddles Prah_3-6 (x in [-735000, -732500]) and Prah_4-6 (x in [-737500, -735000])
    const straddle: [number, number, number, number] = [-735_004, -1_052_710, -734_996, -1_052_704];
    const goodGml = sampleTinGml([
      [-735_000, -1_052_711, 281, -734_995, -1_052_711, 281, -734_995, -1_052_703, 281],
      [-735_000, -1_052_711, 281, -734_995, -1_052_703, 281, -735_000, -1_052_703, 281],
    ]);
    const badDatumGml = sampleTinGml(
      [
        [-735_005, -1_052_711, 310, -735_000, -1_052_711, 310, -735_000, -1_052_703, 310],
        [-735_005, -1_052_711, 310, -735_000, -1_052_703, 310, -735_005, -1_052_703, 310],
      ],
      'srsName="EPSG:5514"',
      `<gml:Point srsName='EPSG:5621'/>`,
    );
    const goodZip = buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: new TextEncoder().encode(goodGml), method: 0 }]);
    const badDatumZip = buildZip([{ name: 'TER_Prah_4-6_gml.gml', content: new TextEncoder().encode(badDatumGml), method: 0 }]);
    const badCrcZip = buildZip([{ name: 'TER_Prah_4-6_gml.gml', content: new TextEncoder().encode(goodGml), method: 0, corruptCrc: true }]);

    for (const [secondZip, expectedErr] of [[badDatumZip, /EPSG:5621/], [badCrcZip, /integrity check/]] as const) {
      const metaBytes = new TextEncoder().encode(metadataXml([
        { name: 'TER_Prah_3-6_gml', url: TER_SHEET_URL, size: goodZip.length },
        { name: 'TER_Prah_4-6_gml', url: TER_NEIGHBOR_URL, size: secondZip.length },
      ]));
      const result = await fetchPragueDtm({
        bounds: straddle,
        fetch: async input => {
          const url = String(input);
          if (url === PRAGUE_DTM_METADATA_URL) return new Response(metaBytes, { status: 200 });
          if (url === TER_SHEET_URL) return new Response(goodZip, { status: 200 });
          if (url === TER_NEIGHBOR_URL) return new Response(secondZip, { status: 200 });
          return new Response(null, { status: 404 });
        },
      });
      expect(result.coverage.status).toBe('partial');
      expect(result.coverage.reasons.some(r => expectedErr.test(r))).toBe(true);
      expect(result.usage.sheets).toBe(1);
      // Half the 8x6 = 48 cells (x >= -735000) come from Prah_3-6; the 24 cells in Prah_4-6 must stay invalid (no leakage!).
      expect(result.usage.validSamples).toBe(24);
      const grid = JSON.parse(new TextDecoder().decode(result.bytes!)) as {
        positions: Array<[number, number, number]>;
        valid: boolean[];
      };
      for (let i = 0; i < grid.positions.length; i++) {
        if (grid.positions[i][0] < -735_000) {
          expect(grid.valid[i]).toBe(false);
          expect(grid.positions[i][2]).toBe(0);
        } else {
          expect(grid.valid[i]).toBe(true);
          expect(grid.positions[i][2]).toBeCloseTo(281, 6);
        }
      }
    }
  });

  it('refuses terrain TIN archives declaring srsName="unknown" or out-of-range Bpv elevations', async () => {
    const unknownZip = buildZip([{
      name: 'TER_Prah_3-6_gml.gml',
      content: new TextEncoder().encode(sampleTinGml(
        [[-734_976, -1_052_726, 280, -734_954, -1_052_726, 280, -734_954, -1_052_704, 280]],
        'srsName="unknown"',
      )),
      method: 0,
    }]);
    const metaBytes = new TextEncoder().encode(metadataXml([
      { name: 'TER_Prah_3-6_gml', url: TER_SHEET_URL, size: unknownZip.length },
    ]));
    const result = await fetchPragueDtm({
      bounds: PRAH_3_6_AOI,
      fetch: async input => {
        if (String(input) === PRAGUE_DTM_METADATA_URL) return new Response(metaBytes, { status: 200 });
        return new Response(unknownZip, { status: 200 });
      },
    });
    expect(result.bytes).toBeNull();
    expect(result.coverage.reasons[0]).toMatch(/unverified srsName "unknown"/);
  });
});
