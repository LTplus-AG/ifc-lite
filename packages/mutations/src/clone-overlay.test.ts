// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { cloneOverlay, OverlayCloneError } from './clone-overlay.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { NewEntityMap } from './new-entity-map.js';
import type { IfcAttributeValue } from './types.js';

describe('#12460 #12461 clone-safe overlay snapshots', () => {
  // WebKit structured-clones a Map's own enumerable properties and throws
  // DataCloneError on the index's callbacks and WeakRef. Node and Chromium
  // drop them, so the observable contract here is "no enumerable own keys".
  it('keeps every index field off the enumerable own properties WebKit clones', () => {
    const rel = (id: number) => ({ expressId: id, type: 'IfcRelVoidsElement', attributes: [null, null, null, null, '#900', `#${id + 500}`] });
    const map = new NewEntityMap(Array.from({ length: 40 }, (_, i) => [i + 1, rel(i + 1)] as const));
    expect(Object.keys(map)).toEqual([]);

    const exposed: number[] = [];
    const stop = map.watchAttributeExposure(id => exposed.push(id));
    void map.get(3)!.attributes;
    expect([...map.referenceSlotIds('IFCRELVOIDSELEMENT', 4, 900)]).toHaveLength(40);
    expect([...map.referencing(900)]).toHaveLength(40);
    map.restoreOrder([...map.keys()].reverse());
    map.delete(7);
    stop();
    expect(exposed).toEqual([3]);
    expect(Object.keys(map)).toEqual([]);
    // The exercise above reached the fields that cannot be cloned.
    for (const field of ['exposureCallback', 'weakSelf', 'slots', 'exposed', 'exposureListeners', 'byReference']) {
      expect(Reflect.get(map, field), field).toBeDefined();
    }
    map.clear();
    expect(Object.keys(map)).toEqual([]);
  });

  it('names the refused value instead of a bare DataCloneError', () => {
    const state = { tombstones: new Set([1]), newEntities: new Map([[5, { expressId: 5, attributes: [1, () => 0] }]]) };
    let thrown: unknown;
    try { cloneOverlay(state); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(OverlayCloneError);
    expect(thrown).toMatchObject({ name: 'OverlayCloneError', path: 'overlay.newEntities.get(5).attributes[1]' });
    expect((thrown as Error).cause).toMatchObject({ name: 'DataCloneError' });
  });

  it('reports the path through an overlay view snapshot', () => {
    const view = new MutablePropertyView(null, 'clone-guard');
    const row = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]);
    row.attributes.push((() => 0) as unknown as IfcAttributeValue);
    expect(() => view.snapshotForInspection()).toThrow(expect.objectContaining({
      name: 'OverlayCloneError', path: `overlay.newEntities.get(${row.expressId}).attributes[1]`,
    }));
  });
});
