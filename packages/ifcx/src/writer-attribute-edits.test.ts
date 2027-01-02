/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EntityTableBuilder, parseStepValue, schemaEntityAttributeNames, stepString, StringTable } from '@ifc-lite/data';
import { MutablePropertyView } from '../../mutations/dist/mutable-property-view.js';
import type { IfcxFile, IfcxNode } from './types.js';
import { IfcxWriter } from './writer.js';

function model(schemaVersion: 'IFC4' | 'IFC2X3' = 'IFC4') {
  const strings = new StringTable();
  const table = new EntityTableBuilder(1, strings);
  table.add(20, 'IFCWALL', 'file-id', 'Old', 'File description', '', false, false);
  const entities = table.build();
  const view = new MutablePropertyView(null, 'model');
  view.setAttributeSource({ schemaVersion, entities, entityIndex: { byId: new Map() } });
  view.setExpressIdWatermark(20);
  const writer = new IfcxWriter({ entities, strings, mutationView: view });
  const write = (applyMutations = true) => {
    const { content } = writer.export({ includeProperties: false, applyMutations });
    return (JSON.parse(content) as IfcxFile).data;
  };
  return { view, write };
}

function fields(node: IfcxNode) {
  return [node.path, node.attributes?.['bsi::ifc::prop::Name'], node.attributes?.['bsi::ifc::prop::Description']];
}

// The saved STEP tokens are the oracle. Only quoted tokens are strings, so
// e.g. a reference and the text of that reference must give different results.
function text(token: string) {
  return token.startsWith("'") ? parseStepValue(token) : undefined;
}

describe('IfcxWriter attribute edits (#14993)', () => {
  for (const origin of ['file', 'created']) {
    const setup = () => {
      const { view, write } = model();
      const id = origin === 'file' ? 20 : view.createEntity('IfcWall', ['new-id', null, 'Initial', 'Initial description']).expressId;
      return { view, id, read: () => fields(write()[origin === 'file' ? 0 : 1]) };
    };

    for (const [value, token] of [
      ['New', "'New'"], ["'A'", "'''A'''"], ['#12', "'#12'"], ['*', "'*'"], ['$', '$'],
    ] as const) {
      it(`${origin} wall by name matches saved STEP ${token}`, () => {
        const { view, id, read } = setup();
        for (const field of ['GlobalId', 'Name', 'Description']) view.setAttribute(id, field, value);
        assert.deepEqual(read(), [text(token) ?? `ifc:IfcWall.${id}`, text(token), text(token)]);
      });
    }

    for (const [value, token] of [
      ['New', "'New'"], ["'A'", "'''A'''"], [stepString('$'), "'$'"], [stepString('*'), "'*'"],
      [stepString('#12'), "'#12'"], [stepString("'A'"), "'''A'''"], [null, '$'], ['$', '$'], ['*', '*'], ['#12', '#12'],
    ] as const) {
      it(`${origin} wall by position matches saved STEP ${token} (${JSON.stringify(value)})`, () => {
        const { view, id, read } = setup();
        const names = schemaEntityAttributeNames('IFC4', 'IfcWall')!;
        for (const field of ['GlobalId', 'Name', 'Description']) view.setPositionalAttribute(id, names.indexOf(field), value);
        assert.deepEqual(read(), [text(token) ?? `ifc:IfcWall.${id}`, text(token), text(token)]);
      });
    }
  }

  it('reads IFC2X3 IfcApproval Description and Name, skipping ApprovalDateTime and ApprovalStatus', () => {
    const { view, write } = model('IFC2X3');
    const { expressId } = view.createEntity('IfcApproval', ['Initial desc', '#1', 'Approved', null, null, 'Initial name', 'APR-1']);
    const path = `ifc:IfcApproval.${expressId}`;
    assert.deepEqual(fields(write()[1]), [path, 'Initial name', 'Initial desc']);
    view.setAttribute(expressId, 'Name', "'A'");
    view.setAttribute(expressId, 'Description', '#12');
    assert.deepEqual(fields(write()[1]), [path, "'A'", '#12']);
    const slots = schemaEntityAttributeNames('IFC2X3', 'IfcApproval')!;
    view.setPositionalAttribute(expressId, slots.indexOf('Name'), stepString('$'));
    view.setPositionalAttribute(expressId, slots.indexOf('Description'), null);
    assert.deepEqual(fields(write()[1]), [path, '$', undefined]);
  });

  it('respects edit order, preserves unedited values and keeps the source-only export unchanged', () => {
    const { view, write } = model();
    const slot = schemaEntityAttributeNames('IFC4', 'IfcWall')!.indexOf('Name');
    view.setPositionalAttribute(20, slot, stepString('#12'));
    view.setAttribute(20, 'Name', 'Last');
    const created = view.createEntity('IfcWall', ['new-id', null, stepString('#12'), "'A'"]);
    view.setPositionalAttribute(created.expressId, slot, stepString('$'));
    assert.deepEqual(write().map(fields), [['file-id', 'Last', 'File description'], ['new-id', '$', "'A'"]]);
    assert.deepEqual(write(false).map(fields), [['file-id', 'Old', 'File description']]);
  });
});

describe('IfcxWriter schemas of root attributes the imports lack (#15380)', () => {
  it('declares PredefinedType and ObjectType only when it writes them', () => {
    const strings = new StringTable();
    const table = new EntityTableBuilder(1, strings);
    table.add(20, 'IFCSLAB', 'file-id', 'Slab', '', '', false, false);
    const entities = table.build(), view = new MutablePropertyView(null, 'model');
    const schemas = () => (JSON.parse(new IfcxWriter({ entities, strings, mutationView: view }).export().content) as IfcxFile).schemas;
    const text = { value: { dataType: 'String', optional: true } };
    assert.deepEqual(schemas(), {});
    view.setEntityType(20, 'IfcRoof', 'FLAT_ROOF', 'IfcSlab');
    assert.deepEqual(schemas(), { 'bsi::ifc::prop::PredefinedType': text });
    view.setEntityType(20, 'IfcRoof', 'Mansard', 'IfcSlab');
    assert.deepEqual(schemas(), { 'bsi::ifc::prop::PredefinedType': text, 'bsi::ifc::prop::ObjectType': text });
  });
});
