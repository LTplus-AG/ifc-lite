/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import * as siteContext from '../src/index.js';
import type { ThreeDBagAreaOptions } from '../src/index.js';

const { fetchThreeDBagArea } = siteContext;
const bounds: ThreeDBagAreaOptions['bounds'] = [120600, 487100, 120800, 487300];
const item = 'https://api.3dbag.nl/collections/pand/items';
const first = 'NL.IMBAG.Pand.0363100012168595';
const second = 'NL.IMBAG.Pand.0363100012168597';

function feature(id: string) {
  return { id, type: 'CityJSONFeature', vertices: [[0, 0, 0], [10, 0, 0], [0, 10, 0]], CityObjects: {
    [id]: { type: 'Building', children: [id + '-0'], geometry: [{ type: 'MultiSurface', lod: '0', boundaries: [[[0, 1, 2]]] }] },
    [id + '-0']: { type: 'BuildingPart', parents: [id], geometry: [{ type: 'MultiSurface', lod: '2.2', boundaries: [[[0, 1, 2]]] }] },
  } };
}

function page(ids: string[], matched: number, offset?: number, translate = [120600, 487100, 0]) {
  return {
    type: 'FeatureCollection', numberReturned: ids.length, numberMatched: matched, features: ids.map(feature),
    metadata: { type: 'CityJSON', version: '2.0', metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/7415' }, transform: { scale: [0.001, 0.001, 0.001], translate } },
    links: offset ? [{ rel: 'next', href: `${item}?bbox=${bounds.join(',')}&limit=100&offset=${offset}` }] : [],
  };
}

describe('3DBAG area query', () => {
  it('preserves page transforms and whole-building identity while rebasing feature-local indices', async () => {
    const third = 'NL.IMBAG.Pand.0363100012168600';
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(page([first, second], 3, 101)))
      .mockImplementationOnce(async () => Response.json(page([third], 3, undefined, [120699.125, 487199, 3])));
    const { pages, coverage, source } = await fetchThreeDBagArea({ bounds, fetch });
    const [a, b] = pages.map(bytes => JSON.parse(new TextDecoder().decode(bytes)));
    expect(a.transform.translate).toEqual([120600, 487100, 0]);
    expect(b.transform.translate).toEqual([120699.125, 487199, 3]);
    expect(a.CityObjects[second + '-0'].geometry[0].boundaries).toEqual([[[3, 4, 5]]]);
    expect(a.CityObjects[second].geometry).toEqual([]);
    expect(a.CityObjects[second].children).toEqual([second + '-0']);
    expect(coverage).toEqual({ status: 'complete', requestedExtent: bounds, receivedExtent: bounds, reasons: [] });
    // #13867 A frozen area must resolve back to the area adapter, not a single Pand.
    const dataset = siteContext.WORLDWIDE_CONTEXT_CATALOG.datasets.find(entry =>
      entry.providerId === source.providerId && entry.datasetId === source.datasetId);
    expect(dataset?.adapterId).toBe(siteContext.THREE_D_BAG_AREA_ADAPTER_ID);
    expect(source.attribution?.[0].datasetId).toBe(dataset?.datasetId);
    expect(source.attribution?.[0].licence).toBe('CC BY 4.0');
    expect(fetch.mock.calls[1][1]).toMatchObject({ redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
  });

  it('reports repeated IDs and inconsistent counts as partial', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(page([first], 3, 101)))
      .mockImplementationOnce(async () => Response.json(page([first, second], 3)));
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(result.source.provenance).toMatchObject({ uniqueParents: 2, uniqueParts: 2 });
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons.join(' ')).toMatch(/3 matches.*2 unique.*repeated 1/);
  });

  it('rejects foreign, widened or repeated pagination links without requesting them', async () => {
    for (const edit of [
      (url: string) => url.replace('api.3dbag.nl', 'example.com'),
      (url: string) => url.replace('120600', '120000'),
      (url: string) => url.replace('offset=101', 'offset=1'),
      (url: string) => url + '&limit=100',
    ]) {
      const fixture = page([first], 2, 101);
      fixture.links[0].href = edit(fixture.links[0].href);
      const fetch = vi.fn(async () => Response.json(fixture));
      await expect(fetchThreeDBagArea({ bounds, fetch })).rejects.toThrow(/query scope or pagination cursor/);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('stops at the request cap and surfaces the gap', async () => {
    let requests = 0;
    const fetch = async () => Response.json(page([], 3000, 101 + 100 * requests++));
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(requests).toBe(20);
    expect(result.coverage.reasons.join(' ')).toMatch(/page budget reached after 20 requests/);
  });

  const archive = process.env.IFC_LITE_AMSTERDAM_SPIKE;
  it.skipIf(!archive)('replays the actual Spike.zip canal pages and keeps the unresolved count partial (set IFC_LITE_AMSTERDAM_SPIKE)', async () => {
    let i = 0;
    const result = await fetchThreeDBagArea({
      bounds,
      fetch: async () => new Response(execFileSync('unzip', ['-p', archive!, `canal-bag-${i++}.json`], { maxBuffer: 2 * 1024 * 1024 }).toString('utf8')),
    });
    expect(result.source.provenance).toMatchObject({ pages: 3, uniqueParents: 149, uniqueParts: 151, reportedMatches: [296] });
    expect(result.coverage.status).toBe('partial');
    expect(new Set(result.pages.map(bytes => JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)).transform))).size).toBe(3);
  });
});
