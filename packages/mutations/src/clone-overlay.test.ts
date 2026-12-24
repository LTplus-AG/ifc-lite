// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';
import { NewEntityMap } from './new-entity-map.js';
import type { IfcAttributeValue } from './types.js';

describe('#12460 #12461 clone-safe overlay snapshots', () => {
  const nonCloneable = (() => 0) as unknown as IfcAttributeValue;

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
    map.set(41, rel(41), 0.5); // Placed first, so the next ordered read sorts.
    expect(map.keys().next().value).toBe(41);
    map.delete(7);
    stop();
    expect(exposed).toEqual([3]);
    expect(Object.keys(map)).toEqual([]);
    map.clear();
    expect(Object.keys(map)).toEqual([]);
  });

  it.each([
    ['snapshotForInspection', (view: MutablePropertyView) => view.snapshotForInspection()],
    ['prepareAtomic', (view: MutablePropertyView) => view.prepareAtomic(() => undefined)],
  ] as const)('preserves the native clone exception through %s', (_method, snapshot) => {
    const view = new MutablePropertyView(null, 'clone-guard');
    const row = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]);
    row.attributes.push(nonCloneable);
    expect(() => snapshot(view)).toThrow(expect.objectContaining({
      constructor: DOMException,
      name: 'DataCloneError',
      code: DOMException.DATA_CLONE_ERR,
      message: expect.stringContaining(`IFC overlay value at overlay.newEntities.get(${row.expressId}).attributes[1])`),
    }));
  });

  it.each([false, true])('reports a revoked proxy with later function present: %s (#12643)', withLaterFunction => {
    const view = new MutablePropertyView(null, 'clone-guard');
    const row = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]);
    const { proxy, revoke } = Proxy.revocable([1], {});
    row.attributes.push(proxy);
    revoke();
    if (withLaterFunction) row.attributes.push(nonCloneable);
    expect(() => view.snapshotForInspection()).toThrow(expect.objectContaining({
      constructor: DOMException,
      name: 'DataCloneError',
      message: expect.stringContaining(`IFC overlay value at overlay.newEntities.get(${row.expressId}).attributes[1])`),
    }));
  });

  it('finds the refused sibling after direct and indirect back-references (#12643)', () => {
    const view = new MutablePropertyView(null, 'clone-guard');
    const row = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]);
    const cycle: IfcAttributeValue[] = [];
    cycle.push(cycle, [cycle], nonCloneable);
    row.attributes.push(cycle);
    expect(() => view.snapshotForInspection()).toThrow(expect.objectContaining({
      name: 'DataCloneError',
      message: expect.stringContaining(`IFC overlay value at overlay.newEntities.get(${row.expressId}).attributes[1][2])`),
    }));
  });
});
