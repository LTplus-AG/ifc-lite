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

it('gives a restored creation without a token its only creation row (#15365)', () => {
  const source = new MutablePropertyView(null, 'source');
  source.setExpressIdWatermark(10);
  source.setAttribute(10, 'Name', 'Before');
  const { expressId, type, attributes } = source.createEntity('IfcWall', ['1A00000000000000000011']);
  source.setAttribute(11, 'Name', 'After');

  const received = new MutablePropertyView(null, 'received');
  received.restoreNewEntity({ expressId, type, attributes });
  received.importMutations(source.exportMutations());
  received.importMutations(source.exportMutations());
  const rows = received.getMutations();
  expect(rows.slice(0, 3).map(row => [row.type, row.entityId])).toEqual([
    ['UPDATE_ATTRIBUTE', 10], ['CREATE_ENTITY', 11], ['UPDATE_ATTRIBUTE', 11],
  ]);
  expect(rows.filter(row => row.type === 'CREATE_ENTITY')).toHaveLength(1);
  expect(received.getNewEntities()).toHaveLength(1);
});

it.each([
  ['a different token', { creationId: 'different-creation' }, {}],
  ['a row of another class', { creationId: undefined }, { attributeName: 'IfcSlab' }],
  ['two creation rows', { creationId: undefined }, { again: true }],
] as const)('does not take chronology from %s (#15105, #15365)', (_, body, change) => {
  const source = new MutablePropertyView(null, 'source');
  const created = source.createEntity('IfcWall', ['1A00000000000000000001']);
  const [row] = source.getMutations();
  const mutations = 'again' in change ? [row, { ...row, id: 'second-creation' }] : [{ ...row, ...change }];
  const received = new MutablePropertyView(null, 'received');
  received.restoreNewEntity({ ...created, ...body });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    received.importMutations(JSON.stringify({ modelId: 'source', mutations }));
    expect(received.getMutations()).toHaveLength(0);
    expect(received.getNewEntities()).toHaveLength(1);
  } finally {
    warn.mockRestore();
  }
});
