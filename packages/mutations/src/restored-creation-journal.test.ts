// SPDX-License-Identifier: MPL-2.0
import { expect, it, vi } from 'vitest';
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
