/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5942 follow-up: a tile server that ANSWERS, but not with an image, is
 * reported as what it said, not blamed on cross-origin rules.
 *
 * Found with a live server: a real MapServer WMS asked for a CRS it does not
 * serve returns HTTP 200 with the `ServiceException` below (verbatim), and the
 * drape told the user to fix CORS. Only a fetch that gets no answer at all
 * (the bare TypeError a CORS refusal produces) keeps the CORS explanation.
 */

import { afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import type { MeshData } from '@ifc-lite/geometry';
import { registerLocale, setLocale } from '@/i18n/registry';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import { fixtureModel } from '@/test/store-fixture.js';
import { orthoTerrainDocument } from '@/lib/terrain-imagery/synthetic-orthophoto.fixture.js';
import { drapeTileSource } from './terrainImageryTiles.js';

const INVALID_SRS = `<?xml version='1.0' encoding="UTF-8" standalone="no" ?>
<!DOCTYPE ServiceExceptionReport SYSTEM "http://schemas.opengis.net/wms/1.1.1/exception_1_1_1.dtd">
<ServiceExceptionReport version="1.1.1">
<ServiceException code="InvalidSRS">
msWMSLoadGetMapParams(): WMS server error. Invalid SRS given : SRS must be valid for all requested layers.
</ServiceException>
</ServiceExceptionReport>`;

const originalFetch = globalThis.fetch;
before(async () => {
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) {
    registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
  }
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  setLocale('en');
});

function answer(respond: () => Response | Promise<Response>): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    requested.push(String(url));
    return respond();
  }) as typeof globalThis.fetch;
  return requested;
}

/** The synthetic LV95 terrain (see its fixture header) as a loaded model. */
function terrain() {
  return { ...fixtureModel('terrain'), landXmlDocument: orthoTerrainDocument() };
}

const WMS = { kind: 'wms', url: 'https://wms.example.org/service', layers: 'ortho', resolution: 0.5 } as const;

