// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';

const setName = 'Pset_WallCommon';
const owner = 10;
const setFireRating = (view: MutablePropertyView, value = 'EI60') =>
  view.setProperty(owner, setName, 'FireRating', value);
const deleteSet = (view: MutablePropertyView) => view.deletePropertySet(owner, setName);

function makeView() {
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor(id => id === owner ? [{
    name: setName, properties: [
      { name: 'FireRating', type: 0, value: 'EI30' },
      { name: 'Reference', type: 0, value: 'A' },
    ],
  }] : []);
  return view;
}

const visible = (view: MutablePropertyView) => view.getForEntity(owner).map(set =>
  [set.name, set.properties.map(({ name, value }) => [name, value])]);

describe('ordered property journal replay (#15105)', () => {
  const edits = [
    { name: 'create member', first: (view: MutablePropertyView) => view.setProperty(owner, setName, 'Finish', 'B'), second: deleteSet },
    { name: 'update member', first: (view: MutablePropertyView) => setFireRating(view), second: deleteSet },
    { name: 'delete member', first: (view: MutablePropertyView) => view.deleteProperty(owner, setName, 'FireRating'), second: (view: MutablePropertyView) => setFireRating(view) },
    { name: 'create set', first: (view: MutablePropertyView) => view.createPropertySet(owner, setName, [{ name: 'Finish', value: 'B' }]), second: deleteSet },
  ];
  it.each(edits.flatMap(edit => [false, true].map(reverse => ({ ...edit, reverse }))))(
    'repeats the $name journal live and reopened (opposite order: $reverse)',
    ({ first, second, reverse }) => {
      const source = makeView();
      if (reverse) { second(source); first(source); } else { first(source); second(source); }
      expect(source.getMutations()).toHaveLength(2);
      const journal = source.exportMutations();
      const expected = visible(source);

      const received = makeView();
      received.importMutations(journal);
      expect(visible(received)).toEqual(expected);
      received.importMutations(journal);
      expect(visible(received)).toEqual(expected);

      const reopened = makeView();
      reopened.importMutations(received.exportMutations());
      expect(visible(reopened)).toEqual(expected);
      reopened.importMutations(journal);
      expect(visible(reopened)).toEqual(expected);
    },
  );

  it('replays a complete journal after its earlier write-only version', () => {
    const source = makeView();
    setFireRating(source);
    const write = source.exportMutations();
    const deletion = deleteSet(source);
    const complete = source.exportMutations();

    const received = makeView();
    received.importMutations(complete);
    expect(visible(received)).toEqual([]);
    received.importMutations(write);
    expect(received.getPropertyValue(owner, setName, 'FireRating')).toBe('EI60');
    received.importMutations(complete);
    expect(visible(received)).toEqual([]);

    const partial = makeView();
    partial.applyMutations([deletion]);
    expect(visible(partial)).toEqual([]);
    partial.importMutations(complete);
    expect(visible(partial)).toEqual([]);
  });

  it('replays a deletion again after an undo', () => {
    const source = makeView();
    deleteSet(source);
    const journal = source.exportMutations();
    const received = makeView();
    received.importMutations(journal);
    expect(visible(received)).toEqual([]);
    const deletion = received.getMutations().find(row => row.type === 'DELETE_PROPERTY_SET')!;
    received.restoreSetOverlay(deletion.setOverlay!.before);
    expect(received.getPropertyValue(owner, setName, 'FireRating')).toBe('EI30');
    received.importMutations(journal);
    expect(visible(received)).toEqual([]);
  });
});
