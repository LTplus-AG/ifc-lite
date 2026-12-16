/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { changeSetToOps } from './change-set-to-ops.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { snapshotOverlay, restoreOverlay } from './overlay-snapshot.js';

const name = 'Custom:Common';
const base = ['bad', 'good'].map((globalId, i) => ({
  name, globalId, properties: [{ name: 'Rating', type: 0, value: i ? 'EI60' : '' }],
}));
function fixture() {
  const view = new MutablePropertyView(null, 'test');
  view.setOnDemandExtractor(() => base);
  view.setQuantityExtractor(() => base.map(({ globalId }) => ({
    name, globalId, quantities: [{ name: 'Count', type: 0, value: 1 }],
  })));
  return view;
}
const ids = (view: MutablePropertyView) => [
  view.getForEntity(1).map(s => s.globalId), view.getQuantitiesForEntity(1).map(s => s.globalId),
];

describe('deleting one occurrence by GlobalId (#13829)', () => {
  it('isolates kind, owner and name through undo, redo and whole-set deletion', () => {
    const view = fixture();
    const mutation = view.deletePropertySet(1, name, { globalId: 'bad' });
    expect(view.getPropertyValue(1, name, 'Rating')).toBe('EI60');
    expect(view.getForEntity(1, () => base).map(s => s.globalId)).toEqual(['good']);
    expect(view.getForEntity(2)).toHaveLength(2);
    expect(ids(view)).toEqual([['good'], ['bad', 'good']]);
    expect(view.getEffectiveChanges(1)).toMatchObject([{ kind: 'pset-deleted', setName: name, setGlobalId: 'bad' }]);
    view.restoreSetOverlay(mutation.setOverlay!.before);
    expect(view.hasChanges()).toBe(false);
    expect(view.getForEntity(1)).toHaveLength(2);
    view.restoreSetOverlay(mutation.setOverlay!.after);
    const all = view.deletePropertySet(1, name);
    expect(view.getForEntity(1)).toEqual([]);
    view.restoreSetOverlay(all.setOverlay!.before);
    expect(view.getForEntity(1).map(s => s.globalId)).toEqual(['good']);
  });

  it('preserves both targets when replayed or restored without a journal', () => {
    const view = fixture();
    view.deletePropertySet(1, name, { globalId: 'bad' });
    view.deleteQuantitySet(1, name, { globalId: 'good' });
    const replay = fixture();
    replay.importMutations(view.exportMutations());
    expect(ids(replay)).toEqual([['good'], ['bad']]);
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const restored = fixture();
    const dto = JSON.parse(snapshotOverlay(view, options));
    dto.journal = [];
    restoreOverlay(restored, JSON.stringify(dto), options);
    expect(ids(restored)).toEqual(ids(replay));
    restored.clear();
    expect(ids(restored)).toEqual([['bad', 'good'], ['bad', 'good']]);
  });

  it('refuses to publish a selective removal as a whole component deletion', () => {
    const view = fixture();
    view.deletePropertySet(1, name, { globalId: 'bad' });
    const changes = { id: '1', name: 'test', applied: true, createdAt: 0, mutations: view.getMutations() };
    expect(() => changeSetToOps(changes, { globalIdOf: () => 'wall' })).toThrow(/GlobalId/);
  });

  it('never widens a missing or invalid identifier to a name-only deletion', () => {
    const view = fixture();
    expect(() => view.deletePropertySet(1, name, { globalId: '' })).toThrow(/GlobalId/);
    view.deletePropertySet(1, name, { globalId: 'absent' });
    view.deleteQuantitySet(1, 'Other', { globalId: 'good' });
    expect(ids(view)).toEqual([['bad', 'good'], ['bad', 'good']]);
  });
});
