/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { addHostedElementInStore, IfcCreator } from '@ifc-lite/create';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { joinProjects, LATER } from '../../../../../packages/parser/test/support/joined-projects.js';
import { readExpectedHostedEdit } from './model-authoring-hosted-edit';
import { nativePlacementFromTarget } from './model-authoring-placement';

const targetOf = async (text: string) => {
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  return { modelId: 'm', dataStore, view, editor: new StoreEditor(dataStore, view) };
};
const idOf = (store: IfcDataStore, type: string, from: number) =>
  store.entityIndex.byType.get(type)!.find(id => Math.floor(id / LATER) * LATER === from)!;

/** What the assistant is told of a later project is in metres, or the units it asks for, as when that project is alone. */
it('states where elements of a later project are in its own length unit (#14634)', async () => {
  const creator = new IfcCreator({ Name: 'Building', Schema: 'IFC4', Timestamp: 0 });
  const storey = creator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
  creator.addIfcWall(storey, { Start: [2, 3, 0], End: [7, 3, 0], Thickness: 0.2, Height: 3 });
  const plain = await targetOf(creator.toIfc().content as string);
  addHostedElementInStore(plain.dataStore, plain.editor, idOf(plain.dataStore, 'IFCWALL', 0), { kind: 'window', params: { Offset: 2, Sill: 1, Width: 1, Height: 1 } });
  const saved = new StepExporter(plain.dataStore, plain.view).export({ schema: 'IFC4' }).content;
  const metres = typeof saved === 'string' ? saved : new TextDecoder().decode(saved);
  const millimetres = metres.replace(/(\.LENGTHUNIT\.,)\s*\$/, '$1.MILLI.');
  assert.notEqual(millimetres, metres);
  for (const [first, later, perMetre] of [[metres, millimetres, 1000], [millimetres, metres, 1]] as const) {
    const both = await targetOf(joinProjects(first, later)), alone = await targetOf(later);
    const wall = idOf(both.dataStore, 'IFCWALL', LATER);
    const placedAt = (when: string) => {
      const placed = nativePlacementFromTarget(both, wall);
      assert.ok(placed && 'origin' in placed, `${when}, ${perMetre} per metre`);
      assert.deepEqual(placed.origin, [2 / perMetre, 3 / perMetre], when);
    };
    placedAt('a loaded model knows the storeys of every project');
    both.view.setAttribute(wall, 'Name', 'Edited');
    placedAt('an edited one too');
    // A partly loaded one has a stand-in root.
    both.dataStore.spatialHierarchy!.project.expressId = 0;
    both.view.setAttribute(wall, 'Name', 'Edited again');
    placedAt('and a partly loaded one');
    const hosted = ({ dataStore, editor }: typeof both, from: number) => readExpectedHostedEdit(dataStore, editor, idOf(dataStore, 'IFCWINDOW', from), 'mm');
    const expected = hosted(alone, 0), actual = hosted(both, LATER);
    assert.deepEqual([actual.offset, actual.sill, actual.location], [expected.offset, expected.sill, expected.location]);
  }
});
