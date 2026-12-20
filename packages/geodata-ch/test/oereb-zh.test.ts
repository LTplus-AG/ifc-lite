/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { DATASETS } from '../src/attribution.js';
import { createSwissGeodata } from '../src/provider.js';
import { fixture, json, mockFetch } from './helpers/mock-fetch.js';

/** Through the provider, the entry point callers use. */
const zoningAt = (fetch: (u: string, i?: RequestInit) => Promise<Response>, x: number, y: number) =>
  createSwissGeodata({ fetch, sleep: async () => {}, random: () => 0 }).zurichZoningAtPoint(x, y);

// Recorded 2026-12-13 at E 2 681 000 N 1 253 000 (Zürich, W4), coordinates rounded to 0.1 m.
const X = 2_681_000;
const Y = 1_253_000;
type Collection = { type: 'FeatureCollection'; features: Array<{ properties: Record<string, unknown>; geometry: unknown }> };
const ZONES = fixture<Collection>('zh-wfs-nutzungsplanung-2681000-1253000.json');
const NOISE = fixture<Collection>('zh-wfs-laerm-2681000-1253000.json');

const wfs = (zones: unknown, noise: unknown = NOISE) => (url: URL) => {
  if (url.host !== 'maps.zh.ch') return undefined;
  const t = url.searchParams.get('TYPENAMES');
  return t === 'ms:nutzungsplanung' ? json(zones) : t === 'ms:laermempfindlichkeitsstufen' ? json(noise) : undefined;
};

/** A recorded answer with more features, its numberMatched kept consistent. */
const plus = (c: Collection, extra: unknown[]) => ({ ...c, features: [...c.features, ...extra], numberMatched: c.features.length + extra.length });
/** A square around (cx, cy) with half side `d`. */
const square = (cx: number, cy: number, d: number) => ({
  type: 'Polygon',
  coordinates: [[[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]]],
});

