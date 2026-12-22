/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { planContext, SWISS_CONTEXT_CATALOG, buildSwissContextFromPlan, buildSiteContext } from '../src/index.js';
import { parseContextCatalog } from '../src/catalog/validate.js';
import type { ContextCatalog, ContextDatasetDescriptor } from '../src/catalog/types.js';
import { stubGeodata } from './stub-geodata.js';

function dataset(id: string, bounds: [number, number, number, number], priority = 0): ContextDatasetDescriptor {
  return {
    ...structuredClone(SWISS_CONTEXT_CATALOG.datasets[2]),
    providerId: 'fixture', datasetId: id, adapterId: 'fixture-adapter',
    sourceRevision: 'fixture-1', release: '2026-01', priority,
    coverage: { bounds: [bounds], confidence: 'verified' },
    frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  };
}
const request = { bounds: [4, 51, 8, 53] as [number, number, number, number], layers: ['buildings'] as ['buildings'], availableAdapters: ['fixture-adapter'] };
function catalog(...datasets: ContextDatasetDescriptor[]): ContextCatalog { return { schemaVersion: 1, revision: 'fixture-1', datasets }; }

describe('#13091 bounded provider planning', () => {
  it('plans an injected non-Swiss source without converting to LV95', () => {
    const plan = planContext(request, catalog(dataset('regional', request.bounds)));
    expect(plan.layers[0].status).toBe('planned');
    expect(plan.layers[0].patches[0].choices[0].frame.crs).toBe('EPSG:28992');
    expect(plan.bounds).toEqual(request.bounds);
  });
  it('partitions cross-border coverage deterministically and preserves baseline alternatives', () => {
    const baseline = dataset('baseline', request.bounds);
    const regional = dataset('regional', [4, 51, 6, 53], 10);
    const a = planContext(request, catalog(baseline, regional));
    const b = planContext(request, catalog(regional, baseline));
    expect(a).toEqual(b);
    expect(a.layers[0].patches.map(p => p.choices.map(c => c.datasetId))).toEqual([['regional', 'baseline'], ['baseline']]);
    // Neither catalog footprint becomes a decoded replacement mask.
    expect(a.layers[0].patches[0].choices[1].datasetId).toBe('baseline');
  });
  it('honors explicit preference and clones source choices across retries', () => {
    const source = catalog(dataset('regional', request.bounds, 10), dataset('baseline', request.bounds));
    const chosen = planContext({ ...request, preferredDatasetIds: ['fixture/baseline'] }, source);
    source.datasets[1].release = 'new-release';
    expect(chosen.layers[0].patches[0].choices[0].release).toBe('2026-01');
    expect(chosen.layers[0].patches[0].choices[0].datasetId).toBe('baseline');
  });
  it('distinguishes per-layer absence, no-data, unknown and unversioned coverage', () => {
    const d = dataset('regional', [4, 51, 6, 53]);
    d.coverage.confidence = 'unknown'; d.release = null;
    const result = planContext({ ...request, layers: ['terrain', 'buildings'] }, catalog(d));
    expect(result.layers[0].status).toBe('unavailable');
    expect(result.layers[1].status).toBe('partial');
    expect(result.layers[1].gaps.map(g => g.reason)).toEqual(['coverage-unknown', 'unversioned-source', 'no-source']);
    d.coverage.confidence = 'no-data';
    expect(planContext(request, catalog(d)).layers[0].gaps[0].reason).toBe('no-data');
  });
  it('enforces adapter, operation, credential and use admission without changing known coverage', () => {
    const d = dataset('regional', request.bounds);
    expect(planContext({ ...request, availableAdapters: [] }, catalog(d)).layers[0].gaps[0].reason).toBe('unsupported-capability');
    d.requiredCapabilities = ['vertical-grid'];
    expect(planContext(request, catalog(d)).layers[0].gaps[0].reason).toBe('unsupported-capability');
    d.requiredCapabilities = []; d.endpoint.credentialScope = 'tenant-a';
    expect(planContext(request, catalog(d)).layers[0].gaps[0].reason).toBe('credentials-required');
    expect(planContext({ ...request, credentialScopes: ['tenant-b'] }, catalog(d)).layers[0].status).toBe('unavailable');
    expect(planContext({ ...request, credentialScopes: ['tenant-a'] }, catalog(d)).layers[0].status).toBe('planned');
    d.endpoint.credentialScope = null;
    expect(planContext({ ...request, permittedUse: 'export' }, catalog(d)).layers[0].gaps[0].reason).toBe('use-not-permitted');
    d.health = 'unavailable';
    expect(planContext(request, catalog(d)).layers[0].patches[0].choices[0].coverage.confidence).toBe('verified');
  });
  it('rejects executable descriptor keys, unscoped endpoints and oversized discovery', () => {
    expect(() => parseContextCatalog({ ...catalog(), execute: 'https://evil.test/plugin.js' })).toThrow();
    const d = dataset('regional', request.bounds); d.endpoint.urls = ['https://evil.test/data'];
    expect(() => parseContextCatalog(catalog(d))).toThrow(/scoped hosts/);
    expect(() => parseContextCatalog(' '.repeat(262145))).toThrow(/budget/);
    expect(() => planContext(request, catalog(...Array.from({ length: 65 }, (_, i) => dataset(`d${i}`, request.bounds))))).toThrow(/at most 64/);
  });
  it('preserves the actual Swiss terrain and parcel adapter behavior', async () => {
    const plan = planContext({ bounds: [7.4, 46.9, 7.5, 47], layers: ['terrain', 'parcel'] });
    const first = stubGeodata(); const second = stubGeodata();
    const options = { centre: { x: 2600000, y: 1200000 }, radius: 5, resolution: 5, layers: ['terrain', 'parcel'] as ['terrain', 'parcel'] };
    const actual = await buildSwissContextFromPlan(plan, { ...options, geodata: first });
    const expected = await buildSiteContext({ ...options, geodata: second });
    expect(actual).toEqual(expected);
    expect(first.calls).toEqual(second.calls);
  });
  it('retains Swiss live service declarations and refuses executing a foreign adapter', async () => {
    const swiss = planContext({ bounds: [8.5, 47.3, 8.6, 47.4], layers: ['terrain', 'parcel', 'buildings'] });
    expect(swiss.layers.map(l => l.status)).toEqual(['partial', 'partial', 'partial']);
    expect(swiss.layers.flatMap(l => l.patches.flatMap(p => p.choices.map(c => c.release)))).toEqual([null, null, null]);
    await expect(buildSwissContextFromPlan(planContext(request, catalog(dataset('regional', request.bounds))), {
      centre: { x: 2680000, y: 1240000 }, radius: 100, layers: ['buildings'], geodata: stubGeodata(),
    })).rejects.toThrow(/another adapter/);
  });
});
