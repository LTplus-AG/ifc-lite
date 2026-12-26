/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeElementFieldValue, type ElementFieldBinding } from '@ifc-lite/charts';
import { MutablePropertyView } from '@ifc-lite/mutations';
import {
  buildTabularDataStore, getAttributeNamesForSchema, getRawNamedAttributes, IfcParser,
  normalizeIfcTypeName, resolveEffectiveEntityRecord, type IfcDataStore,
} from '@ifc-lite/parser';
import { createElementFieldReader } from './element-field-reader';
import { createElementAttributeSchema } from './element-field-schema';

const tableFields = {
  GlobalId: 'getGlobalId', Name: 'getName', Description: 'getDescription',
  ObjectType: 'getObjectType', Tag: 'getTag', PredefinedType: 'getPredefinedType',
} as const;
const record = "'0Wal100000000000000001',#3,'Part 42','Description','Type',#4,$,'Tag',.STANDARD.";

async function parseWalls() {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL(${record});
#2=IFCWALL(${record.replace('0Wal1', '0Wal2')});
#3=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);
#4=IFCLOCALPLACEMENT($,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  // Populate the descriptive columns a server table can provide. Different
  // text from the underlying STEP record makes the table's precedence visible.
  store.entities.getDescription = (id) => id === 1 || id === 2 ? 'Table description' : '';
  store.entities.getObjectType = (id) => id === 1 || id === 2 ? 'Table type' : '';
  store.entities.getTag = (id) => id === 1 || id === 2 ? 'Tag' : '';
  store.entities.getPredefinedType = (id) => id === 1 || id === 2 ? 'STANDARD' : '';
  return store;
}

type AttributeBinding = Extract<ElementFieldBinding, { kind: 'attribute' }>;
const field = (attributeName: string): AttributeBinding => ({ kind: 'attribute', attributeName, valueKind: 'category' });

/** Resolve the requested slot from the full record, then apply the existing precedence. */
function readFromRecord(store: IfcDataStore, schema: ReturnType<typeof createElementAttributeSchema>, id: number,
  binding: AttributeBinding, view?: MutablePropertyView) {
  const { attributeName, valueKind } = binding;
  const created = view?.getNewEntity(id);
  const retype = view?.getEntityTypeMutation(id)?.newType;
  const changedType = retype ?? created?.type;
  const typeName = changedType ? normalizeIfcTypeName(changedType) : store.entities.getTypeName(id);
  const named = view?.getAttributeMutationsForEntity(id) ?? [];
  const positional = view?.getPositionalMutationsForEntity(id);
  let raw: unknown;
  if (created) {
    const effective = resolveEffectiveEntityRecord(created, {
      retype, named: named.map(({ name, value }) => [name, value] as const), positional: positional ?? [],
    }, store.schemaVersion);
    raw = effective.attributes[effective.names.indexOf(attributeName)];
  } else {
    const source = store.getEntity(id);
    if (source) {
      const version = store.schemaVersion === 'IFC5' ? undefined : store.schemaVersion;
      raw = getRawNamedAttributes(source, version).find(({ name }) => name === attributeName)?.raw;
    }
    const getter = tableFields[attributeName as keyof typeof tableFields];
    const column = getter ? store.entities[getter]?.(id) : undefined;
    if (column !== undefined && column !== '') raw = column;
    const edit = named.find(({ name }) => name === attributeName);
    if (edit) raw = edit.value;
    const index = getAttributeNamesForSchema(typeName, store.schemaVersion).indexOf(attributeName);
    if (positional?.has(index)) raw = positional.get(index);
  }
  if (raw !== undefined && !Object.hasOwn(tableFields, attributeName) && !schema.isScalarAttribute(typeName, attributeName)) {
    return { value: null, status: 'unsupported' };
  }
  const dataType = binding.dataType ?? schema.attributeType(typeName, attributeName);
  return { ...normalizeElementFieldValue(raw, valueKind), ...(dataType ? { dataType } : {}) };
}

