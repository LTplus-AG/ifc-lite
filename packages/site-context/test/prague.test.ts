/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { crc32, deflateRawSync } from 'node:zlib';
import { createCrsEngine } from '@ifc-lite/geo';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseContextCatalog } from '../src/catalog/validate.js';
import type { CityModelData } from '../src/city-model.js';
import { planContext, WORLDWIDE_CONTEXT_CATALOG } from '../src/index.js';
import {
  assertPinnedPragueUrl,
  parseIprMetadataCatalog,
  PRAGUE_CRS,
  PRAGUE_DTM_CATALOG_URL,
  PRAGUE_DTM_DATASET,
  PRAGUE_DTM_METADATA_URL,
  PRAGUE_LOD2_CATALOG_URL,
  PRAGUE_LOD2_DATASET,
  PRAGUE_LOD2_METADATA_URL,
  PRAGUE_NATIVE_BOUNDS,
  PRAGUE_VERTICAL_CRS,
  PRAGUE_WGS84_BOUNDS,
  sm5SheetBounds,
  sm5SheetsForBounds,
} from '../src/providers/prague/catalog.js';
import { fetchPragueDtm } from '../src/providers/prague/dtm.js';
import { streamCropPragueGml } from '../src/providers/prague/gml-crop.js';
import { fetchPragueLod2, pragueLod2Snapshot } from '../src/providers/prague/lod2.js';
import { createXmlTagScanner, PragueDatumError, pragueRequest, verifyPragueSrsName } from '../src/providers/prague/request.js';
import { parseZipCentralDirectory, streamSingleGmlZip } from '../src/providers/prague/zip.js';

const PRAH_3_6_AOI: [number, number, number, number] = [-734_975, -1_052_725, -734_955, -1_052_705];
const BD3_SHEET_URL = 'https://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data';
const BD3_NEIGHBOR_URL = 'https://www.arcgis.com/sharing/rest/content/items/aaaa1111bbbb2222cccc3333dddd4444/data';
const TER_SHEET_URL = 'https://www.arcgis.com/sharing/rest/content/items/9bbf37b329034138afe71c0368f0673b/data';
const TER_NEIGHBOR_URL = 'https://www.arcgis.com/sharing/rest/content/items/11111111222233334444555566667777/data';

interface ZipInputEntry {
  name: string;
  content: Uint8Array;
  method?: number;
  flags?: number;
  corruptCrc?: boolean;
  dataDescriptor?: boolean;
  diskStart?: number;
  overrideLocalName?: string;
  overrideUncompressed?: number;
  overrideLocalUncompressed?: number;
}

function buildZip(entries: readonly ZipInputEntry[], opts?: { disk?: number; cdGap?: number }): Uint8Array<ArrayBuffer> {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 0;
    const flags = entry.flags ?? (entry.dataDescriptor ? 0x8 : 0);
    const raw = Buffer.from(entry.content);
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const checksum = entry.corruptCrc ? ((crc32(raw) ^ 0xff) >>> 0) : crc32(raw);
    const cdNameBuf = Buffer.from(entry.name);
    const localNameBuf = Buffer.from(entry.overrideLocalName ?? entry.name);
    const uncompressed = entry.overrideUncompressed ?? raw.length;
    const localUncompressed = entry.overrideLocalUncompressed ?? uncompressed;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE((flags & 0x8) ? 0 : checksum, 14);
    local.writeUInt32LE((flags & 0x8) ? 0 : compressed.length, 18);
    local.writeUInt32LE((flags & 0x8) ? 0 : localUncompressed, 22);
    local.writeUInt16LE(localNameBuf.length, 26);

    const desc = (flags & 0x8) ? Buffer.alloc(16) : Buffer.alloc(0);
    if (desc.length) {
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(checksum, 4);
      desc.writeUInt32LE(compressed.length, 8);
      desc.writeUInt32LE(uncompressed, 12);
    }

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(uncompressed, 24);
    cd.writeUInt16LE(cdNameBuf.length, 28);
    cd.writeUInt16LE(entry.diskStart ?? 0, 34);
    cd.writeUInt32LE(offset, 42);

    localParts.push(local, localNameBuf, compressed, desc);
    cdParts.push(cd, cdNameBuf);
    offset += local.length + localNameBuf.length + compressed.length + desc.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const gap = opts?.cdGap ? Buffer.alloc(opts.cdGap) : Buffer.alloc(0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts?.disk ?? 0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...localParts, cdBuf, gap, eocd]));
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
    </bldg:Building>
  </cityObjectMember>`;
}

function samplePragueCityGml(
  body: string,
  srsAttr = 'srsName="unknown"',
  encoding = 'ISO-8859-1',
  envelope = '-735000 -1054000 264 -732500 -1052000 320',
  closeModel = '</CityModel>',
): string {
  const [lx, ly, lz, ux, uy, uz] = envelope.split(' ');
  return `<?xml version="1.0" encoding="${encoding}"?>
<!-- Prague's CityGRID export -->
<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:app="http://www.opengis.net/citygml/appearance/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope ${srsAttr} srsDimension="3"><gml:lowerCorner>${lx} ${ly} ${lz}</gml:lowerCorner><gml:upperCorner>${ux} ${uy} ${uz}</gml:upperCorner></gml:Envelope></gml:boundedBy>
  ${body}
