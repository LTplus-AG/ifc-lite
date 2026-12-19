/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which IFCX nodes are IFC types (LTplus-AG/ifcx-param#34): for every class the
 * IFC schema gives a type class, MEP included, not only the architectural ones.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { EntityFlags, RelationshipType } from '@ifc-lite/data';
import { parseFederatedIfcx, parseIfcx } from './index.js';
import type { IfcxNode } from './types.js';

const CLASS = 'bsi::ifc::class';
const cls = (code: string) => ({ code, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${code}` });
const buffer = (data: IfcxNode[]): ArrayBuffer => new TextEncoder().encode(JSON.stringify({
  header: { id: 't', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-12-19T00:00:00Z' },
  imports: [], schemas: {}, data,
})).buffer as ArrayBuffer;

/** A storey holding one occurrence, with the type also listed as a child of the project. */
const model = (occurrence: string, edge: string, typeClass = occurrence): IfcxNode[] => [
  { path: 'project', attributes: { [CLASS]: cls('IfcProject') }, children: { Level: 'storey', Type: 'type' } },
  { path: 'storey', attributes: { [CLASS]: cls('IfcBuildingStorey') }, children: { Item: 'item' } },
  { path: 'type', attributes: { [CLASS]: cls(typeClass), 'bsi::ifc::prop::TypeName': 'T1' } },
  { path: 'item', attributes: { [CLASS]: cls(occurrence) }, inherits: { [edge]: 'type' } },
];

type Result = Awaited<ReturnType<typeof parseIfcx>>;
const flags = (r: Result, path: string) => r.entities.flags[r.entities.expressId.indexOf(r.pathToId.get(path)!)];

function assertTyped(r: Result, occurrence: string, typeClass: string) {
  const type = r.pathToId.get('type')!, item = r.pathToId.get('item')!, project = r.pathToId.get('project')!;
  assert.equal(r.entities.getTypeName(type), typeClass);
  assert.equal(r.entities.getTypeName(item), occurrence);
  assert.equal(flags(r, 'type') & EntityFlags.IS_TYPE, EntityFlags.IS_TYPE);
  assert.equal(flags(r, 'item') & EntityFlags.IS_TYPE, 0);
  assert.deepEqual(r.relationships.getRelated(type, RelationshipType.DefinesByType, 'forward'), [item]);
  // A type sits in no spatial container, wherever the file lists its node.
  assert.equal(r.spatialHierarchy.project.elements.includes(type), false);
  assert.equal(r.relationships.getRelated(project, RelationshipType.ContainsElements, 'forward').includes(type), false);
  assert.deepEqual(r.spatialHierarchy.getStoreyElements(r.pathToId.get('storey')!), [item]);
}

describe('MEP type nodes are types (ifcx-param#34)', () => {
  for (const [occurrence, edge] of [
    ['IfcValve', 'valveType'], ['IfcDuctFitting', 'ductFittingType'], ['IfcSanitaryTerminal', 'sanitaryTerminalType'],
    ['IfcPipeFitting', 'pipeFittingType'], ['IfcDiscreteAccessory', 'discreteAccessoryType'], ['IfcWindow', 'windowType'],
  ]) {
    it(`reads the ${occurrence} node a ${edge} edge names as ${occurrence}Type`, async () => {
      assertTyped(await parseIfcx(buffer(model(occurrence, edge))), occurrence, `${occurrence}Type`);
    });
  }

  it('reads a node the file itself calls IfcValveType the same way', async () => {
    assertTyped(await parseIfcx(buffer(model('IfcValve', 'valveType', 'IfcValveType'))), 'IfcValve', 'IfcValveType');
  });

  it('reads a type stated in one layer and its occurrence in another', async () => {
    const [project, storey, type, item] = model('IfcValve', 'valveType');
    const r = await parseFederatedIfcx([
      { name: 'library', buffer: buffer([project, type]) }, { name: 'model', buffer: buffer([storey, item]) },
    ]);
    assertTyped(r, 'IfcValve', 'IfcValveType');
  });

  it('reads a catalog type no occurrence uses yet as a type', async () => {
    for (const key of ['ifcxparam::row', 'ifcxparam::catalog']) {
      const r = await parseIfcx(buffer([{ path: 'type', attributes: { [CLASS]: cls('IfcValve'), [key]: 'V25' } }]));
      assert.equal(r.entities.getTypeName(r.pathToId.get('type')!), 'IfcValveType', key);
    }
  });

  it('keeps an occurrence that only inherits the catalog keys an occurrence', async () => {
    const r = await parseIfcx(buffer([
      { path: 'type', attributes: { [CLASS]: cls('IfcValve'), 'ifcxparam::row': 'V25' } },
      { path: 'item', attributes: { [CLASS]: cls('IfcValve') }, inherits: { valveType: 'type' } },
      { path: 'other', attributes: { [CLASS]: cls('IfcValve') }, inherits: { template: 'type' } },
    ]));
    for (const path of ['item', 'other']) assert.equal(r.entities.getTypeName(r.pathToId.get(path)!), 'IfcValve', path);
  });

  it('keeps an occurrence that states a row of its own beside its type edge an occurrence', async () => {
    const r = await parseIfcx(buffer([
      { path: 'type', attributes: { [CLASS]: cls('IfcValve') } },
      { path: 'item', attributes: { [CLASS]: cls('IfcValve'), 'ifcxparam::row': 'V25' }, inherits: { valveType: 'type' } },
    ]));
    assert.equal(r.entities.getTypeName(r.pathToId.get('item')!), 'IfcValve');
  });

  it('flags every type class as a type, those whose name does not end in Type too', async () => {
    for (const code of ['IfcDoorStyle', 'IfcWindowStyle', 'IfcTypeProduct', 'IfcTypeObject', 'IfcValveType']) {
      const r = await parseIfcx(buffer([{ path: 'type', attributes: { [CLASS]: cls(code) } }]));
      assert.equal(flags(r, 'type') & EntityFlags.IS_TYPE, EntityFlags.IS_TYPE, code);
    }
  });

  it('leaves a type listed under an element out of the storey', async () => {
    const r = await parseIfcx(buffer([
      { path: 'project', attributes: { [CLASS]: cls('IfcProject') }, children: { Level: 'storey' } },
      { path: 'storey', attributes: { [CLASS]: cls('IfcBuildingStorey') }, children: { Host: 'host' } },
      { path: 'host', attributes: { [CLASS]: cls('IfcElementAssembly') }, children: { Type: 'type', Item: 'item' } },
      { path: 'type', attributes: { [CLASS]: cls('IfcValve') } },
      { path: 'item', attributes: { [CLASS]: cls('IfcValve') }, inherits: { valveType: 'type' } },
    ]));
    const ids = ['host', 'item'].map((path) => r.pathToId.get(path)!).sort();
    assert.deepEqual([...r.spatialHierarchy.getStoreyElements(r.pathToId.get('storey')!)].sort(), ids);
  });

  it('does not invent a type class the schema lacks', async () => {
    const r = await parseIfcx(buffer(model('IfcProject', 'projectType')));
    assert.equal(r.entities.getTypeName(r.pathToId.get('type')!), 'IfcProject');
  });
});
