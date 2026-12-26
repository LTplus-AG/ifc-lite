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

it('keeps one matching creation row for a tokenless property relationship (#15365)', () => {
  const source = new MutablePropertyView(null, 'source');
  source.deletePropertySet(1, 'P');
  const { expressId, type, attributes } = source.createEntity('IfcRelDefinesByProperties',
    ['1A00000000000000000002', null, null, null, ['#1'], '#3']);
  const received = new MutablePropertyView(null, 'received');
  received.restoreNewEntity({ expressId, type, attributes });

  const journal = source.exportMutations();
  received.importMutations(journal);
  expect(received.getMutations().map(row => row.type)).toEqual(['DELETE_PROPERTY_SET', 'CREATE_ENTITY']);
  expect(received.getNewEntity(expressId)?.creationId).toBeUndefined();
  received.importMutations(journal);
  expect(received.getMutations().filter(row => row.type === 'CREATE_ENTITY')).toHaveLength(1);
});

it.each(['duplicate', 'wrong class', 'different token'] as const)(
  'leaves an ambiguous property relationship creation unrecorded (%s) (#15365)', scenario => {
    const source = new MutablePropertyView(null, 'source');
    const { expressId, type, attributes } = source.createEntity('IfcRelDefinesByProperties',
      ['1A00000000000000000002', null, null, null, ['#1'], '#3']);
    const [creation] = source.getMutations();
    const received = new MutablePropertyView(null, 'received');
    received.restoreNewEntity({ expressId, type, attributes, creationId: scenario === 'different token' ? 'other' : undefined });
    const rows = scenario === 'duplicate' ? [creation, { ...creation, id: 'another' }]
      : scenario === 'wrong class' ? [{ ...creation, attributeName: 'IfcRelDefinesByType' }]
      : [creation];

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      received.applyMutations(rows);
      expect(received.getMutations()).toHaveLength(0);
      expect(received.getNewEntities()).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  },
);
