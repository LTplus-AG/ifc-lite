/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import * as siteContext from '../src/index.js';
import type { ThreeDBagAreaOptions } from '../src/index.js';

const { fetchThreeDBagArea, readDutchBagFootprints } = siteContext;
const bounds: ThreeDBagAreaOptions['bounds'] = [120600, 487100, 120800, 487300];
const item = 'https://archive.3dbag.nl/v20250903/api/features/collections/pand/items';
const first = 'NL.IMBAG.Pand.0363100012168595';
const second = 'NL.IMBAG.Pand.0363100012168597';

function feature(id: string) {
  const x = Number(id.slice(-3));
  return { id, type: 'CityJSONFeature', vertices: [[x, 0, 0], [x + 10, 0, 0], [x, 10, 0]], CityObjects: {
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
  it('invokes the default browser fetch with its required global receiver', async () => {
    vi.stubGlobal('fetch', async function (this: unknown) {
      if (this !== globalThis) return new Response(null, { status: 400 });
      return Response.json(page([first], 1));
    });
    try {
      const result = await fetchThreeDBagArea({ bounds });
      expect(result.pages).toHaveLength(1);
      expect(result.source.provenance).toMatchObject({ uniqueParents: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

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
    expect(a.vertices).toEqual([[595, 0, 0], [605, 0, 0], [595, 10, 0], [597, 0, 0], [607, 0, 0], [597, 10, 0]]);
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
      (url: string) => url.replace('archive.3dbag.nl', 'example.com'),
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

  it('round-robins dense quadrants, deduplicates shared parents, and stops at the global request cap', async () => {
    const calls: string[] = [];
    const fetch: typeof globalThis.fetch = async input => {
      const url = new URL(String(input));
      const query = url.searchParams.get('bbox')!;
      const offset = Number(url.searchParams.get('offset') ?? '1');
      calls.push(query);
      const fixture = page([first], 3000, offset + 100);
      fixture.links[0].href = `${item}?bbox=${query}&limit=100&offset=${offset + 100}`;
      return Response.json(fixture);
    };
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(calls).toHaveLength(20);
    expect(calls.slice(1, 5)).toEqual([
      '120600,487100,120700,487200', '120700,487100,120800,487200',
      '120600,487200,120700,487300', '120700,487200,120800,487300',
    ]);
    expect(calls.slice(5, 9)).toEqual(calls.slice(1, 5));
    expect(result.pages).toHaveLength(1);
    expect(result.source.provenance).toMatchObject({ split: true, uniqueParents: 1, overlaps: 3, requests: 20 });
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons.join(' ')).toMatch(/request budget left 4 query window.*after 20 requests/);
  });

  it('keeps the first whole building and reports conflicting part membership across windows', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(page([first], 3000, 101)))
      .mockImplementationOnce(async () => Response.json(page([first], 1)))
      .mockImplementationOnce(async () => {
        const fixture = page([first], 1);
        const objects = fixture.features[0].CityObjects;
        objects[first + '-1'] = objects[first + '-0'];
        delete objects[first + '-0'];
        Object.assign(objects[first], { children: [first + '-1'] });
        fixture.features[0].vertices = [[50, 60, 0], [70, 60, 0], [50, 80, 0]];
        return Response.json(fixture);
      })
      .mockImplementation(async () => Response.json(page([second], 1)));
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(result.source.provenance).toMatchObject({ uniqueParents: 2, uniqueParts: 2, overlaps: 2 });
    expect(result.coverage.reasons.join(' ')).toMatch(/conflicting parts.*first whole building/);
    const pages = result.pages.map(bytes => JSON.parse(new TextDecoder().decode(bytes)));
    expect(pages.flatMap(({ CityObjects }) => Object.keys(CityObjects))).toEqual([first, first + '-0', second, second + '-0']);
    expect(pages.flatMap(({ CityObjects }) => CityObjects[first]?.children ?? [])).toEqual([first + '-0']);
    expect(pages.flatMap(({ vertices }) => vertices)).toEqual([...feature(first).vertices, ...feature(second).vertices]);
    expect(result.coverage.status).toBe('partial');
  });

  it('cancels a page at the decoded byte cap and reattempts only the same window with 25 rows', async () => {
    const cancel = vi.fn();
    let read = 0;
    const padding = new Uint8Array(1024 * 1024).fill(32);
    const validJson = new TextEncoder().encode(JSON.stringify(page([first], 1)));
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(new ReadableStream({
        pull(controller) {
          if (++read <= 4) controller.enqueue(padding);
          else if (read === 5) controller.enqueue(validJson);
          else controller.close();
        },
        cancel,
      })))
      .mockImplementationOnce(async () => Response.json(page([first], 1)));
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.map(call => new URL(String(call[0])).searchParams.get('limit'))).toEqual(['100', '25']);
    expect(fetch.mock.calls[1][1]).toMatchObject({ cache: 'no-store' });
    expect(result.source.provenance).toMatchObject({ uniqueParents: 1, pageLimitFallbacks: 1, requests: 2 });
    expect(result.coverage.status).toBe('complete');
  });

  it('omits whole parent groups before their source metadata would overflow the snapshot validation budget', async () => {
    let requests = 0;
    const fetch = async () => {
      const offset = 101 + 100 * requests;
      const ids = Array.from({ length: 8 }, (_, i) => `NL.IMBAG.Pand.${String(8 * requests + i).padStart(16, '0')}`);
      requests += 1;
      const fixture = page(ids, 50, offset);
      for (const entry of fixture.features) {
        Object.assign(entry.CityObjects[entry.id], { attributes: { sourceNote: 'x'.repeat(53_000) } });
      }
      return Response.json(fixture);
    };
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(requests).toBe(5);
    expect(result.pages).toHaveLength(5);
    expect(result.source.provenance).toMatchObject({ uniqueParents: 39, uniqueParts: 39 });
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons.join(' ')).toMatch(/snapshot metadata work budget.*parent groups.*omitted/);
  });

  // The centre of Amsterdam: 402 buildings with about 8,200 units each, up to 760,000 on one page.
  it('loads a dense centre completely, because every building brings its own metadata allowance', async () => {
    let requests = 0;
    const fetch = async () => {
      const offset = 101 + 100 * requests;
      const ids = Array.from({ length: 50 }, (_, i) => `NL.IMBAG.Pand.${String(50 * requests + i).padStart(16, '0')}`);
      requests += 1;
      const fixture = page(ids, 400, requests < 8 ? offset : undefined);
      for (const entry of fixture.features) {
        Object.assign(entry.CityObjects[entry.id], { attributes: { sourceNote: 'x'.repeat(requests === 1 ? 14_000 : 8_000) } });
      }
      return Response.json(fixture);
    };
    const result = await fetchThreeDBagArea({ bounds, fetch, requireAll: true });
    expect(result.source.provenance).toMatchObject({ requests: 8, uniqueParents: 400, pageLimitFallbacks: 0 });
    expect(result.coverage.status).toBe('complete');
  });

  it('waits for a slow page as long as the area allows', async () => {
    vi.useFakeTimers();
    try {
      const result = await fetchThreeDBagArea({ bounds, requireAll: true, fetch: async (_url, init) => {
        vi.advanceTimersByTime(20_000);
        vi.useRealTimers();
        init?.signal?.throwIfAborted();
        return Response.json(page([first], 1));
      } });
      expect(result.coverage.status).toBe('complete');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps admitted pages on an upstream throttle and does not retry or split the failure', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(page([first], 2, 101)))
      .mockImplementationOnce(async () => new Response(null, { status: 429 }));
    const result = await fetchThreeDBagArea({ bounds, fetch });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.pages).toHaveLength(1);
    expect(result.coverage).toMatchObject({ status: 'partial', receivedExtent: null });
    expect(result.coverage.reasons.join(' ')).toMatch(/offset 101.*429/);
  });

  it('refuses an area with gaps when all buildings are required, after one request if there are too many', async () => {
    const incomplete = 'The 3DBAG buildings of this area cannot be loaded completely.';
    expect(siteContext.THREE_D_BAG_AREA_INCOMPLETE).toBe(incomplete);
    const tooMany = vi.fn<typeof globalThis.fetch>(async () => Response.json(page([first], 2001, 101)));
    await expect(fetchThreeDBagArea({ bounds, fetch: tooMany, requireAll: true })).rejects.toThrow(
      `${incomplete} 3DBAG reported 2001 matches`);
    expect(tooMany).toHaveBeenCalledTimes(1);

    const throttled = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(page([first], 2, 101)))
      .mockImplementationOnce(async () => new Response(null, { status: 429 }));
    await expect(fetchThreeDBagArea({ bounds, fetch: throttled, requireAll: true })).rejects.toThrow(incomplete);
  });

  it('keeps a required area whose remarks leave no building out', async () => {
    const flat = page([first, second], 2);
    flat.features[1].CityObjects[second + '-0'].geometry[0].lod = '1.2';
    const withoutLod = await fetchThreeDBagArea({ bounds, fetch: async () => Response.json(flat), requireAll: true });
    expect(withoutLod.coverage.status).toBe('partial');
    expect(withoutLod.coverage.reasons.join(' ')).toMatch(/1 buildings have missing LoD2\.2/);
    const small = await fetchThreeDBagArea({ bounds, fetch: async () => Response.json(page([first, second], 2)), requireAll: true });
    expect(small.coverage.status).toBe('complete');
  });

  it('propagates cancellation after a page was admitted instead of returning stale partial geometry', async () => {
    const controller = new AbortController();
    const reason = new Error('project changed');
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(page([first], 2, 101)))
      .mockImplementationOnce(async (_input, init) => {
        expect(init?.signal?.aborted).toBe(false);
        controller.abort(reason);
        expect(init?.signal?.aborted).toBe(true);
        throw reason;
      });
    await expect(fetchThreeDBagArea({ bounds, fetch, signal: controller.signal })).rejects.toBe(reason);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refuses clipped and wholly out-of-extent areas before fetching when all buildings are required (#14522)', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(page([first], 1)));
    const edge: ThreeDBagAreaOptions['bounds'] = [9950, 400000, 10150, 400200];
    const outside: ThreeDBagAreaOptions['bounds'] = [9000, 400000, 9200, 400200];
    for (const area of [edge, outside]) {
      await expect(fetchThreeDBagArea({ bounds: area, fetch, requireAll: true })).rejects.toThrow(siteContext.THREE_D_BAG_AREA_INCOMPLETE);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('clips requests to the published collection envelope and never treats empty areas as verified', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(page([], 0)));
    const edge: ThreeDBagAreaOptions['bounds'] = [9950, 400000, 10150, 400200];
    const clipped = await fetchThreeDBagArea({ bounds: edge, fetch });
    expect(new URL(String(fetch.mock.calls[0][0])).searchParams.get('bbox')).toBe('10000,400000,10150,400200');
    expect(clipped.coverage).toMatchObject({ status: 'unknown', requestedExtent: edge, receivedExtent: null });
    expect(clipped.coverage.reasons).toHaveLength(2);
    const outside = await fetchThreeDBagArea({ bounds: [9000, 400000, 9200, 400200], fetch });
    expect(outside.coverage.status).toBe('unknown');
    expect(fetch).toHaveBeenCalledTimes(1);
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

describe('PDOK BAG footprints', () => {
  const ring = [[120600, 487100], [120610, 487100], [120610, 487110], [120600, 487100]];
  function item(id: string, status = 'Pand in gebruik') {
    return { type: 'Feature', properties: { identificatie: id, status }, geometry: { type: 'Polygon', coordinates: [ring] } };
  }
  function response(features: ReturnType<typeof item>[], next?: URL, crs = '<http://www.opengis.net/def/crs/EPSG/0/28992>', numberMatched?: number) {
    return Response.json({ type: 'FeatureCollection', numberMatched, numberReturned: features.length, features, links: next ? [{ rel: 'next', href: next.href }] : [] },
      { headers: { 'Content-Crs': crs } });
  }

  it('follows the pages and leaves out demolished buildings', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async input => {
      const next = new URL(String(input));
      next.searchParams.set('cursor', 'next');
      return response([item(first.slice(-16)), item(second.slice(-16), 'Pand gesloopt')], next, undefined, 3);
    }).mockImplementationOnce(async () => response([item('0363100012168596')]));
    const result = await readDutchBagFootprints({ bounds, fetch });
    const inUse = { status: 'Pand in gebruik', polygons: [[ring]], elevation: null };
    expect(result.footprints).toEqual([first, 'NL.IMBAG.Pand.0363100012168596'].map(parentId => ({ parentId, ...inUse })));
    expect(result.coverage.status).toBe('complete');
    expect(result.receipt).toMatchObject({ excluded: 1, pages: 2 });
    expect(fetch.mock.calls[0][1]).toMatchObject({ cache: 'default', redirect: 'error' });
  });

  it('keeps buildings out of use, under conversion or with an unused demolition permit', async () => {
    const statuses = ['Pand buiten gebruik', 'Verbouwing pand', 'Sloopvergunning verleend', 'Pand gesloopt', 'Bouwvergunning verleend'];
    const { footprints, receipt } = await readDutchBagFootprints({ bounds,
      fetch: async () => response(statuses.map((status, i) => item(String(363100012168595 + i).padStart(16, '0'), status))) });
    expect(footprints.map(footprint => footprint.status)).toEqual(statuses.slice(0, 3));
    expect(receipt.excluded).toBe(2);
  });

  it('keeps truncated BAG pages drawable without claiming the full extent (#13876)', async () => {
    const fetch = async () => response([item(first.slice(-16))], undefined, undefined, 2);
    const result = await readDutchBagFootprints({ bounds, fetch });
    expect(result.footprints).toHaveLength(1);
    expect(result.coverage).toMatchObject({ status: 'partial', receivedExtent: null });
    expect(result.coverage.reasons.join(' ')).toMatch(/2 matches.*1 distinct/);
  });

  it('retains a drawable supplement on a widened cursor and refuses an undeclared CRS', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async input => {
      const next = new URL(String(input));
      next.searchParams.set('cursor', 'next');
      next.searchParams.set('bbox', '0,0,1,1');
      return response([item(first.slice(-16))], next);
    });
    const result = await readDutchBagFootprints({ bounds, fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.coverage.status).toBe('partial');
    expect(result.footprints).toHaveLength(1);
    const refused = await readDutchBagFootprints({ bounds, fetch: async () => response([item(first.slice(-16))], undefined, '') });
    expect(refused.footprints).toHaveLength(0);
    expect(refused.coverage.status).toBe('unknown');
  });

  it('rejects the exact abort reason without returning an earlier footprint page', async () => {
    const controller = new AbortController();
    const reason = new Error('building selection changed');
    let requests = 0;
    const fetch: typeof globalThis.fetch = async input => {
      if (++requests === 2) controller.abort(reason);
      const next = new URL(String(input));
      next.searchParams.set('cursor', 'next');
      return response([item(first.slice(-16))], next);
    };
    await expect(readDutchBagFootprints({ bounds, signal: controller.signal, fetch })).rejects.toBe(reason);
    expect(requests).toBe(2);
  });
});
