/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { IfcParser } from './ifc-parser.js';
import { attachDataStoreAccessors, type IfcStoreData } from './data-store-accessors.js';

// Wall #10 has two psets (#21 before #51 in byType, linked #51 before #21 in relationships); Wall #11 has one pset + one qset.
const SAMPLE_IFC = [
  'ISO-10303-21;', 'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('sample.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
  "#10=IFCWALL('0000000000000000000010',$,'Wall-1',$,$,$,$,$,$);",
  "#11=IFCWALL('0000000000000000000011',$,'Wall-2',$,$,$,$,$,$);",
  "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);",
  "#21=IFCPROPERTYSET('0000000000000000000021',$,'Pset_WallCommon',$,(#20));",
  "#50=IFCPROPERTYSINGLEVALUE('Acoustic',$,IFCLABEL('45dB'),$);",
  "#51=IFCPROPERTYSET('0000000000000000000051',$,'Pset_WallExtra',$,(#50));",
  "#52=IFCRELDEFINESBYPROPERTIES('0000000000000000000052',$,$,$,(#10),#51);",
  "#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#10,#11),#21);",
  "#30=IFCQUANTITYLENGTH('Length',$,$,4.5,$);",
  "#31=IFCELEMENTQUANTITY('0000000000000000000031',$,'Qto_WallBaseQuantities',$,$,(#30));",
  "#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#10,#11),#31);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

function defineLazy(target: IfcStoreData, propMap: Map<number, number[]>, qtoMap: Map<number, number[]>, counts: { p: number; q: number }): void {
  const def = (key: 'onDemandPropertyMap' | 'onDemandQuantityMap', val: Map<number, number[]>, bump: () => void) => Object.defineProperty(target, key, {
    configurable: true, enumerable: true, get() { bump(); Object.defineProperty(target, key, { value: val, configurable: true, enumerable: true }); return val; },
  });
  def('onDemandPropertyMap', propMap, () => { counts.p++; }); def('onDemandQuantityMap', qtoMap, () => { counts.q++; });
}

describe('attachDataStoreAccessors O(degree) lazy on-demand lookup', () => {
  it('reads the current bytes and index by id and by type after a store refresh', async () => {
    const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
    const store = await parse(SAMPLE_IFC);
    const renamed = SAMPLE_IFC.replace('Wall-1', 'Wall-X');
    const updated = await parse(renamed.replaceAll('#10', '#12'));
    expect(store.getEntity(10)?.attributes[2]).toBe('Wall-1');
    store.source = (await parse(renamed)).source;
    expect(store.getEntitiesByType('IfcWall')[0]?.attributes[2]).toBe('Wall-X');
    store.source = updated.source;
    store.entityIndex = updated.entityIndex;
    expect(store.getEntity(10)).toBeNull();
    expect(store.getEntity(12)?.attributes[2]).toBe('Wall-X');
    expect(store.getEntitiesByType('IfcWall').map(wall => wall.expressId).sort((a, b) => a - b)).toEqual([11, 12]);
  });

  it('resolves deferredEntityIndex atoms via getEntity, keeps primary precedence and deferred byType semantics, and refreshes on deferred swaps', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(SAMPLE_IFC).buffer, {
      disableWorkerScan: true,
      deferPropertyAtomIndex: true,
    });
    expect(store.entityIndex.byId.has(20)).toBe(false);
    expect(store.entityIndex.byId.has(30)).toBe(false);
    expect(store.deferredEntityIndex?.has(20)).toBe(true);
    expect(store.deferredEntityIndex?.has(30)).toBe(true);
    expect(store.getEntity(20)?.attributes[0]).toBe('FireRating');
    expect(store.getEntity(30)?.attributes[0]).toBe('Length');
    expect(store.getEntitiesByType('IfcPropertySingleValue')).toEqual([]);
    expect(store.getEntitiesByType('IfcQuantityLength')).toEqual([]);

    const ref20 = store.deferredEntityIndex!.get(20)!;
    const ref50 = store.deferredEntityIndex!.get(50)!;
    const origEntityIndex = store.entityIndex;
    const primaryOverride = new Map(origEntityIndex.byId);
    primaryOverride.set(20, ref50);
    store.entityIndex = { ...origEntityIndex, byId: primaryOverride };
    expect(store.getEntity(20)?.attributes[0]).toBe('Acoustic');

    store.entityIndex = origEntityIndex;
    expect(store.getEntity(20)?.attributes[0]).toBe('FireRating');

    store.deferredEntityIndex = new Map([[20, ref50]]);
    expect(store.getEntity(20)?.attributes[0]).toBe('Acoustic');

    delete store.deferredEntityIndex;
    expect(store.getEntity(20)).toBeNull();

    const { getEntity: _ge, getEntitiesByType: _get, getProperties: _gp, getQuantities: _gq, ...rest } = store;
    const restored = attachDataStoreAccessors({ ...rest, deferredEntityIndex: new Map([[20, ref20]]) });
    expect(restored.getEntity(20)?.attributes[0]).toBe('FireRating');
    restored.deferredEntityIndex = new Map([[20, ref50]]);
    expect(restored.getEntity(20)?.attributes[0]).toBe('Acoustic');
  });

  it('isolates shallow-spread store copies (including onSpatialReady) while keeping detached accessors bound', async () => {
    let partialStore: IfcDataStore | undefined;
    const parseDeferred = (text: string, onSpatialReady?: (partial: IfcDataStore) => void) =>
      new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, {
        disableWorkerScan: true,
        deferPropertyAtomIndex: true,
        onSpatialReady,
      });
    const store = await parseDeferred(SAMPLE_IFC, partial => { partialStore = partial; });
    const altStore = await parseDeferred(SAMPLE_IFC.replace('Wall-1', 'Wall-X'));

    expect(partialStore?.relationshipsPending).toBe(true);
    expect(partialStore?.getEntity(10)?.attributes[2]).toBe('Wall-1');
    const remappedPartial = new Map(partialStore!.entityIndex.byId);
    remappedPartial.set(10, partialStore!.entityIndex.byId.get(11)!);
    partialStore!.entityIndex = { ...partialStore!.entityIndex, byId: remappedPartial };
    expect(partialStore!.getEntity(10)?.attributes[2]).toBe('Wall-2');
    expect(store.getEntity(10)?.attributes[2]).toBe('Wall-1');

    const copy: IfcDataStore = {
      ...store,
      source: altStore.source,
      entityIndex: altStore.entityIndex,
      deferredEntityIndex: undefined,
    };
    expect(copy.getEntity(10)?.attributes[2]).toBe('Wall-X');
    expect(copy.getEntitiesByType('IfcWall')[0]?.attributes[2]).toBe('Wall-X');
    expect(copy.getEntity(20)).toBeNull();
    expect(store.getEntity(10)?.attributes[2]).toBe('Wall-1');
    expect(store.getEntitiesByType('IfcWall')[0]?.attributes[2]).toBe('Wall-1');
    expect(store.getEntity(20)?.attributes[0]).toBe('FireRating');

    const copyWithout10 = new Map(copy.entityIndex.byId);
    copyWithout10.delete(10);
    copy.entityIndex = { ...copy.entityIndex, byId: copyWithout10 };
    expect(copy.getEntity(10)).toBeNull();
    expect(store.getEntity(10)?.attributes[2]).toBe('Wall-1');

    const { getEntity, getEntitiesByType } = store;
    expect(getEntity(10)?.attributes[2]).toBe('Wall-1');
    expect(getEntity(20)?.attributes[0]).toBe('FireRating');
    expect(getEntitiesByType('IfcWall')[0]?.attributes[2]).toBe('Wall-1');
    store.source = altStore.source;
    store.entityIndex = altStore.entityIndex;
    store.deferredEntityIndex = new Map([[20, altStore.deferredEntityIndex!.get(50)!]]);
    expect(getEntity(10)?.attributes[2]).toBe('Wall-X');
    expect(getEntity(20)?.attributes[0]).toBe('Acoustic');
    expect(getEntitiesByType('IfcWall')[0]?.attributes[2]).toBe('Wall-X');
  });

  it('matches fresh and byType-rebuilt maps without materializing, and falls back cleanly', async () => {
    const fresh = await new IfcParser().parseColumnar(new TextEncoder().encode(SAMPLE_IFC).buffer);
    const { getEntity: _ge, getEntitiesByType: _get, getProperties: _gp, getQuantities: _gq, onDemandPropertyMap: _op, onDemandQuantityMap: _oq, ...rest } = fresh;

    const freshCounts = { p: 0, q: 0 }, freshLazyData: IfcStoreData = { ...rest };
    defineLazy(freshLazyData, fresh.onDemandPropertyMap!, fresh.onDemandQuantityMap!, freshCounts);
    const freshLazy = attachDataStoreAccessors(freshLazyData, { directLazyLookup: true });
    const lazyQto = freshLazy.getQuantities(11);
    expect(lazyQto).toEqual([expect.objectContaining({ name: 'Qto_WallBaseQuantities', quantities: [expect.objectContaining({ name: 'Length', value: 4.5 })] })]);
    expect([freshLazy.getProperties(11), lazyQto]).toEqual([fresh.getProperties(11), fresh.getQuantities(11)]);
    expect([freshLazy.getProperties(999), freshLazy.getQuantities(999), freshCounts]).toEqual([[], [], { p: 0, q: 0 }]);

    expect(fresh.relationships.inverse.getTargets(10, RelationshipType.DefinesByProperties).filter((id) => id === 21 || id === 51)).toEqual([51, 21]);
    const rebuiltProps = new Map<number, number[]>();
    for (const psetId of fresh.entityIndex.byType.get('IFCPROPERTYSET') ?? []) {
      for (const eid of fresh.relationships.getRelated(psetId, RelationshipType.DefinesByProperties, 'forward')) {
        const list = rebuiltProps.get(eid) ?? []; list.push(psetId); rebuiltProps.set(eid, list);
      }
    }
    const orderCounts = { p: 0, q: 0 }, orderData: IfcStoreData = { ...rest };
    defineLazy(orderData, rebuiltProps, fresh.onDemandQuantityMap!, orderCounts);
    const orderStore = attachDataStoreAccessors(orderData, { directLazyLookup: true });
    const directProps = orderStore.getProperties(10);
    expect([directProps.map((p) => p.name), orderCounts]).toEqual([['Pset_WallCommon', 'Pset_WallExtra'], { p: 0, q: 0 }]);
    void orderStore.onDemandPropertyMap;
    expect(orderStore.getProperties(10)).toEqual(directProps);

    const defaultCounts = { p: 0, q: 0 }, defaultData: IfcStoreData = { ...rest };
    defineLazy(defaultData, fresh.onDemandPropertyMap!, fresh.onDemandQuantityMap!, defaultCounts);
    expect(attachDataStoreAccessors(defaultData).getProperties(11)).toEqual(fresh.getProperties(11));
    expect(defaultCounts.p).toBeGreaterThan(0);

    const noInvCounts = { p: 0, q: 0 }, noInverseData: IfcStoreData = { ...rest };
    Reflect.set(noInverseData, 'relationships', undefined);
    defineLazy(noInverseData, fresh.onDemandPropertyMap!, fresh.onDemandQuantityMap!, noInvCounts);
    const noInv = attachDataStoreAccessors(noInverseData, { directLazyLookup: true });
    expect([noInv.getProperties(11), noInv.getQuantities(11)]).toEqual([fresh.getProperties(11), fresh.getQuantities(11)]);
    expect(noInvCounts.p).toBeGreaterThan(0); expect(noInvCounts.q).toBeGreaterThan(0);
  });
});