${closeModel}`;
}

function sampleTinGml(
  triangles: Array<[number, number, number, number, number, number, number, number, number]>,
  srsAttr = 'srsName="EPSG:5514"',
  suffix = '',
  extraPatches = '',
): string {
  const patches = triangles.map(([ax, ay, az, bx, by, bz, cx, cy, cz]) =>
    `<gml:Triangle><gml:exterior><gml:LinearRing><gml:posList>${ax} ${ay} ${az} ${bx} ${by} ${bz} ${cx} ${cy} ${cz} ${ax} ${ay} ${az}</gml:posList></gml:LinearRing></gml:exterior></gml:Triangle>`,
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:dem="http://www.opengis.net/citygml/relief/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope ${srsAttr} srsDimension="3"><gml:lowerCorner>-735000 -1054000 264</gml:lowerCorner><gml:upperCorner>-732500 -1052000 314</gml:upperCorner></gml:Envelope></gml:boundedBy>
  <core:cityObjectMember><dem:TINRelief><dem:tin><gml:TriangulatedSurface ${srsAttr} srsDimension="3"><gml:trianglePatches>
    ${patches}
    ${extraPatches}
  </gml:trianglePatches></gml:TriangulatedSurface></dem:tin></dem:TINRelief></core:cityObjectMember>
  ${suffix}
</core:CityModel>`;
}

function chunkedResponse(bytes: Uint8Array, chunkSize: number, includeContentLength = true): Response {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
  const headers: Record<string, string> = includeContentLength ? { 'Content-Length': String(bytes.length) } : {};
  return new Response(stream, { status: 200, headers });
}

async function* asChunks(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, Math.min(bytes.length, i + size));
}

