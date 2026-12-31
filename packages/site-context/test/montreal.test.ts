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

function singleZip(name: string, text: string): Uint8Array<ArrayBuffer> {
  const bytes = Buffer.from(text);
  const compressed = deflateRawSync(bytes);
  const start = Buffer.alloc(30);
  const directory = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  for (const [record, offset] of [[start, 0], [directory, 2]] as const) {
    record.writeUInt16LE(20, offset + 4);
    record.writeUInt16LE(8, offset + 8);
    record.writeUInt32LE(crc32(bytes), offset + 14);
    record.writeUInt32LE(compressed.length, offset + 18);
    record.writeUInt32LE(bytes.length, offset + 22);
    record.writeUInt16LE(name.length, offset + 26);
  }
  start.writeUInt32LE(0x04034b50);
  directory.writeUInt32LE(0x02014b50);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(start.length + name.length + compressed.length, 16);
  return Uint8Array.from(Buffer.concat([start, Buffer.from(name), compressed, directory, Buffer.from(name), end]));
}

function rangeFetch(archive: Uint8Array<ArrayBuffer>, onInit?: (init?: RequestInit) => void): typeof globalThis.fetch {
  return async (_input, init) => {
    onInit?.(init);
    if (init?.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'Content-Length': String(archive.length) } });
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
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

describe('Montréal official LoD2 and CGVD28 MNT provider', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers valid CC BY 4.0 catalog descriptors in EPSG:2950 / EPSG:5713 (CGVD28)', () => {
    expect(WORLDWIDE_CONTEXT_CATALOG.datasets.some(d => d.datasetId === 'montreal-lod2')).toBe(true);
    expect(WORLDWIDE_CONTEXT_CATALOG.datasets.some(d => d.datasetId === 'montreal-mnt')).toBe(true);
    const catalog = parseContextCatalog({
      schemaVersion: 1,
      revision: 'test',
      datasets: [MONTREAL_LOD2_DATASET, MONTREAL_MNT_DATASET],
    });
    for (const dataset of catalog.datasets) {
      expect(dataset.frame).toMatchObject({ crs: MONTREAL_CRS, verticalCrs: MONTREAL_VERTICAL_CRS });
      expect(dataset.attribution[0]).toMatchObject({
        text: 'Ville de Montréal via Données Québec',
        licence: 'CC BY 4.0',
        termsUrl: 'https://www.donneesquebec.ca/licence/#cc-by',
      });
    }
  });

  it('projects the verified Outremont control point in NAD83(CSRS) MTM zone 8', async () => {
    const crs = await createCrsEngine().resolveCrs({ epsg: 2950 });
    const projected = crs?.fromWgs84([-73.61749738, 45.51435827]);
    if (!projected) throw new Error('Montréal EPSG:2950 control did not project');
    expect(Math.hypot(projected[0] - 295_620, projected[1] - 5_041_610)).toBeLessThan(1.0);
  });

  it('reads nested Outremont LoD2 ZIP via bounded HTTP Range, strips appearances, and retains pitched roof faces', async () => {
    const archive = fixture('montreal-outremont-lod2.zip');
    const inits: Array<RequestInit | undefined> = [];
    const result = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      expectedVerticalCrs: MONTREAL_VERTICAL_CRS,
      fetch: rangeFetch(archive, init => inits.push(init)),
    });

    expect(inits.length).toBeGreaterThanOrEqual(2);
    for (const init of inits) {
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
    expect(xml).toContain('<bldg:RoofSurface');

    // Verify pitched roof faces (>1 m relief within a single RoofSurface polygon) survived intact.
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

  it('reports partial coverage when a bounded HTTP Range stops before CityModel close', async () => {
    const archive = fixture('montreal-outremont-lod2.zip');
    let rangeCalls = 0;
    // Serve full tail on the first range request, then truncate the entry payload read mid-stream.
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
  });

  it('decodes the verified Outremont 2015 MNT TIN into a CGVD28 height grid and leaves uncovered cells open', async () => {
    const tinZip = fixture('montreal-outremont-mnt.zip');
    const result = await fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      expectedVerticalCrs: MONTREAL_VERTICAL_CRS,
      fetch: async (_input, init) => {
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
        return new Response(tinZip, { status: 200 });
      },
    });
    expect(result.bytes).not.toBeNull();
    expect(result.source.outputFrame).toEqual({ crs: 'EPSG:2950', verticalCrs: 'EPSG:5713' });
    expect(result.coverage.status).toBe('complete');
    expect(result.usage.triangles).toBe(287);
    expect(result.usage.validSamples).toBe(result.usage.samples);

    const grid = JSON.parse(new TextDecoder().decode(result.bytes!)) as {
      width: number;
      height: number;
      positions: number[][];
      valid: boolean[];
      metadata: Record<string, unknown>;
    };
    expect(grid.metadata).toMatchObject({ referenceSystem: 'EPSG:2950', verticalCrs: 'EPSG:5713', verticalDatum: 'CGVD28' });
    const zs = grid.positions.filter((_, i) => grid.valid[i]).map(p => p[2]);
    expect(Math.min(...zs)).toBeGreaterThan(85);
    expect(Math.max(...zs)).toBeLessThan(102);

    // Request an extended box reaching beyond the cropped 30 m TIN: uncovered cells stay invalid, never Z=0.
    const partial = await fetchMontrealMnt({
      bounds: [295_620, 5_041_520, 295_660, 5_041_560],
      fetch: async () => new Response(tinZip, { status: 200 }),
    });
    expect(partial.coverage.status).toBe('partial');
    expect(partial.coverage.reasons).toEqual([expect.stringContaining('missing samples in the requested grid.')]);
    expect(partial.usage.validSamples).toBeLessThan(partial.usage.samples);
  });

  it('refuses vertical datum mismatches (CGVD2013 / EGM2008 / NAVD88) before any network call or snapshot admission', async () => {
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

    // CityGML declaring foreign datum EPSG:6647 (CGVD2013) is refused cleanly.
    const wrongDatumXml = `<?xml version="1.0" encoding="UTF-8"?>
<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope srsName="EPSG:6647" srsDimension="3"/></gml:boundedBy>
  <cityObjectMember><bldg:Building gml:id="bad"/></cityObjectMember>
</CityModel>`;
    const badLod2 = await fetchMontrealLod2({
      bounds: OUTREMONT_PITCHED,
      fetch: rangeFetch(singleZip('bad.gml', wrongDatumXml)),
    });
    expect(badLod2.pages).toHaveLength(0);
    expect(badLod2.coverage.status).toBe('partial');
    expect(badLod2.coverage.reasons[0]).toMatch(/datum mismatch.*EPSG:6647/);

    // TIN declaring foreign datum EPSG:5703 (NAVD88) is refused cleanly.
    const wrongTinXml = `<CityModel xmlns="http://www.opengis.net/citygml/2.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:posList srsName="EPSG:5703" srsDimension="3">295620 5041520 90 295640 5041520 90 295630 5041540 90 295620 5041520 90</gml:posList>
</CityModel>`;
    const badMnt = await fetchMontrealMnt({
      bounds: OUTREMONT_TIN_BOX,
      fetch: async () => new Response(singleZip('bad-tin.gml', wrongTinXml)),
    });
    expect(badMnt.bytes).toBeNull();
    expect(badMnt.coverage.reasons[0]).toMatch(/datum mismatch.*EPSG:5703/);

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

    // Inside Montréal envelope (Anjou), outside the 3 published 2020 LoD2 GML boroughs.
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
});
