// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';

it('keeps a restored creation between the imported edits and records it only once (#15105)', () => {
  const source = new MutablePropertyView(null, 'source');
  source.setExpressIdWatermark(10);
  source.setAttribute(10, 'Name', 'Before');
  const created = source.createEntity('IfcWall', ['1A00000000000000000011']);
  source.setAttribute(11, 'Name', 'After');

  const received = new MutablePropertyView(null, 'received');
  received.restoreNewEntity(created);
  received.importMutations(source.exportMutations());
  const rows = received.getMutations();
  expect(rows.map(({ type, entityId }) => [type, entityId])).toEqual([
    ['UPDATE_ATTRIBUTE', 10], ['CREATE_ENTITY', 11], ['UPDATE_ATTRIBUTE', 11],
  ]);
  expect(rows[1]).toMatchObject({ id: created.creationId, modelId: 'received' });
  received.importMutations(source.exportMutations());
  expect(received.getMutations().filter(row => row.type === 'CREATE_ENTITY')).toEqual([rows[1]]);
});

it.each([undefined, 'different-creation'])('does not take chronology from a different creation (%s) (#15105)', (creationId) => {
  const source = new MutablePropertyView(null, 'source');
  const created = source.createEntity('IfcWall', ['1A00000000000000000001']);
  const received = new MutablePropertyView(null, 'received');
  received.restoreNewEntity({ ...created, creationId });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    received.importMutations(source.exportMutations());
    expect(received.getMutations()).toHaveLength(0);
    expect(received.getNewEntities()).toHaveLength(1);
  } finally {
    warn.mockRestore();
  }
});

it('retries an imported set deletion in place and keeps a distinct later delete (#15105)', () => {
  const source = new MutablePropertyView(null, 'source');
  source.setExpressIdWatermark(10);
  const earlier = source.deletePropertySet(10, 'P');
  const created = source.createEntity('IfcRelDefinesByProperties', ['1A00000000000000000011', null, null, null, ['#10'], '#31']);
  const firstJournal = source.exportMutations();

  const received = new MutablePropertyView(null, 'received');
  received.restoreNewEntity(created);
  received.importMutations(firstJournal);
  received.importMutations(firstJournal);
  expect(received.getMutations().map(row => row.id)).toEqual([earlier.id, created.creationId]);

  const later = source.deletePropertySet(10, 'P');
  received.importMutations(source.exportMutations());
  expect(received.getMutations().map(row => [row.type, row.id])).toEqual([
    ['DELETE_PROPERTY_SET', earlier.id],
    ['CREATE_ENTITY', created.creationId],
    ['DELETE_PROPERTY_SET', later.id],
  ]);
});

describe('replaying a property-set journal (#15105)', () => {
  const setName = 'Pset_WallCommon';
  const fireRating = (view: MutablePropertyView) => view.getPropertyValue(10, setName, 'FireRating');
  const edit = (view: MutablePropertyView) => view.setProperty(10, setName, 'FireRating', 'EI60');

  function imported() {
    const source = new MutablePropertyView(null, 'source');
    edit(source);
    source.deletePropertySet(10, setName);
    const journal = source.exportMutations();
    const received = new MutablePropertyView(null, 'received');
    received.importMutations(journal);
    expect(fireRating(received)).toBeNull();
    return { journal, received };
  }

  function expectStillDeleted(view: MutablePropertyView, journal: string): void {
    const count = view.getMutationCount();
    view.importMutations(journal);
    expect(fireRating(view)).toBeNull();
    expect(view.getMutationCount()).toBe(count);

    const reopened = new MutablePropertyView(null, 'reopened');
    reopened.importMutations(view.exportMutations());
    expect(fireRating(reopened)).toBeNull();
    const reopenedCount = reopened.getMutationCount();
    reopened.importMutations(journal);
    expect(fireRating(reopened)).toBeNull();
    expect(reopened.getMutationCount()).toBe(reopenedCount);
  }

  it('does not replay an earlier property write past its subsequent deletion', () => {
    const { journal, received } = imported();
    expectStillDeleted(received, journal);
  });

  it('can import the same deletion after it has been undone', () => {
    const { journal, received } = imported();
    const deletion = received.getMutations().find(row => row.type === 'DELETE_PROPERTY_SET')!;
    received.restoreSetOverlay(deletion.setOverlay!.before);
    expect(fireRating(received)).toBe('EI60');

    received.importMutations(journal);
    expect(fireRating(received)).toBeNull();
    expectStillDeleted(received, journal);
  });

  it('reapplies a deletion after a later local write to the same set', () => {
    const { journal, received } = imported();
    edit(received);
    expect(fireRating(received)).toBe('EI60');

    received.importMutations(journal);
    expect(fireRating(received)).toBeNull();
    expectStillDeleted(received, journal);
  });
});