describe('Prague IPR Praha official LoD2/LoD3 buildings and bare-earth TIN DTM provider', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('registers degraded CC BY 4.0 catalog descriptors gated on prague-download-transport', () => {
    expect(PRAGUE_LOD2_CATALOG_URL).toContain('/en/data-and-services/');
    expect(PRAGUE_DTM_CATALOG_URL).toContain('/en/data-and-services/');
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
    expect(Math.hypot(projected[0] - (-734_875), projected[1] - (-1_052_625))).toBeLessThan(12.0);
    expect(sm5SheetsForBounds([projected[0], projected[1], projected[0] + 1, projected[1] + 1])).toEqual(['Prah_3-6']);

    const [west, south, east, north] = PRAGUE_NATIVE_BOUNDS;
    const corners = [
      crs?.toWgs84([west, south]),
      crs?.toWgs84([east, south]),
      crs?.toWgs84([west, north]),
      crs?.toWgs84([east, north]),
    ];
    if (corners.some(c => !c)) throw new Error('Prague native envelope corners did not project to WGS84');
    const lons = corners.map(c => c![0]);
    const lats = corners.map(c => c![1]);
    const exact: [number, number, number, number] = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
    expect(PRAGUE_WGS84_BOUNDS[0]).toBeLessThanOrEqual(exact[0]);
    expect(PRAGUE_WGS84_BOUNDS[1]).toBeLessThanOrEqual(exact[1]);
    expect(PRAGUE_WGS84_BOUNDS[2]).toBeGreaterThanOrEqual(exact[2]);
    expect(PRAGUE_WGS84_BOUNDS[3]).toBeGreaterThanOrEqual(exact[3]);
    expect(exact[0] - PRAGUE_WGS84_BOUNDS[0]).toBeLessThan(0.005);
    expect(exact[1] - PRAGUE_WGS84_BOUNDS[1]).toBeLessThan(0.005);
    expect(PRAGUE_WGS84_BOUNDS[2] - exact[2]).toBeLessThan(0.005);
    expect(PRAGUE_WGS84_BOUNDS[3] - exact[3]).toBeLessThan(0.005);
  });

  it('maps Czech SM5 1:5000 sheet keys, rejects duplicate catalog sheets, and enforces strict URL pinning', () => {
    expect(sm5SheetBounds('Prah_0-0')).toEqual([-727_500, -1_042_000, -725_000, -1_040_000]);
    expect(sm5SheetBounds('Prah_3-6')).toEqual([-735_000, -1_054_000, -732_500, -1_052_000]);
    expect(sm5SheetBounds('Bero_0-0')).toEqual([-752_500, -1_042_000, -750_000, -1_040_000]);
    expect(sm5SheetBounds('Cbro_9-1')).toEqual([-725_000, -1_044_000, -722_500, -1_042_000]);
    expect(sm5SheetBounds('Klad_0-8')).toEqual([-752_500, -1_038_000, -750_000, -1_036_000]);
    expect(sm5SheetBounds('Krav_1-8')).toEqual([-730_000, -1_038_000, -727_500, -1_036_000]);
    expect(sm5SheetBounds('Invalid_0-0')).toBeNull();
    expect(sm5SheetsForBounds([-735_010, -1_052_010, -734_990, -1_051_990])).toEqual([
      'Prah_3-5', 'Prah_3-6', 'Prah_4-5', 'Prah_4-6',
    ]);

    expect(() => assertPinnedPragueUrl(PRAGUE_LOD2_METADATA_URL, 'metadata')).not.toThrow();
    expect(() => assertPinnedPragueUrl(BD3_SHEET_URL, 'data')).not.toThrow();
    for (const [bad, kind] of [
      ['http://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://www.arcgis.com:443/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://www.arcgis.com:8443/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://user:pass@www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://@www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data?token=x', 'data'],
      ['https://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data?', 'data'],
      ['https://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data#', 'data'],
      [' https://www.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://www.arcgis.com\\sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://www.arcgis.com/SHARING/rest/content/items/e924eed62fd3444aa8b176301f478ecd/DATA', 'data'],
      ['https://www.arcgis.com/sharing/rest/content/items/E924EED62FD3444AA8B176301F478ECD/data', 'data'],
      ['https://iprpraha.maps.arcgis.com/sharing/rest/content/items/e924eed62fd3444aa8b176301f478ecd/data', 'data'],
      ['https://www.arcgis.com/sharing/rest/content/items/7e6316e95cfe4f36ae06bbfb687bf34b/info/metadata/metadata.xml', 'metadata'],
      ['https://iprpraha.maps.arcgis.com/sharing/rest/content/items/not-32-hex/info/metadata/metadata.xml', 'metadata'],
      ['not a url', 'metadata'],
    ] as const) {
      expect(() => assertPinnedPragueUrl(bad, kind)).toThrow();
    }

    expect(() => parseIprMetadataCatalog(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: 1000 },
      { name: 'BD3_Prah_3-6', url: BD3_NEIGHBOR_URL, size: 2000 },
    ]), 'buildings')).toThrow(/duplicate GML entry/);
    expect(() => parseIprMetadataCatalog('<!DOCTYPE x><metadata/>', 'buildings')).toThrow(/forbidden DTD/);
  });

  it('enforces anchored CRS/datum verification and catches >128-byte padded chunk-split srsName', async () => {
    for (const ok of [
      'EPSG:5514',
      'EPSG:8357',
      'EPSG:5514+8357',
      'EPSG:5514+EPSG:8357',
      'urn:ogc:def:crs:EPSG::5514',
      'urn:ogc:def:crs:EPSG:9.9:8357',
      'urn:ogc:def:crs:EPSG::5514+8357',
      'urn:ogc:def:crs,crs:EPSG::5514,crs:EPSG::8357',
      'https://www.opengis.net/def/crs/EPSG/0/5514',
      'https://www.opengis.net/def/crs-compound?1=https://www.opengis.net/def/crs/EPSG/0/5514&2=https://www.opengis.net/def/crs/EPSG/0/8357',
      'https://www.opengis.net/def/crs-compound?1=https://www.opengis.net/def/crs/EPSG/0/5514&amp;2=https://www.opengis.net/def/crs/EPSG/0/8357',
    ]) {
      expect(() => verifyPragueSrsName(ok, 'test', false)).not.toThrow();
    }
    for (const bad of [
      'EPSG:32633 5514 8357',
      'EPSG:4258+5514+8357',
      'EPSG:55140+83570',
      'S-JTSK (Ferro) / Krovak + Bpv',
      'EPSG:4326\n',
      'EPSG:5514\n',
      'urn:ogc:def:crs:EPSG:4326:5514',
      'EPSG:5705',
      'EPSG:5621',
    ]) {
      expect(() => verifyPragueSrsName(bad, 'test', true)).toThrow(PragueDatumError);
    }

    // Direct 1-char-at-a-time isolation of createXmlTagScanner with >128-byte padded srsName.
    const scanner = createXmlTagScanner('t', false);
    const paddedTag = `<gml:Point${' '.repeat(220)}srsName='EPSG:5621'/>`;
    expect(() => {
      for (const ch of paddedTag) scanner.feed(ch);
      scanner.flush();
    }).toThrow(PragueDatumError);

    // Non-Bpv expectedVerticalCrs assertion rejects immediately for both LoD2 and DTM.
    await expect(fetchPragueLod2({ bounds: PRAH_3_6_AOI, expectedVerticalCrs: 'EPSG:5705' })).rejects.toThrow(PragueDatumError);
    await expect(fetchPragueDtm({ bounds: PRAH_3_6_AOI, expectedVerticalCrs: 'EPSG:5705' })).rejects.toThrow(PragueDatumError);

    // Datum error at fetchPragueLod2 level omits the sheet and returns 0 pages with partial coverage.
    const poisonedAtFetch = new TextEncoder().encode(
      samplePragueCityGml(sampleBuilding('_202272', -734_970, -1_052_720, 284, `<gml:Point srsName='EPSG:3855'/>`)),
    );
    const datumFetchRes = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      fetch: async input => String(input) === PRAGUE_LOD2_METADATA_URL
        ? new Response(metadataXml([{ name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: poisonedAtFetch.length }]), { status: 200 })
        : chunkedResponse(poisonedAtFetch, 31),
    });
    expect(datumFetchRes.pages).toHaveLength(0);
    expect(datumFetchRes.coverage.status).toBe('partial');
    expect(datumFetchRes.coverage.reasons[0]).toMatch(/Prague LoD2 sheet BD3_Prah_3-6 omitted: .*datum mismatch/);

    // >128-byte padded chunk-split srsName + multiline srsName="EPSG:4326\n" in LoD2 stream.
    const pad = ' '.repeat(220);
    for (const attr of [`${pad}srsName="EPSG:4326\n"`, `${pad}srsName='EPSG:32633 5514 8357'`]) {
      const poisoned = samplePragueCityGml(sampleBuilding('_1', -734_970, -1_052_720, 284, `<gml:Point${attr}/>`));
      await expect(streamCropPragueGml(asChunks(new TextEncoder().encode(poisoned), 19), PRAH_3_6_AOI, () => {}))
        .rejects.toThrow(PragueDatumError);
    }

    // <!DOCTYPE in LoD2 stream is refused.
    const withDtd = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE CityModel [<!ENTITY a "x">]><CityModel xmlns="http://www.opengis.net/citygml/2.0"></CityModel>`;
    await expect(streamCropPragueGml(asChunks(new TextEncoder().encode(withDtd), 13), PRAH_3_6_AOI, () => {}))
      .rejects.toThrow(/forbidden DTD/);
  });

  it('stream-crops ISO-8859-1 and UTF-8 buildings, separates omission reasons, skips outside envelopes, and detects truncation', async () => {
    const insideOk = sampleBuilding(
      '_202272', -734_970, -1_052_720, 284,
      '<bldg:usage>stresni plocha \u00e1\u00e9</bldg:usage><app:appearance><app:Appearance/></app:appearance>',
    );
    const nonBuilding = '<cityObjectMember><veg:SolitaryVegetationObject gml:id="_v1"/></cityObjectMember>';
    const withComment = '<cityObjectMember><bldg:Building gml:id="_c1"><!-- inner comment --></bldg:Building></cityObjectMember>';
    const badCoords = '<cityObjectMember><bldg:Building gml:id="_bad_1"><bldg:boundedBy><bldg:RoofSurface><bldg:lod3MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">10 20 9999 11 20 9999 11 21 9999 10 20 9999</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod3MultiSurface></bldg:RoofSurface></bldg:boundedBy></bldg:Building></cityObjectMember>';
    const oversized = `<cityObjectMember><bldg:Building gml:id="_big">${'a'.repeat(2 * 1024 * 1024 + 10)}</bldg:Building></cityObjectMember>`;
    const rawGml = samplePragueCityGml(`${insideOk}\n${nonBuilding}\n${withComment}\n${badCoords}\n${oversized}`);
    const latin1Bytes = Uint8Array.from([...rawGml].map(ch => ch.charCodeAt(0) & 0xff));
    const metaBytes = new TextEncoder().encode(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: latin1Bytes.length },
    ]));

    const result = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      expectedVerticalCrs: PRAGUE_VERTICAL_CRS,
      fetch: async input => {
        const url = String(input);
        if (url === PRAGUE_LOD2_METADATA_URL) return new Response(metaBytes, { status: 200 });
        return chunkedResponse(latin1Bytes, 4096);
      },
    });
    expect(result.usage).toMatchObject({ sheets: 1, buildings: 1 });
    expect(result.coverage.reasons).toEqual([
      'Prague LoD2 skipped 1 non-building city object(s) in sheet BD3_Prah_3-6.',
      'Prague LoD2 omitted 1 member(s) with comments or processing instructions in sheet BD3_Prah_3-6.',
      'Prague LoD2 omitted 1 oversized member(s) (>2 MiB) in sheet BD3_Prah_3-6.',
      'Prague LoD2 omitted 1 building(s) with invalid or out-of-range coordinates in sheet BD3_Prah_3-6.',
    ]);
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(result.pages[0]);
    expect(xml).toContain('encoding="UTF-8"');
    expect(xml).toContain('stresni plocha áé');
    expect(xml).toContain('srsName="EPSG:5514"');

    // UTF-8 path + truncated stream (missing </CityModel>) + envelope skip reason.
    const utf8Trunc = new TextEncoder().encode(samplePragueCityGml(
      sampleBuilding('_utf8', -734_970, -1_052_720, 284, '<bldg:usage>střešní</bldg:usage>'),
      'srsName="EPSG:5514"', 'UTF-8', '-735000 -1054000 264 -732500 -1052000 320', '',
    ));
    const truncRes = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      fetch: async input => String(input) === PRAGUE_LOD2_METADATA_URL
        ? new Response(metadataXml([{ name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: utf8Trunc.length }]), { status: 200 })
        : chunkedResponse(utf8Trunc, 64),
    });
    expect(truncRes.usage.buildings).toBe(1);
    expect(new TextDecoder().decode(truncRes.pages[0])).toContain('střešní');
    expect(truncRes.coverage.reasons[0]).toMatch(/ended before CityModel close tag/);

    const farEnv = new TextEncoder().encode(samplePragueCityGml(
      sampleBuilding('_far', -734_970, -1_052_720, 284),
      'srsName="EPSG:5514"', 'UTF-8', '-730000 -1050000 264 -729000 -1049000 320',
    ));
    const skipRes = await fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      fetch: async input => String(input) === PRAGUE_LOD2_METADATA_URL
        ? new Response(metadataXml([{ name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: farEnv.length }]), { status: 200 })
        : new Response(farEnv, { status: 200 }),
    });
    expect(skipRes.pages).toHaveLength(0);
    expect(skipRes.coverage.reasons[0]).toMatch(/declared CityModel envelope lies outside requested bounds/);

    const snapshot = await pragueLod2Snapshot(result, (): CityModelData => ({
      version: '2.0',
      metadata: { referenceSystem: PRAGUE_CRS },
      complete: true,
      diagnostics: [],
      features: [{
        id: '_202272', object_type: 'Building', parents: [], children: [], attributes: {},
        origin: [-734_966, -1_052_717, 281],
        mesh: {
          positions: [0, 0, 0, 8, 0, 0, 8, 6, 3.5],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2],
          parts: [{ name: 'RoofSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '3', semantic: { type: 'RoofSurface' } }],
        },
      }],
    }));
    expect(snapshot.frame).toMatchObject({ crs: PRAGUE_CRS, verticalCrs: PRAGUE_VERTICAL_CRS });
    expect(snapshot.layers[0]?.features[0]?.mesh?.parts?.some(p => p.name === 'roof')).toBe(true);
    await expect(pragueLod2Snapshot({
      ...result,
      source: { ...result.source, originalFrame: { ...PRAGUE_LOD2_DATASET.frame, verticalCrs: 'EPSG:5705' } },
    }, () => ({ version: '2.0', metadata: { referenceSystem: PRAGUE_CRS }, complete: true, diagnostics: [], features: [] }))).rejects.toThrow(/source frame mismatch/);
  });

  it('applies 150 m halo sheet selection, deduplicates cross-sheet IDs, and stops cleanly at object cap without fetching extra sheets', async () => {
    // AOI is inside Prah_3-6, 20 m east of the Prah_4-6 boundary (-735000) -> 150 m halo includes Prah_4-6!
    const nearEdge: [number, number, number, number] = [-734_980, -1_052_720, -734_960, -1_052_700];
    const shared = sampleBuilding('_shared', -734_975, -1_052_715, 284);
    const unique = sampleBuilding('_only_prah46', -734_972, -1_052_712, 284);
    const gml1 = new TextEncoder().encode(samplePragueCityGml(shared, 'srsName="EPSG:5514"', 'UTF-8'));
    const gml2 = new TextEncoder().encode(samplePragueCityGml(`${shared}\n${unique}`, 'srsName="EPSG:5514"', 'UTF-8'));
    const meta = new TextEncoder().encode(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: gml1.length },
      { name: 'BD3_Prah_4-6', url: BD3_NEIGHBOR_URL, size: gml2.length },
    ]));
    const dedupe = await fetchPragueLod2({
      bounds: nearEdge,
      fetch: async input => {
        const url = String(input);
        if (url === PRAGUE_LOD2_METADATA_URL) return new Response(meta, { status: 200 });
        if (url === BD3_SHEET_URL) return new Response(gml1, { status: 200 });
        return new Response(gml2, { status: 200 });
      },
    });
    expect(dedupe.coverage.status).toBe('complete');
    expect(dedupe.usage).toMatchObject({ sheets: 2, buildings: 2 });

    // Exceeding PRAGUE_MAX_OBJECTS (3000) stops cleanly, keeps 3000 buildings with "truncated", and does NOT fetch sheet 2.
    const many = Array.from({ length: 3005 }, (_, i) => sampleBuilding(`_b${i}`, -734_975, -1_052_715, 284)).join('\n');
    const bigGml = new TextEncoder().encode(samplePragueCityGml(many, 'srsName="EPSG:5514"', 'UTF-8'));
    const fetched: string[] = [];
    const capped = await fetchPragueLod2({
      bounds: nearEdge,
      fetch: async input => {
        const url = String(input);
        fetched.push(url);
        if (url === PRAGUE_LOD2_METADATA_URL) {
          return new Response(metadataXml([
            { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: bigGml.length },
            { name: 'BD3_Prah_4-6', url: BD3_NEIGHBOR_URL, size: 1000 },
          ]), { status: 200 });
        }
        return new Response(bigGml, { status: 200 });
      },
    });
    expect(capped.usage.buildings).toBe(3000);
    expect(capped.pages.length).toBeGreaterThan(0);
    expect(capped.coverage.reasons.some(r => /truncated/.test(r))).toBe(true);
    expect(fetched).toEqual([PRAGUE_LOD2_METADATA_URL, BD3_SHEET_URL]);

    // Core sheets run before alphabetically earlier halo sheets so an oversized halo sheet cannot starve core.
    const nearNorth: [number, number, number, number] = [-734_900, -1_052_080, -734_880, -1_052_020];
    const coreBuilding = new TextEncoder().encode(samplePragueCityGml(
      sampleBuilding('_core', -734_895, -1_052_060, 284), 'srsName="EPSG:5514"', 'UTF-8',
    ));
    const order: string[] = [];
    const prioritized = await fetchPragueLod2({
      bounds: nearNorth,
      fetch: async input => {
        const url = String(input);
        order.push(url);
        if (url === PRAGUE_LOD2_METADATA_URL) {
          return new Response(metadataXml([
            // Prah_3-5 sorts alphabetically BEFORE Prah_3-6, and declares > 192 MiB!
            { name: 'BD3_Prah_3-5', url: BD3_NEIGHBOR_URL, size: 220 * 1024 * 1024 },
            { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: coreBuilding.length },
          ]), { status: 200 });
        }
        return new Response(coreBuilding, { status: 200 });
      },
    });
    expect(order).toEqual([PRAGUE_LOD2_METADATA_URL, BD3_SHEET_URL]);
    expect(prioritized.usage.buildings).toBe(1);
    expect(prioritized.coverage.reasons[0]).toMatch(/BD3_Prah_3-5 omitted: declared size exceeds transfer budget/);

    // Declared-size skip before download for both LoD2 and DTM.
    const dtmFetched: string[] = [];
    const oversizedDtm = await fetchPragueDtm({
      bounds: PRAH_3_6_AOI,
      fetch: async input => {
        dtmFetched.push(String(input));
        return new Response(metadataXml([
          { name: 'TER_Prah_3-6_gml', url: TER_SHEET_URL, size: 30 * 1024 * 1024 },
        ]), { status: 200 });
      },
    });
    expect(dtmFetched).toEqual([PRAGUE_DTM_METADATA_URL]);
    expect(oversizedDtm.bytes).toBeNull();
    expect(oversizedDtm.coverage.reasons[0]).toMatch(/declared size exceeds transfer budget/);
  });

  it('handles header-phase timeout, mid-sheet timeout retention, deadline scaling, caller aborts, and budgets deterministically', async () => {
    vi.useFakeTimers();
    const nearEdge: [number, number, number, number] = [-734_980, -1_052_720, -734_960, -1_052_700];
    const gml1 = new TextEncoder().encode(samplePragueCityGml(sampleBuilding('_first', -734_975, -1_052_715, 284), 'srsName="EPSG:5514"', 'UTF-8'));
    const meta = new TextEncoder().encode(metadataXml([
      { name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: gml1.length },
      { name: 'BD3_Prah_4-6', url: BD3_NEIGHBOR_URL, size: 1000 },
    ]));

    // 1. Header-phase stall on sheet 2 (fetch never resolves) retains sheet 1 pages deterministically.
    const headerTimeoutPromise = fetchPragueLod2({
      bounds: nearEdge,
      timeoutMs: 100,
      fetch: async input => {
        const url = String(input);
        if (url === PRAGUE_LOD2_METADATA_URL) return new Response(meta, { status: 200 });
        if (url === BD3_SHEET_URL) return new Response(gml1, { status: 200 });
        return new Promise<Response>(() => {});
      },
    });
    await vi.advanceTimersByTimeAsync(150);
    const headerTimedOut = await headerTimeoutPromise;
    expect(headerTimedOut.usage.buildings).toBe(1);
    expect(headerTimedOut.pages).toHaveLength(1);
    expect(headerTimedOut.coverage.status).toBe('partial');
    expect(headerTimedOut.coverage.reasons[0]).toMatch(/timed out while reading sheet BD3_Prah_4-6; sheet omitted; earlier pages retained/);

    // 2. Mid-sheet timeout retains buildings already parsed from the stalling sheet.
    const midPrefix = new TextEncoder().encode(samplePragueCityGml(
      sampleBuilding('_mid_kept', -734_975, -1_052_715, 284), 'srsName="EPSG:5514"', 'UTF-8', '-735000 -1054000 264 -732500 -1052000 320', '',
    ));
    let sentPrefix = false;
    const midTimeoutPromise = fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      timeoutMs: 100,
      fetch: async input => {
        if (String(input) === PRAGUE_LOD2_METADATA_URL) {
          return new Response(metadataXml([{ name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: midPrefix.length + 500 }]), { status: 200 });
        }
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sentPrefix) {
              sentPrefix = true;
              controller.enqueue(midPrefix);
              return;
            }
            return new Promise(() => {});
          },
        }), { status: 200 });
      },
    });
    await vi.advanceTimersByTimeAsync(150);
    const midTimedOut = await midTimeoutPromise;
    expect(midTimedOut.usage.buildings).toBe(1);
    expect(midTimedOut.pages).toHaveLength(1);
    expect(midTimedOut.coverage.reasons[0]).toMatch(/timed out mid-sheet BD3_Prah_3-6; partial sample retained/);

    // 3. Byte-scaled deadline allows >30 s for a 100 MiB declared sheet before timing out around ~80 s.
    let resolveLateSheet!: (res: Response) => void;
    const scaledPromise = fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      fetch: async input => {
        if (String(input) === PRAGUE_LOD2_METADATA_URL) {
          return new Response(metadataXml([{ name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: 100 * 1024 * 1024 }]), { status: 200 });
        }
        return new Promise<Response>(resolve => { resolveLateSheet = resolve; });
      },
    });
    await vi.advanceTimersByTimeAsync(40_000);
    resolveLateSheet(new Response(gml1, { status: 200 }));
    const scaledResult = await scaledPromise;
    expect(scaledResult.usage.buildings).toBe(1);
    expect(scaledResult.coverage.status).toBe('complete');

    // 4. Mid-flight caller abort rejects immediately with caller's abort reason.
    const midAbort = new AbortController();
    const midAbortPromise = fetchPragueLod2({
      bounds: PRAH_3_6_AOI,
      signal: midAbort.signal,
      fetch: async input => {
        if (String(input) === PRAGUE_LOD2_METADATA_URL) {
          return new Response(metadataXml([{ name: 'BD3_Prah_3-6', url: BD3_SHEET_URL, size: 1000 }]), { status: 200 });
        }
        return new Promise<Response>(() => {});
      },
    });
    const handledAbort = midAbortPromise.catch(error => error);
    await vi.advanceTimersByTimeAsync(10);
    midAbort.abort(new Error('mid-flight-cancel'));
    expect(await handledAbort).toEqual(new Error('mid-flight-cancel'));

    vi.useRealTimers();

    // 5. Pre-aborted caller AbortSignal rejects immediately before arming timers.
    const abort = new AbortController();
    abort.abort(new Error('caller-cancelled'));
    await expect(fetchPragueLod2({ bounds: PRAH_3_6_AOI, signal: abort.signal })).rejects.toThrow('caller-cancelled');

    // Bounds RangeError guards.
    for (const badBounds of [
      [-734_955, -1_052_725, -734_975, -1_052_705],
      [-735_000, -1_054_000, -733_500, -1_052_500],
      [0, 0, 100, 100],
      [NaN, -1_052_725, -734_955, -1_052_705],
    ] as Array<[number, number, number, number]>) {
      await expect(fetchPragueLod2({ bounds: badBounds })).rejects.toThrow(RangeError);
    }

    // Request budget, Content-Length precheck, and streaming byte overflow (without Content-Length).
    const reqCtx = pragueRequest({
      bounds: PRAH_3_6_AOI,
      fetch: async () => new Response('ok', { status: 200 }),
    }, 1, 10, 'no-store');
    try {
      await reqCtx.client.getBytes(PRAGUE_LOD2_METADATA_URL, 10, 'metadata');
      await expect(reqCtx.client.getBytes(PRAGUE_LOD2_METADATA_URL, 10, 'metadata')).rejects.toThrow(/request budget/);
    } finally {
      reqCtx.dispose();
    }

    const clCtx = pragueRequest({
      bounds: PRAH_3_6_AOI,
      fetch: async () => new Response(new Uint8Array(5), { status: 200, headers: { 'Content-Length': '99999' } }),
    }, 2, 100, 'no-store');
    try {
      await expect(clCtx.client.getBytes(BD3_SHEET_URL, 100, 'data')).rejects.toThrow(/exceeds transfer budget/);
    } finally {
      clCtx.dispose();
    }

    const streamCapCtx = pragueRequest({
      bounds: PRAH_3_6_AOI,
      fetch: async () => chunkedResponse(new Uint8Array(50), 20, false),
    }, 2, 30, 'no-store');
    try {
      await expect(streamCapCtx.client.getBytes(BD3_SHEET_URL, 30, 'data')).rejects.toThrow(/exceeded byte budget/);
    } finally {
      streamCapCtx.dispose();
    }
  });

  it('rasterizes stored and deflated TIN ZIPs, counts non-triangle posLists, and flags zero-triangle sheets', async () => {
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
        fetch: async input => String(input) === PRAGUE_DTM_METADATA_URL
          ? new Response(metaBytes, { status: 200 })
          : new Response(zip, { status: 200 }),
      });
      expect(result.coverage.status).toBe('complete');
      expect(result.usage).toMatchObject({ sheets: 1, triangles: 2, samples: 400, validSamples: 400 });
      const grid = JSON.parse(new TextDecoder().decode(result.bytes!)) as {
        positions: Array<[number, number, number]>;
        valid: boolean[];
        metadata: { referenceSystem: string; verticalCrs: string; interpolation: string };
      };
      expect(grid.metadata).toMatchObject({ referenceSystem: PRAGUE_CRS, verticalCrs: PRAGUE_VERTICAL_CRS });
      expect(grid.positions[0][2]).toBeCloseTo(zAt(grid.positions[0][0], grid.positions[0][1]), 6);
    }

    // Non-triangle posList + zero-triangle sheet reasons.
    const emptyTinZip = buildZip([{
      name: 'TER_Prah_3-6_gml.gml',
      content: new TextEncoder().encode(sampleTinGml([], 'srsName="EPSG:5514"', '', '<gml:posList>1 2 3 4 5 6</gml:posList>')),
      method: 0,
    }]);
    const emptyRes = await fetchPragueDtm({
      bounds: PRAH_3_6_AOI,
      fetch: async input => String(input) === PRAGUE_DTM_METADATA_URL
        ? new Response(metadataXml([{ name: 'TER_Prah_3-6_gml', url: TER_SHEET_URL, size: emptyTinZip.length }]), { status: 200 })
        : new Response(emptyTinZip, { status: 200 }),
    });
    expect(emptyRes.bytes).toBeNull();
    expect(emptyRes.coverage.reasons).toContain('Prague DTM sheet TER_Prah_3-6_gml skipped 1 non-triangle posList(s).');
    expect(emptyRes.coverage.reasons).toContain('Prague DTM sheet TER_Prah_3-6_gml contained no TIN triangles.');
  });

  it('keeps TIN grid buffers atomic when sheet 2 fails AFTER rasterizing triangles (deflated bad CRC & >64 KiB late datum)', async () => {
    const straddle: [number, number, number, number] = [-735_004, -1_052_710, -734_996, -1_052_704];
    const goodGml = sampleTinGml([
      [-735_000, -1_052_711, 281, -734_995, -1_052_711, 281, -734_995, -1_052_703, 281],
      [-735_000, -1_052_711, 281, -734_995, -1_052_703, 281, -735_000, -1_052_703, 281],
    ]);
    const sheet2Tris: Array<[number, number, number, number, number, number, number, number, number]> = [
      [-735_005, -1_052_711, 310, -735_000, -1_052_711, 310, -735_000, -1_052_703, 310],
      [-735_005, -1_052_711, 310, -735_000, -1_052_703, 310, -735_005, -1_052_703, 310],
    ];
    // Case A: Deflated sheet 2 with corrupt CRC fails AFTER streaming & rasterizing all triangles!
    const deflatedBadCrc = buildZip([{
      name: 'TER_Prah_4-6_gml.gml',
      content: new TextEncoder().encode(sampleTinGml(sheet2Tris)),
      method: 8,
      corruptCrc: true,
    }]);
    // Case B: Stored sheet 2 sized so the >128-byte padded foreign srsName tag literally straddles byte offset 65,536 (64 KiB chunk boundary)!
    const poisonedTag = `<gml:Point${' '.repeat(220)}srsName='EPSG:5621'/>`;
    const baseWithoutSuffix = sampleTinGml(sheet2Tris, 'srsName="EPSG:5514"', 'MARKER');
    const markerIdx = baseWithoutSuffix.indexOf('MARKER');
    const padLen = Math.max(10, 65_536 - markerIdx - 9 - 100);
    const chunkSpacer = `<!-- ${'x'.repeat(padLen)} -->`;
    const lateDatumGml = sampleTinGml(sheet2Tris, 'srsName="EPSG:5514"', `${chunkSpacer}${poisonedTag}`);
    const tagOffset = lateDatumGml.indexOf(poisonedTag);
    expect(tagOffset).toBeLessThan(65_536);
    expect(tagOffset + poisonedTag.length).toBeGreaterThan(65_536);
    const storedLateDatum = buildZip([{
      name: 'TER_Prah_4-6_gml.gml',
      content: new TextEncoder().encode(lateDatumGml),
      method: 0,
    }]);
    const goodZip = buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: new TextEncoder().encode(goodGml), method: 0 }]);

    for (const [secondZip, expectedErr] of [[deflatedBadCrc, /integrity check/], [storedLateDatum, /EPSG:5621/]] as const) {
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
          return new Response(secondZip, { status: 200 });
        },
      });
      expect(result.coverage.status).toBe('partial');
      expect(result.coverage.reasons.some(r => expectedErr.test(r))).toBe(true);
      expect(result.usage).toMatchObject({ sheets: 1, validSamples: 24 });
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

  it('refuses invalid TIN archives (DTD, missing/unknown srsName, out-of-range Bpv Z) and all hostile ZIP layouts', async () => {
    const tri = (z: number): [number, number, number, number, number, number, number, number, number] =>
      [-734_976, -1_052_726, z, -734_954, -1_052_726, z, -734_954, -1_052_704, z];
    for (const [gml, pattern] of [
      [`<?xml version="1.0"?><!DOCTYPE x><core:CityModel/>`, /forbidden DTD/],
      [sampleTinGml([tri(280)], 'srsName="unknown"'), /unverified srsName/],
      [sampleTinGml([tri(280)], ''), /did not declare an srsName/],
      [sampleTinGml([tri(20)]), /outside Bpv bounds/],
      [sampleTinGml([tri(900)]), /outside Bpv bounds/],
    ] as const) {
      const zip = buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: new TextEncoder().encode(gml), method: 0 }]);
      const res = await fetchPragueDtm({
        bounds: PRAH_3_6_AOI,
        fetch: async input => String(input) === PRAGUE_DTM_METADATA_URL
          ? new Response(metadataXml([{ name: 'TER_Prah_3-6_gml', url: TER_SHEET_URL, size: zip.length }]), { status: 200 })
          : new Response(zip, { status: 200 }),
      });
      expect(res.bytes).toBeNull();
      expect(res.coverage.reasons[0]).toMatch(pattern);
    }

    const drain = async (zip: Uint8Array, maxExpanded = 1024, sheetName = 'TER_Prah_3-6_gml') => {
      const ac = new AbortController();
      for await (const _chunk of streamSingleGmlZip(zip, maxExpanded, ac.signal, sheetName)) { /* drain */ }
    };
    const payload = new TextEncoder().encode('<x/>');

    // Truncated archive
    expect(() => parseZipCentralDirectory(new Uint8Array(10))).toThrow(/Truncated/);
    // Multi-disk EOCD
    expect(() => parseZipCentralDirectory(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload }], { disk: 1 }))).toThrow(/Unsupported/);
    // Gap between CD and EOCD
    expect(() => parseZipCentralDirectory(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload }], { cdGap: 4 }))).toThrow(/do not match EOCD/);
    // Entry count 0 and >64
    expect(() => parseZipCentralDirectory(buildZip([]))).toThrow(/Unsupported/);
    expect(() => parseZipCentralDirectory(buildZip(Array.from({ length: 65 }, (_, i) => ({ name: `f${i}.txt`, content: payload }))))).toThrow(/Unsupported/);
    // Multi-disk entry (diskStart !== 0)
    expect(() => parseZipCentralDirectory(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, diskStart: 1 }]))).toThrow(/multi-disk/);
    // Encrypted/unsupported flags
    expect(() => parseZipCentralDirectory(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, flags: 0x1 }]))).toThrow(/flags/);
    // ZIP64 marker in entry
    expect(() => parseZipCentralDirectory(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, overrideUncompressed: 0xffffffff }]))).toThrow(/ZIP64/);
    // >1 GML entry
    await expect(drain(buildZip([
      { name: 'TER_Prah_3-6_gml.gml', content: payload },
      { name: 'extra.gml', content: payload },
    ]))).rejects.toThrow(/exactly one GML/);
    // Filename not pinned to sheet
    await expect(drain(buildZip([{ name: 'other.gml', content: payload }]))).rejects.toThrow(/does not match expected sheet/);
    // Stored (method 0) CRC-32 refusal via shared crc32Bytes.
    await expect(drain(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, method: 0, corruptCrc: true }]))).rejects.toThrow(/integrity check/);
    // Local header disagrees with CD (filename mismatch and size mismatch).
    await expect(drain(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, overrideLocalName: 'TER_Prah_9-9_gml.gml' }]))).rejects.toThrow(/disagrees with central directory/);
    await expect(drain(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, overrideLocalUncompressed: payload.length + 1 }]))).rejects.toThrow(/local header sizes or CRC disagree/);
    // Expanded-size cap exceeded
    await expect(drain(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: new Uint8Array(2000) }]), 1024)).rejects.toThrow(/expanded byte budget/);
    // Unsupported compression method
    await expect(drain(buildZip([{ name: 'TER_Prah_3-6_gml.gml', content: payload, method: 9 }]))).rejects.toThrow(/compression method 9/);
  });

  it('registers degraded Prague datasets in WORLDWIDE_CONTEXT_CATALOG and gates planning on prague-download-transport', () => {
    const lod2 = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.datasetId === 'prague-lod2');
    const dtm = WORLDWIDE_CONTEXT_CATALOG.datasets.find(d => d.datasetId === 'prague-dtm');
    expect(lod2?.status).toBe('degraded');
    expect(dtm?.status).toBe('degraded');

    const bounds: [number, number, number, number] = [14.42, 50.07, 14.44, 50.09];
    const withoutTransport = planContext({
      bounds,
      layers: ['buildings', 'terrain'],
      availableAdapters: ['prague-lod2', 'prague-dtm', 'copernicus-elevation-v1', 'footprint-preview-v1'],
      availableCapabilities: ['citygml-2.0', 'height-grid', 'elevation-relay', 'footprint-service'],
    }, WORLDWIDE_CONTEXT_CATALOG);
    for (const layer of withoutTransport.layers) {
      expect(layer.patches.flatMap(p => p.choices.map(c => c.providerId))).not.toContain('ipr-praha');
    }

    const withTransport = planContext({
      bounds,
      layers: ['buildings', 'terrain'],
      availableAdapters: ['prague-lod2', 'prague-dtm', 'copernicus-elevation-v1', 'footprint-preview-v1'],
      availableCapabilities: ['citygml-2.0', 'height-grid', 'prague-download-transport', 'elevation-relay', 'footprint-service'],
    }, WORLDWIDE_CONTEXT_CATALOG);
    expect(withTransport.layers.find(l => l.kind === 'buildings')?.patches[0].choices[0].datasetId).toBe('prague-lod2');
    expect(withTransport.layers.find(l => l.kind === 'terrain')?.patches[0].choices[0].datasetId).toBe('prague-dtm');
  });
});