describe('zurichZoningAtPoint (recorded GIS-ZH ÖREB WFS responses)', () => {
  it('returns the zone and the limits the municipality recorded, nothing invented', async () => {
    const m = mockFetch(wfs(ZONES));
    const r = await zoningAt(m.fetch, X, Y);
    expect(r.zones).toHaveLength(1);
    expect(r.zones[0]).toMatchObject({
      code: 'W4',
      name: 'viergeschossige Wohnzone',
      cantonalCode: 'C1104',
      theme: 'GN_Zonenflaeche',
      legalStatus: 'inKraft',
      municipality: 'Zürich',
      bfsNumber: 261,
    });
    expect(r.zones[0].limits).toEqual({
      maxFullStoreys: 4,
      maxAtticStoreys: 1,
      maxBasementStoreys: 0,
      maxFloorAreaRatioPercent: 120,
      maxBuildingHeight: 12.5,
      minResidentialSharePercent: 75,
    });
    expect(r.noiseSensitivity.map((n) => [n.level, n.upgraded])).toEqual([['ES_II', 'nein']]);
    expect(r.attribution).toEqual([DATASETS.oerebZh]);
    expect(r.crs).toBe('EPSG:2056');
  });

  it('maps every recorded limit to its own field', async () => {
    const fields = ['vollgeschosse_max', 'dachgeschosse_max', 'untergeschosse_max', 'attikageschosse', 'ausnuetzungsziffer_max', 'ueberbauungsziffer_max', 'baumassenziffer_max', 'freiflaechenziffer_min', 'gruenflaechenziffer_min', 'gebaeudehoehe_max', 'gesamthoehe', 'firsthoehe_max', 'fassadenhoehe', 'wohnanteil_min', 'wohnanteil_max', 'ausnuetzungsziffer_min', 'ueberbauungsziffer_min', 'baumassenziffer_min', 'gruenflaechenziffer_max', 'gewerbeanteil_min', 'gewerbeanteil_max', 'fassadenhoehe_traufseitig', 'fassadenhoehe_giebelseitig'];
    const zone = { properties: Object.fromEntries(fields.map((f, i) => [f, i + 1])), geometry: square(X, Y, 5) };
    const m = mockFetch(wfs({ type: 'FeatureCollection', features: [zone] }));
    expect((await zoningAt(m.fetch, X, Y)).zones[0].limits).toEqual({
      maxFullStoreys: 1,
      maxAtticStoreys: 2,
      maxBasementStoreys: 3,
      setBackStoreys: 4,
      maxFloorAreaRatioPercent: 5,
      maxSiteCoveragePercent: 6,
      maxBuildingVolumeRatio: 7,
      minOpenSpacePercent: 8,
      minGreenSpacePercent: 9,
      maxBuildingHeight: 10,
      totalHeight: 11,
      maxRidgeHeight: 12,
      facadeHeight: 13,
      minResidentialSharePercent: 14,
      maxResidentialSharePercent: 15,
      minFloorAreaRatioPercent: 16,
      minSiteCoveragePercent: 17,
      minBuildingVolumeRatio: 18,
      maxGreenSpacePercent: 19,
      minCommercialSharePercent: 20,
      maxCommercialSharePercent: 21,
      eavesFacadeHeight: 22,
      gableFacadeHeight: 23,
    });
  });

  it('gives a minimum building volume ratio as well as the maximum (Brütten, recorded 2026-12-13, rounded to 0.1 m)', async () => {
    // The live answer records both baumassenziffer_min and _max.
    const zones = fixture<Collection>('zh-wfs-nutzungsplanung-2692751-1258341.json');
    const noise = fixture<Collection>('zh-wfs-laerm-2692751-1258341.json');
    const r = await zoningAt(mockFetch(wfs(zones, noise)).fetch, 2_692_751, 1_258_341);
    expect(r.zones.map((z) => [z.code, z.limits])).toEqual([['G', { minBuildingVolumeRatio: 2.8, maxBuildingVolumeRatio: 3.5 }]]);
    expect(r.noiseSensitivity.map((n) => n.level)).toEqual(['ES_III']);
  });

  /** The WFS for each layer in turn, with `edit` applied to that layer's answer. */
  const onEachLayer = (edit: (c: Collection) => unknown) => [
    ['ms:nutzungsplanung', wfs(edit(ZONES)), ZONES.features.length],
    ['ms:laermempfindlichkeitsstufen', wfs(ZONES, edit(NOISE)), NOISE.features.length],
  ] as const;
  /** A page as full as the query allows (COUNT 100), of the layer's first feature, which holds the point. */
  const fullPage = (c: Collection) => ({ type: 'FeatureCollection', features: Array.from({ length: 100 }, () => c.features[0]) });

  it('throws when either layer declares any CRS but EPSG:2056, instead of testing its coordinates', async () => {
    const named = (name: unknown) => ({ type: 'name', properties: { name } });
    const declarations = [
      // A name that only stringifies to an accepted one.
      named(['EPSG:2056']),
      // The pre-2008 GeoJSON draft form is not accepted either.
      { type: 'EPSG', properties: { code: 2056 } },
      // The right name under another type, and the OGC HTTP URI GIS-ZH does not send.
      { type: 'link', properties: { name: 'EPSG:2056' } },
      named('http://www.opengis.net/def/crs/EPSG/0/2056'),
      named('urn:ogc:def:crs:EPSG::21781'),
      named('urn:ogc:def:crs:EPSG::4326'),
      // Ends in 2056 but is not an EPSG:2056 identifier.
      named('urn:example:2056'),
      // A linked CRS (GeoJSON 2008).
      { type: 'link', properties: { href: 'http://spatialreference.org/ref/epsg/4326/proj4/', type: 'proj4' } },
    ];
    for (const crs of declarations) {
      // The message names the layer and quotes what the server declared.
      for (const [layer, server] of onEachLayer((c) => ({ ...c, crs }))) {
        await expect(zoningAt(mockFetch(server).fetch, X, Y)).rejects.toThrow(`${layer}: the WFS declared a CRS other than EPSG:2056: ${JSON.stringify(crs)}`);
      }
    }
    // A long declaration is cut to 200 characters in the message.
    const long = named('x'.repeat(1000));
    await expect(zoningAt(mockFetch(wfs({ ...ZONES, crs: long })).fetch, X, Y)).rejects.toThrow(`${JSON.stringify(long).slice(0, 200)} (`);
    // Both recognised forms of EPSG:2056 pass, as does no declaration.
    for (const crs of [named('EPSG:2056'), named('urn:ogc:def:crs:EPSG::2056'), undefined]) {
      const r = await zoningAt(mockFetch(wfs({ ...ZONES, crs }, { ...NOISE, crs })).fetch, X, Y);
      expect(r.zones.map((z) => z.code)).toEqual(['W4']);
      expect(r.noiseSensitivity.map((n) => n.level)).toEqual(['ES_II']);
    }
  });

  it('sends nothing when the caller has already aborted', async () => {
    const m = mockFetch(wfs(ZONES));
    const signal = AbortSignal.abort();
    const geo = createSwissGeodata({ fetch: m.fetch, sleep: async () => {}, random: () => 0 });
    await expect(geo.zurichZoningAtPoint(X, Y, { signal })).rejects.toThrow();
    expect(m.calls).toHaveLength(0);
  });

  it('sends a WFS 2.0 GeoJSON GetFeature in EPSG:2056, easting first, for both layers', async () => {
    const m = mockFetch(wfs(ZONES));
    const r = await zoningAt(m.fetch, X, Y);
    expect(m.calls.map((u) => u.searchParams.get('TYPENAMES')).sort()).toEqual(['ms:laermempfindlichkeitsstufen', 'ms:nutzungsplanung']);
    for (const u of m.calls) {
      expect(u.origin + u.pathname).toBe('https://maps.zh.ch/wfs/OerebKatasterZHWFS');
      expect([u.searchParams.get('SERVICE'), u.searchParams.get('REQUEST')]).toEqual(['WFS', 'GetFeature']);
      expect([u.searchParams.get('VERSION'), u.searchParams.get('OUTPUTFORMAT'), u.searchParams.get('SRSNAME')]).toEqual(['2.0.0', 'geojson', 'EPSG:2056']);
      expect(u.searchParams.get('BBOX')).toBe(`${X - 0.5},${Y - 0.5},${X + 0.5},${Y + 0.5},EPSG:2056`);
      expect(u.searchParams.get('COUNT')).toBe('100');
    }
    expect(r.requestUrls.sort()).toEqual(m.calls.map(String).sort());
  });

  it('drops a feature whose envelope holds the point but whose polygon does not', async () => {
    // An L-shaped zone: the point sits in the notch, inside the envelope only.
    const notch = {
      properties: { typ_gde_abkuerzung: 'L', thema: 'GN_Zonenflaeche' },
      geometry: { type: 'Polygon', coordinates: [[[X - 10, Y - 10], [X + 10, Y - 10], [X + 10, Y - 5], [X - 5, Y - 5], [X - 5, Y + 10], [X - 10, Y + 10], [X - 10, Y - 10]]] },
    };
    const m = mockFetch(wfs(plus(ZONES, [notch])));
    const r = await zoningAt(m.fetch, X, Y);
    expect(r.zones.map((z) => z.code)).toEqual(['W4']);
  });

  it('keeps both zones for a point on their shared boundary, and reads MultiPolygons', async () => {
    // The hit is in the MultiPolygon's second member, then in its first.
    const members = [square(X - 50, Y, 5).coordinates, square(X - 5, Y, 5).coordinates];
    const east = { properties: { typ_gde_abkuerzung: 'B' }, geometry: square(X + 5, Y, 5) };
    for (const coordinates of [members, [...members].reverse()]) {
      const west = { properties: { typ_gde_abkuerzung: 'A' }, geometry: { type: 'MultiPolygon', coordinates } };
      const { fetch } = mockFetch(wfs({ type: 'FeatureCollection', features: [west, east] }));
      expect((await zoningAt(fetch, X, Y)).zones.map((z) => z.code)).toEqual(['A', 'B']);
    }
  });

  it('keeps both triangles when the point is on a shared edge between survey vertices', async () => {
    // At LV95 magnitudes the exact orientation of this midpoint rounds to 3.5e-11, not 0.
    const a = [X + 0.1, Y + 0.1];
    const b = [X + 0.2, Y + 0.3];
    const left = { properties: { typ_gde_abkuerzung: 'L' }, geometry: { type: 'Polygon', coordinates: [[a, b, [X, Y + 0.3], a]] } };
    const right = { properties: { typ_gde_abkuerzung: 'R' }, geometry: { type: 'Polygon', coordinates: [[a, [X + 0.3, Y + 0.1], b, a]] } };
    // Also as an unclosed ring whose last-to-first edge is the shared one.
    const unclosed = { ...left, geometry: { type: 'Polygon', coordinates: [[b, [X, Y + 0.3], a]] } };
    for (const l of [left, unclosed]) {
      const m = mockFetch(wfs({ type: 'FeatureCollection', features: [l, right] }));
      expect((await zoningAt(m.fetch, X + 0.15, Y + 0.2)).zones.map((z) => z.code).sort()).toEqual(['L', 'R']);
    }
  });

  it('excludes a point inside a zone\'s hole', async () => {
    const holed = { properties: { typ_gde_abkuerzung: 'O' }, geometry: { type: 'Polygon', coordinates: [square(X, Y, 5).coordinates[0], square(X, Y, 1).coordinates[0]] } };
    const m = mockFetch(wfs({ type: 'FeatureCollection', features: [holed] }));
    const r = await zoningAt(m.fetch, X, Y);
    expect(r.zones).toEqual([]);
    expect(r.untestedFeatures.zones).toBe(0);
  });

  it('counts features it could not test instead of dropping them silently', async () => {
    const bad = [
      { properties: { typ_gde_abkuerzung: 'X' }, geometry: null },
      null,
      // Empty or broken polygons cannot be tested either; they are untested, not misses (#13358 review).
      { properties: { typ_gde_abkuerzung: 'E' }, geometry: { type: 'Polygon', coordinates: [] } },
      { properties: { typ_gde_abkuerzung: 'M' }, geometry: { type: 'MultiPolygon', coordinates: [] } },
      // A closed ring of two points, a non-finite position, and a valid shell with a broken hole.
      { properties: { typ_gde_abkuerzung: 'D' }, geometry: { type: 'Polygon', coordinates: [[[X - 1, Y], [X + 1, Y], [X - 1, Y]]] } },
      { properties: { typ_gde_abkuerzung: 'N' }, geometry: { type: 'Polygon', coordinates: [[[X - 1, Y - 1], [X + 1, NaN], [X, Y + 1], [X - 1, Y - 1]]] } },
      { properties: { typ_gde_abkuerzung: 'H' }, geometry: { type: 'Polygon', coordinates: [square(X, Y, 5).coordinates[0], [[X - 1, Y - 1], [X + 1, NaN], [X, Y + 1]]] } },
      // Three positions on one line through the point enclose nothing (#13358 review).
      { properties: { typ_gde_abkuerzung: 'C' }, geometry: { type: 'Polygon', coordinates: [[[X - 1, Y], [X, Y], [X + 1, Y], [X - 1, Y]]] } },
      // One broken member makes the whole MultiPolygon untested, even next to a valid one.
      { properties: { typ_gde_abkuerzung: 'P' }, geometry: { type: 'MultiPolygon', coordinates: [square(X, Y, 5).coordinates, [[[X + 20, Y], [X + 21, NaN], [X + 20, Y + 1]]]] } },
    ];
    const badNoise = [{ properties: { typ_code: 'ES_III' }, geometry: { type: 'Polygon', coordinates: [] } }, null];
    const m = mockFetch(wfs(plus(ZONES, bad), plus(NOISE, badNoise)));
    const r = await zoningAt(m.fetch, X, Y);
    expect(r.zones.map((z) => z.code)).toEqual(['W4']);
    expect(r.noiseSensitivity.map((n) => n.level)).toEqual(['ES_II']);
    expect(r.untestedFeatures).toEqual({ zones: 9, noiseSensitivity: 2 });
  });

  it('throws when the WFS returned more or fewer features than it matched', async () => {
    // Fewer is a cut-off answer; more is one that contradicts itself.
    for (const numberMatched of [500, '500', 0, '0']) {
      for (const [layer, server, returned] of onEachLayer((c) => ({ ...c, numberMatched }))) {
        await expect(zoningAt(mockFetch(server).fetch, X, Y)).rejects.toThrow(new RegExp(`^${layer}: the WFS matched ${numberMatched} features but returned ${returned} `));
      }
    }
  });

  it('throws when a full page comes back without numberMatched, as GIS-ZH answers a capped query', async () => {
    for (const [layer, server] of onEachLayer(fullPage)) {
      await expect(zoningAt(mockFetch(server).fetch, X, Y)).rejects.toThrow(new RegExp(`^${layer}: the WFS returned 100 features, the most asked for, without numberMatched`));
    }
  });

  it('accepts a full page that numberMatched says is complete, on either layer', async () => {
    for (const numberMatched of [100, '100']) {
      for (const [layer, server] of onEachLayer((c) => ({ ...fullPage(c), numberMatched }))) {
        const r = await zoningAt(mockFetch(server).fetch, X, Y);
        expect((layer === 'ms:nutzungsplanung' ? r.zones : r.noiseSensitivity).length).toBe(100);
      }
    }
  });

  it('throws a descriptive error on a null body', async () => {
    const m = mockFetch(wfs(null));
    await expect(zoningAt(m.fetch, X, Y)).rejects.toThrow(/no "features" array/);
  });

  it('is empty where the cadastre has no record (outside the canton)', async () => {
    const empty = { type: 'FeatureCollection', numberMatched: 0, features: [] };
    const m = mockFetch(wfs(empty, empty));
    const r = await zoningAt(m.fetch, 2_600_000, 1_200_000);
    expect([r.zones, r.noiseSensitivity, r.untestedFeatures]).toEqual([[], [], { zones: 0, noiseSensitivity: 0 }]);
  });

  it('throws on an OGC exception report instead of reporting no zone', async () => {
    const m = mockFetch((url) =>
      url.host === 'maps.zh.ch' ? new Response('<ows:ExceptionReport><ows:Exception exceptionCode="InvalidParameterValue"/></ows:ExceptionReport>', { status: 200 }) : undefined,
    );
    await expect(zoningAt(m.fetch, X, Y)).rejects.toThrow(/invalid JSON/);
  });

  it('rejects swapped coordinates before sending anything', async () => {
    const m = mockFetch(wfs(ZONES));
    await expect(zoningAt(m.fetch, Y, X)).rejects.toThrow(RangeError);
    expect(m.calls).toHaveLength(0);
  });
});