describe('property edit journal ordering (#15105)', () => {
  const setName = 'Pset_WallCommon';
  const owner = 10;
  const withoutFireRating = (view: MutablePropertyView) => view.deleteProperty(owner, setName, 'FireRating');
  const deleteSet = (view: MutablePropertyView) => view.deletePropertySet(owner, setName);
  const makeView = () => {
    const view = new MutablePropertyView(null, 'model');
    view.setOnDemandExtractor(id => id === owner ? [{
      name: setName, properties: [
        { name: 'FireRating', type: 0, value: 'EI30' },
        { name: 'Reference', type: 0, value: 'A' },
      ],
    }] : []);
    return view;
  };
  const visible = (view: MutablePropertyView) => view.getForEntity(owner).map(set =>
    [set.name, set.properties.map(({ name, value }) => [name, value])]);
  const edits = [
    { type: 'CREATE_PROPERTY', apply: (view: MutablePropertyView) => view.setProperty(owner, setName, 'Finish', 'B') },
    { type: 'UPDATE_PROPERTY', apply: (view: MutablePropertyView) => view.setProperty(owner, setName, 'FireRating', 'EI60') },
    { type: 'DELETE_PROPERTY', apply: withoutFireRating },
    { type: 'CREATE_PROPERTY_SET', apply: (view: MutablePropertyView) => view.createPropertySet(owner, setName, [{ name: 'Finish', value: 'B' }]) },
  ];

  it.each(edits.flatMap(edit => [false, true].map(otherFirst => ({ ...edit, otherFirst }))))(
    'preserves $type with another property edit in a retry (other edit first: $otherFirst)',
    ({ type, apply, otherFirst }) => {
      const source = makeView();
      // A member delete on an already deleted set is a no-op. Pair it with
      // a member write so both orderings record two real edits.
      const other = type === 'DELETE_PROPERTY'
        ? (view: MutablePropertyView) => view.setProperty(owner, setName, 'FireRating', 'EI45')
        : deleteSet;
      if (otherFirst) other(source);
      apply(source);
      if (!otherFirst) other(source);
      const sourceRows = source.getMutations();
      expect(sourceRows).toHaveLength(2);
      // A member written after a set delete starts anew.
      const effectiveType = otherFirst && type === 'UPDATE_PROPERTY' ? ['UPDATE_PROPERTY', 'CREATE_PROPERTY'] : [type];
      expect(effectiveType).toContain(sourceRows[otherFirst ? 1 : 0].type);
      const original = source.exportMutations();
      const reverse = JSON.stringify({ modelId: 'model', mutations: [...sourceRows].reverse() });
      const expected = visible(source);

      const received = makeView();
      received.importMutations(original);
      const order = received.getMutations().map(row => row.id);
      for (const retry of [original, reverse]) {
        received.importMutations(retry);
        expect(visible(received)).toEqual(expected);
        expect(received.getMutations().map(row => row.id)).toEqual(order);
      }

      const reopened = makeView();
      reopened.importMutations(received.exportMutations());
      for (const retry of [original, reverse]) {
        reopened.importMutations(retry);
        expect(visible(reopened)).toEqual(expected);
        expect(reopened.getMutations().map(row => row.id)).toEqual(order);
      }
    },
  );

  it.each([false, true])('completes a journal whose second row arrived first (delete first: %s)', deleteFirst => {
    const source = makeView();
    if (deleteFirst) deleteSet(source);
    source.setProperty(owner, setName, 'FireRating', 'EI60');
    if (!deleteFirst) deleteSet(source);
    const received = makeView();
    received.applyMutations(source.getMutations().slice(1));
    const expected = visible(source);
    const original = source.exportMutations();

    received.importMutations(original);
    expect(visible(received)).toEqual(expected);
    received.importMutations(original);
    expect(visible(received)).toEqual(expected);

    const reopened = makeView();
    reopened.importMutations(received.exportMutations());
    expect(visible(reopened)).toEqual(expected);
  });

  it('applies equal edits from different journals independently', () => {
    const a = makeView();
    a.setProperty(owner, setName, 'FireRating', 'EI60');
    const b = makeView();
    b.setProperty(owner, setName, 'FireRating', 'EI60');
    const view = makeView();
    view.importMutations(a.exportMutations());
    deleteSet(view);
    view.importMutations(b.exportMutations());
    expect(view.getPropertyValue(owner, setName, 'FireRating')).toBe('EI60');
    expect(view.getMutations().map(row => row.id)).toContain(b.getMutations()[0].id);
  });

  it('replays a legacy journal without row IDs', () => {
    const source = makeView();
    source.setProperty(owner, setName, 'FireRating', 'EI60');
    deleteSet(source);
    const journal = JSON.stringify({ modelId: 'model', mutations: source.getMutations().map(row => ({ ...row, id: undefined })) });
    const received = makeView();
    received.importMutations(journal);
    received.importMutations(journal);
    expect(visible(received)).toEqual([]);
  });
});
