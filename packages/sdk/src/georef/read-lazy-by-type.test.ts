/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as parser from '@ifc-lite/parser';
import * as readGeoref from './read.js';

const GEOREF_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('georef.ifc','',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,(#2),$);",
  "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);",
  '#3=IFCAXIS2PLACEMENT3D(#4,$,$);',
  '#4=IFCCARTESIANPOINT((0.,0.,0.));',
  "#5=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+','LHN95','Swiss Oblique Mercator',$,$);",
  '#6=IFCMAPCONVERSION(#2,#5,2600000.,1200000.,500.,1.,0.,1.);',
  "#7=IFCSITE('0000000000000000000007',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,0,0),(8,32,0,0),400.,$,$);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

describe('georef read overlay over LazyByTypeMap', () => {
  it('supports size, has, get, keys, values, entries, and forEach without materializing unrelated buckets', () => {
    expect(parser.LazyByTypeMap).toBeDefined();
    expect(readGeoref.overlayByTypeMap).toBeDefined();
    const base = new parser.LazyByTypeMap({
      expressIds: Uint32Array.from([4, 6, 7]),
      typeIndices: Uint16Array.from([0, 1, 2]),
      typeStrings: ['IFCCARTESIANPOINT', 'IFCMAPCONVERSION', 'IFCSITE'],
    });
    let pointGets = 0;
    const origGet = base.get.bind(base);
    base.get = (k: string) => {
      if (k === 'IFCCARTESIANPOINT') pointGets++;
      return origGet(k);
    };

    const overrides = new Map<string, number[] | null>([
      ['IFCMAPCONVERSION', null],
      ['IFCSITE', [77]],
      ['IFCRIGIDOPERATION', [99]],
    ]);
    const view = readGeoref.overlayByTypeMap(base, overrides);

    expect(view instanceof Map).toBe(true);
    expect('getTypeCounts' in view).toBe(false);
    expect(view.size).toBe(3); // IFCCARTESIANPOINT + IFCSITE (overridden) + IFCRIGIDOPERATION (added), - IFCMAPCONVERSION
    expect(view.has('IFCMAPCONVERSION')).toBe(false);
    expect(view.get('IFCMAPCONVERSION')).toBeUndefined();
    expect(view.has('IFCSITE')).toBe(true);
    expect(view.get('IFCSITE')).toEqual([77]);
    expect(view.has('IFCRIGIDOPERATION')).toBe(true);
    expect(view.get('IFCRIGIDOPERATION')).toEqual([99]);
    expect([...view.keys()]).toEqual(['IFCCARTESIANPOINT', 'IFCSITE', 'IFCRIGIDOPERATION']);
    // None of the above should materialize IFCCARTESIANPOINT!
    expect(pointGets).toBe(0);

    // Iteration methods honor overrides and never leak deleted IFCMAPCONVERSION
    expect([...view.entries()]).toEqual([
      ['IFCCARTESIANPOINT', [4]],
      ['IFCSITE', [77]],
      ['IFCRIGIDOPERATION', [99]],
    ]);
    expect([...view.values()]).toEqual([[4], [77], [99]]);
    const visited: Array<[string, number[]]> = [];
    view.forEach((v, k) => visited.push([k, v]));
    expect(visited).toEqual([
      ['IFCCARTESIANPOINT', [4]],
      ['IFCSITE', [77]],
      ['IFCRIGIDOPERATION', [99]],
    ]);
    expect(() => view.set('X', [1])).toThrow(/read-only/);
    expect(() => view.delete('IFCSITE')).toThrow(/read-only/);
    expect(() => view.clear()).toThrow(/read-only/);
  });

  it('readSourceGeoreferencing and readWithoutGeoreferencing never materialize unrelated LazyByTypeMap buckets', async () => {
    expect(parser.LazyByTypeMap).toBeDefined();
    const bytes = new TextEncoder().encode(GEOREF_IFC);
    const baseStore = await new parser.IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    // Swap byType to a LazyByTypeMap built from the real parsed store so we can observe bucket reads.
    const types: string[] = [];
    const ids: number[] = [];
    const typeIdx: number[] = [];
    for (const [t, list] of baseStore.entityIndex.byType) {
      const idx = types.length;
      types.push(t);
      for (const id of list) {
        ids.push(id);
        typeIdx.push(idx);
      }
    }
    const lazyByType = new parser.LazyByTypeMap({
      expressIds: Uint32Array.from(ids),
      typeIndices: Uint16Array.from(typeIdx),
      typeStrings: types,
    });
    let pointGets = 0;
    const origGet = lazyByType.get.bind(lazyByType);
    lazyByType.get = (k: string) => {
      if (k === 'IFCCARTESIANPOINT') pointGets++;
      return origGet(k);
    };
    const store = {
      ...baseStore,
      georeferencing: undefined,
      entityIndex: { ...baseStore.entityIndex, byType: lazyByType },
    };

    const full = readGeoref.readSourceGeoreferencing(store, 'm');
    expect(full.source).toBe('IfcMapConversion');
    expect(full.MapConversion?.Eastings).toBe(2600000);
    expect(pointGets).toBe(0);

    const withDeletedCrsAndConv = readGeoref.readSourceGeoreferencing(store, 'm', (id) => id === 5 || id === 6);
    expect(withDeletedCrsAndConv.source).toBe('IfcSite');
    expect(withDeletedCrsAndConv.MapConversion).toBeNull();
    expect(withDeletedCrsAndConv.site?.expressId).toBe(7);
    expect(pointGets).toBe(0);

    const withoutGeorefKeepSite = readGeoref.readWithoutGeoreferencing(store, 'm', false);
    expect(withoutGeorefKeepSite.source).toBe('IfcSite');
    expect(withoutGeorefKeepSite.site?.expressId).toBe(7);
    expect(pointGets).toBe(0);

    const withoutGeoref = readGeoref.readWithoutGeoreferencing(store, 'm', false, (id) => id === 7);
    expect(withoutGeoref.hasGeoreference).toBe(false);
    expect(withoutGeoref.source).toBeNull();
    expect(pointGets).toBe(0);
  });

  // The overlay replaced `new Map(byType)` + set/delete for EVERY caller, not
  // only lazy ones. Proof that a plain-Map store reads identically: the view's
  // only consumer is `extractGeoreferencingOnDemand` (it calls `byType.get`),
  // and the view is never retained, mutated or cloned.
  it('reads exactly like the Map copy it replaced when the base is a plain Map', async () => {
    const base = new Map<string, number[]>([['IFCSITE', [7, 8]], ['IFCMAPCONVERSION', [6]], ['IFCWALL', [9]]]);
    const overrides = new Map<string, number[] | null>([
      ['IFCSITE', [7]], ['IFCMAPCONVERSION', null], ['IFCPROJECTEDCRS', null], ['IFCRIGIDOPERATION', [99]],
    ]);
    const copy = new Map(base);
    for (const [key, value] of overrides) {
      if (value === null) copy.delete(key); else copy.set(key, value);
    }
    const view = readGeoref.overlayByTypeMap(base, overrides);
    expect(view.size).toBe(copy.size);
    expect([...view]).toEqual([...copy]);
    expect([...view.keys()]).toEqual([...copy.keys()]);
    expect([...view.values()]).toEqual([...copy.values()]);
    for (const key of [...base.keys(), ...overrides.keys(), 'IFCSLAB']) {
      expect(view.has(key)).toBe(copy.has(key));
      expect(view.get(key)).toEqual(copy.get(key));
    }

    const GEOREF_TYPES = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED', 'IFCRIGIDOPERATION', 'IFCPROJECTEDCRS', 'IFCGEOGRAPHICCRS', 'IFCWELLKNOWNTEXT'];
    const store = await new parser.IfcParser().parseColumnar(new TextEncoder().encode(GEOREF_IFC).buffer, { disableWorkerScan: true });
    expect(store.entityIndex.byType.constructor).toBe(Map);
    const readCopy = (edit: (byType: Map<string, number[]>) => void) => {
      const byType = new Map(store.entityIndex.byType);
      edit(byType);
      const view = Object.create(store) as typeof store;
      Object.defineProperty(view, 'georeferencing', { value: undefined, enumerable: true });
      Object.defineProperty(view, 'entityIndex', { value: { ...store.entityIndex, byType }, enumerable: true });
      const info = parser.extractGeoreferencingOnDemand(view);
      const state = readGeoref.emptyGeoreferencingState('m', String(store.schemaVersion ?? ''));
      return info ? readGeoref.fromGeoreferenceInfo(state, info, store) : state;
    };
    const deleted = (id: number) => id === 5 || id === 6;
    expect(readGeoref.readSourceGeoreferencing(store, 'm', deleted)).toEqual(readCopy((byType) => {
      for (const t of ['IFCPROJECTEDCRS', 'IFCMAPCONVERSION']) byType.set(t, (byType.get(t) ?? []).filter((id) => !deleted(id)));
    }));
    expect(readGeoref.readWithoutGeoreferencing(store, 'm', false)).toEqual(readCopy((byType) => {
      for (const t of GEOREF_TYPES) byType.delete(t);
    }));
    expect(readGeoref.readWithoutGeoreferencing(store, 'm', true, (id) => id === 7)).toEqual(readCopy((byType) => {
      byType.set('IFCSITE', []);
      for (const t of [...GEOREF_TYPES, 'IFCPROPERTYSET']) byType.delete(t);
    }));
  });
});