describe('tile-source server answers (#5942 follow-up)', () => {
  it('reports a WMS ServiceException sent with HTTP 200 as the server\'s refusal, naming the terrain CRS', async () => {
    const requested = answer(() => new Response(INVALID_SRS, {
      status: 200, headers: { 'content-type': 'application/vnd.ogc.se_xml; charset=UTF-8' },
    }));
    const result = await drapeTileSource(terrain(), WMS);
    assert.equal(requested.length, 1);
    assert.match(requested[0], /SRS=EPSG%3A2056|SRS=EPSG:2056/);
    assert.equal(result.ok, false);
    const reason = result.ok ? '' : result.reason;
    assert.match(reason, /wms\.example\.org answered with an OGC exception \(InvalidSRS\): msWMSLoadGetMapParams\(\): WMS server error\. Invalid SRS given/);
    assert.match(reason, /layers\. This WMS does not serve EPSG:2056/);
    assert.doesNotMatch(reason, /cross-origin/);
  });

  it('reports an HTTP error and a non-image answer as the server\'s, not as CORS', async () => {
    answer(() => new Response('gone', { status: 404 }));
    const missing = await drapeTileSource(terrain(), WMS);
    assert.match(missing.ok ? '' : missing.reason, /refused the request: wms\.example\.org answered HTTP 404/);
    assert.doesNotMatch(missing.ok ? '' : missing.reason, /cross-origin/);

    answer(() => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const html = await drapeTileSource(terrain(), WMS);
    assert.match(html.ok ? '' : html.reason, /answered text\/html, not an image/);
  });

  it('keeps the cross-origin explanation for a fetch that got no answer at all', async () => {
    answer(() => { throw new TypeError('Failed to fetch'); });
    const result = await drapeTileSource(terrain(), WMS);
    assert.match(result.ok ? '' : result.reason, /could not be fetched \(Failed to fetch\)\. The server must allow cross-origin requests/);
  });

  it('reports server answers in the active viewer language without English fragments (#14522)', async () => {
    for (const [locale, httpPattern, ogcPattern, typePattern, emptyTypePattern] of [
      ['de', /wms\.example\.org antwortete mit HTTP 404/, /OGC-Fehlermeldung \(InvalidSRS\)/, /antwortete mit text\/html, nicht mit einem Bild/, /antwortete ohne Inhaltstyp, nicht mit einem Bild/],
      ['fr', /wms\.example\.org a répondu avec HTTP 404/, /exception OGC \(InvalidSRS\)/, /a répondu text\/html, pas une image/, /a répondu sans type de contenu, pas une image/],
      ['it', /wms\.example\.org ha risposto con HTTP 404/, /eccezione OGC \(InvalidSRS\)/, /ha risposto text\/html, non un’immagine/, /ha risposto senza tipo di contenuto, non un’immagine/],
      ['ru', /wms\.example\.org ответил HTTP 404/, /исключением OGC \(InvalidSRS\)/, /ответил text\/html, а не изображением/, /ответил без типа содержимого, а не изображением/],
    ] as const) {
      setLocale(locale);
      answer(() => new Response('gone', { status: 404 }));
      const missing = await drapeTileSource(terrain(), WMS);
      assert.equal(missing.ok, false);
      assert.match(missing.ok ? '' : missing.reason, httpPattern);
      assert.doesNotMatch(missing.ok ? '' : missing.reason, /\banswered\b|not an image/i);

      answer(() => new Response(INVALID_SRS, {
        status: 200, headers: { 'content-type': 'application/vnd.ogc.se_xml; charset=UTF-8' },
      }));
      const ogc = await drapeTileSource(terrain(), WMS);
      assert.equal(ogc.ok, false);
      assert.match(ogc.ok ? '' : ogc.reason, ogcPattern);
      assert.doesNotMatch(ogc.ok ? '' : ogc.reason, /\banswered\b/i);

      answer(() => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
      const html = await drapeTileSource(terrain(), WMS);
      assert.equal(html.ok, false);
      assert.match(html.ok ? '' : html.reason, typePattern);
      assert.doesNotMatch(html.ok ? '' : html.reason, /\banswered\b|not an image/i);

      answer(() => new Response('plain', { status: 200, headers: { 'content-type': '' } }));
      const noType = await drapeTileSource(terrain(), WMS);
      assert.equal(noType.ok, false);
      assert.match(noType.ok ? '' : noType.reason, emptyTypePattern);
      assert.doesNotMatch(noType.ok ? '' : noType.reason, /\banswered\b|without a content type/i);
    }
  });
});

/** A surroundings terrain at `lon`, `lat`, `size` metres on a side. */
function surroundings(crs: string, definition: string, [lon, lat]: [number, number], size: number) {
  proj4.defs(crs, definition);
  const [east, north] = proj4('EPSG:4326', crs, [lon, lat]).map(Math.round);
  const bounds = { min: { x: 0, y: 0, z: -size }, max: { x: size, y: 0, z: 0 } };
  const mesh: MeshData = {
    expressId: 1, color: [0.5, 0.5, 0.5, 1], positions: new Float32Array([0, 0, 0, size, 0, 0, size, 0, -size]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]),
  };
  return {
    ...fixtureModel('terrain'), spatialReference: siteContextSpatialReference({ crs, verticalCrs: 'EPSG:3855', origin: [east, north, 0] }, 'terrain', true),
    geometryResult: {
      meshes: [mesh], totalVertices: 3, totalTriangles: 1,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  };
}

describe('own tiles, asked for only when they can be shown', () => {
  const originalCanvas = globalThis.OffscreenCanvas;
  beforeEach(() => {
    globalThis.OffscreenCanvas = class { getContext() { return { drawImage() {} }; } transferToImageBitmap() { return { close() {} }; } } as unknown as typeof OffscreenCanvas;
  });
  afterEach(() => { globalThis.OffscreenCanvas = originalCanvas; });
  const tiles = (zoom: number) => ({ kind: 'xyz', urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}.png', zoom }) as const;

  it('refuses a terrain far north, where the tiles do not lie flat, before the first request', async () => {
    const requested = answer(() => new Response('gone', { status: 503 }));
    const svalbard = surroundings('EPSG:25833', '+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs', [15.6, 78.2], 3000);
    const result = await drapeTileSource(svalbard, tiles(15));
    assert.ok(!result.ok && /not planar/.test(result.reason), result.ok ? 'draped' : result.reason);
    assert.equal(requested.length, 0, 'nothing is downloaded for it');
  });

  it('asks for the tiles on both sides of the date line only', async () => {
    const requested = answer(() => new Response('gone', { status: 503 }));
    const fiji = surroundings('EPSG:32701', '+proj=utm +zone=1 +south +datum=WGS84 +units=m +no_defs', [179.998, -16.8], 500);
    const result = await drapeTileSource(fiji, tiles(16));
    assert.ok(!result.ok && /tiles\.example\.org answered HTTP 503/.test(result.reason), result.ok ? 'draped' : result.reason);
    const columns = new Set(requested.map(url => new URL(url).pathname.split('/')[2]));
    assert.deepEqual([...columns].sort(), ['0', '65535']);
  });
});