test('#15259 populated table attributes skip record decoding even when another entity has edits', async (t) => {
  const store = await parseWalls();
  const view = new MutablePropertyView(store.properties, 'fixture');
  view.setAttribute(2, 'Name', 'Edited');
  const schema = createElementAttributeSchema(store);
  const bindings = Object.keys(tableFields).map(field);
  const expected = bindings.map((binding) => readFromRecord(store, schema, 1, binding, view));
  assert.ok(expected.every(({ status }) => status === 'value'), 'the fixture populates all six table attributes');
  const read = t.mock.method(store, 'getEntity');
  const reader = createElementFieldReader(store, view);
  assert.equal(reader.read(2, field('Name')), 'Edited');
  assert.deepEqual(read.mock.calls.map(({ arguments: args }) => args[0]), [2]);
  assert.deepEqual(bindings.map((binding) => reader.readResolved(1, binding)), expected);
  assert.deepEqual(read.mock.calls.map(({ arguments: args }) => args[0]), [2]);
});

test('#15259 table reads match full-record reads across table, schema and overlay cases', async () => {
  const store = await parseWalls();
  const view = new MutablePropertyView(store.properties, 'fixture');
  view.setExpressIdWatermark(20);
  const tabular = buildTabularDataStore(store, {
    schemaVersion: 'IFC5', source: new ArrayBuffer(0), fileSize: 0, parseTime: 0,
    lengthUnitScale: 1, lengthUnitSource: 'default',
  });
  assert.deepEqual(tabular.getEntity(1)?.attributes, []);
  // Keep #2's original STEP attributes while simulating absent values in all six columns.
  for (const getter of Object.values(tableFields)) {
    const base = store.entities[getter];
    assert.ok(base, getter);
    store.entities[getter] = (id) => id === 2 ? '' : base(id);
  }

  const cases = [
    { label: 'plain', id: 1 },
    { label: 'blank table, populated STEP', id: 2 },
    { label: 'missing entity', id: 999 },
    { label: 'named edit', id: 1, edit: () => view.setAttribute(1, 'Name', 'Edited') },
    { label: 'named edit to empty', id: 1, edit: () => view.setAttribute(1, 'Name', '') },
    { label: 'named plus positional', id: 1, edit: () => view.setPositionalAttribute(1, 2, 'Position wins') },
    { label: 'retyped with named plus positional', id: 1, edit: () => view.setEntityType(1, 'IfcDoor') },
    { label: 'retype only', id: 2, edit: () => view.setEntityType(2, 'IfcDoor') },
    { label: 'deleted attribute value', id: 1, edit: () => view.setPositionalAttribute(1, 2, null) },
    { label: 'cleared edits', id: 1, edit: () => view.clear() },
    { label: 'created with named plus positional', id: 21, edit: () => {
      const created = view.createEntity('IfcWall', ['created', '$', 'New', 'Desc', 'Type', '$', '$', 'Tag', 'STANDARD']);
      assert.equal(created.expressId, 21);
      view.setAttribute(created.expressId, 'Name', 'Named');
      view.setPositionalAttribute(created.expressId, 2, 'Position');
    } },
    { label: 'IFC5 with table and no STEP attributes', id: 1, store: tabular },
    { label: 'IFC5 with no raw entity', id: 1, store: { ...tabular, getEntity: () => null } },
  ];
  const bindings = Object.keys(tableFields).flatMap((name): AttributeBinding[] => [
    field(name), { ...field(name), valueKind: 'number' }, { ...field(name), valueKind: 'boolean', dataType: 'IFCBOOLEAN' },
  ]);
  bindings.push(field('ObjectPlacement'));
  for (const { label, id, store: source = store, edit } of cases) {
    edit?.();
    const reader = createElementFieldReader(source, view);
    const schema = createElementAttributeSchema(source);
    for (const binding of bindings) {
      assert.deepEqual(reader.readResolved(id, binding), readFromRecord(source, schema, id, binding, view),
        `${label}, ${binding.attributeName} as ${binding.valueKind}`);
    }
  }
});
