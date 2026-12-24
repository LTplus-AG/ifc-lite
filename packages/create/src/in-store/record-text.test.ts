/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14669: text that looks like a STEP token stays text in every new record: groups, costs, loads, grids, and copies. */

import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { addClassificationInStore } from './classification.js';
import { copyProductInStore, createCopyContext } from './copy-product.js';
import { addCostScheduleToStore } from './cost.js';
import { addGridToStore, rectangularGridAxes } from './grid.js';
import { addGroupToStore } from './group.js';
import { reassignElementsToStoreyInStore } from './storey-reassignment.js';
import { addStoreyInStore } from './storey/storey-add.js';
import { addStructuralAnalysisModelToStore } from './structural-analysis-model.js';
import { addStructuralLoadGroupToStore } from './structural-load-group.js';
import { exportText, newStorey, parse } from './wall-join-mesh.oracle.js';

type Session = Awaited<ReturnType<typeof newStorey>>;
const SPECIAL = ['#12', '.A.', '*', '$'];
const ORDINARY: [string, string][] = [['101', `'101'`], ['Süd', String.raw`'S\X2\00FC\X0\d'`], [`Louis' axis`, `'Louis'' axis'`]];
const line = (text: string, id: number) => text.split('\n').find(row => row.startsWith(`#${id}=`)) ?? '';

const builders: [string, (s: Session, text: string) => number][] = [
  ['storey', (s, Name) => addStoreyInStore(s.store, s.editor, { Name, Description: Name, Elevation: 3 }).storeyId],
  ['cost schedule', (s, Name) => addCostScheduleToStore(s.editor, { ownerHistoryId: null, schema: 'IFC4' }, { Name, Description: Name })],
  ['analysis model', (s, Name) => addStructuralAnalysisModelToStore(s.editor, s.anchor, { Name, Description: Name }).analysisModelId],
  ['load group', (s, Name) => addStructuralLoadGroupToStore(s.editor, s.anchor, {
    Name, Description: Name, ActionType: 'NOTDEFINED', ActionSource: 'NOTDEFINED' }).loadGroupId],
  ['group', (s, Name) => {
    const { GlobalId } = addGroupToStore({ store: s.store, mutationView: s.view, ownerHistoryId: null }, { Name, Description: Name, RelatedObjects: [] });
    return s.view.getNewEntities().find(entity => entity.attributes[0] === GlobalId)!.expressId;
  }],
];

describe.each(builders)('a new %s', (_kind, add) => {
  it.each([...SPECIAL.map(text => [text, `'${text}'`]), ...ORDINARY])('named %s is saved as text', async (text, token) => {
    const s = await newStorey();
    const id = add(s, text);
    expect(line(exportText(s), id)).toMatch(/^#\d+=IFC\w+\('/);
    expect(line(exportText(s), id).split(`,${token},${token},`)).toHaveLength(2);
  });
});

it.each(SPECIAL)('a grid axis tagged %s and a classification with that code are saved as text', async text => {
  const s = await newStorey();
  const grid = addGridToStore(s.editor, s.anchor, {
    UAxes: [{ Tag: text, Start: [0, 0], End: [0, 5] }], VAxes: [{ Tag: 'A', Start: [0, 0], End: [5, 0] }],
  });
  const code = addClassificationInStore(s.store, s.editor, { System: 'Own', Identification: text });
  const file = exportText(s);
  expect(line(file, grid.uAxisIds[0])).toContain(`=IFCGRIDAXIS('${text}',#`);
  expect(line(file, code)).toContain(`=IFCCLASSIFICATIONREFERENCE($,'${text}',`);
});

it('a rectangular grid keeps its ordinary tags as plain values', async () => {
  const s = await newStorey();
  const grid = addGridToStore(s.editor, s.anchor, rectangularGridAxes({ UOffsets: [2, 5], VOffsets: [0, 4] }));
  expect(typeof s.editor.getNewEntity(grid.uAxisIds[0])?.attributes[0]).toBe('string');
});

describe('copies', () => {
  const WALL = 1222, SHAPE = 1230;
  let hello: string;
  beforeAll(async () => { hello = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'utf8'); });
  const session = async (change: (text: string) => string = text => text) => {
    const source = change(hello);
    const store = await parse(source), view = new MutablePropertyView(null, 'm');
    return { source, store, view, editor: new StoreEditor(store, view), schema: 'IFC4' as const };
  };
  // A function as replacement: in a string, `$'` stands for the rest of the file.
  const named = (text: string) => (source: string) =>
    source.replace(`,$,'Wall',$,$,#1235,#1230,$,$);`, () => `,$,'${text}','${text}',$,#1235,#1230,'${text}',.NOTDEFINED.);`);

  it.each(SPECIAL)('a copy of a saved wall named %s keeps the text, and its enumeration stays one', async text => {
    const s = await session(named(text));
    expect(s.source).not.toBe(hello);
    const { copyId } = copyProductInStore(createCopyContext(s.store, s.editor), WALL, { offset: [0, 3, 0] }, { Name: text });
    expect(line(exportText(s), copyId)).toMatch(/^#\d+=IFCWALL\('[^']{22}',\$,/);
    expect(line(exportText(s), copyId).split(`'${text}'`)).toHaveLength(4);
    expect(line(exportText(s), copyId)).toContain(',.NOTDEFINED.)');
  });

  it('a copy of a copy keeps the text', async () => {
    const s = await session(named('#12'));
    const first = copyProductInStore(createCopyContext(s.store, s.editor), WALL, { offset: [0, 3, 0] }, { Name: '#12' }).copyId;
    const second = copyProductInStore(createCopyContext(s.store, s.editor), first, { offset: [0, 3, 0] }, { Name: '#12' }).copyId;
    expect(line(exportText(s), second).split(`'#12'`)).toHaveLength(4);
  });

  it('a slot emptied with a bare $ stays empty in the copy', async () => {
    const s = await session(named('#12'));
    s.editor.setPositionalAttribute(WALL, 3, '$');
    const { copyId } = copyProductInStore(createCopyContext(s.store, s.editor), WALL, { offset: [0, 3, 0] }, { Name: '#12' });
    expect(line(exportText(s), copyId)).toMatch(/^#\d+=IFCWALL\('[^']{22}',\$,'#12',\$,/);
  });

  it('an own shape keeps text that names one of the copied records', async () => {
    const s = await session(source => source.replace('IFCPRODUCTDEFINITIONSHAPE($,$,(#1251,#1261))', () => `IFCPRODUCTDEFINITIONSHAPE('$','#1251',(#1251,#1261))`));
    expect(s.source).not.toBe(hello);
    const { copyId } = copyProductInStore(createCopyContext(s.store, s.editor), WALL, { offset: [0, 3, 0] }, { shape: 'own' });
    const file = exportText(s);
    const shape = Number(/,#(\d+),[^,]*,[^,]*\);$/.exec(line(file, copyId).trim())![1]);
    expect(shape).not.toBe(SHAPE);
    expect(line(file, shape)).toMatch(/=IFCPRODUCTDEFINITIONSHAPE\('\$','#1251',\(#\d+,#\d+\)\);/);
  });

  it('a containment split by a storey move keeps its name', async () => {
    const s = await session(source => source.replace(
      "#1223=IFCRELCONTAINEDINSPATIALSTRUCTURE('1wCUCVqEn6F9NR5qKQOzAp',$,$,$,", "#1223=IFCRELCONTAINEDINSPATIALSTRUCTURE('1wCUCVqEn6F9NR5qKQOzAp',$,'#12','*',")
      .replace(/ENDSEC;\r?\nEND-ISO/, "#9100=IFCWALL('2JUHrTM_j3UxZiBnyBfByy',$,'Second',$,$,#9101,$,$,$);\n#9101=IFCLOCALPLACEMENT(#65,#9102);\n#9102=IFCAXIS2PLACEMENT3D(#9103,$,$);\n#9103=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\nEND-ISO")
      .replace('(#1262,#1222,#1407),#42)', '(#1262,#1222,#1407,#9100),#42)'));
    expect(s.source).toContain(`'#12','*',(#1262,#1222,#1407,#9100),#42)`);
    const add = (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => s.editor.addEntity(type, attributes).expressId;
    const point = add('IfcCartesianPoint', [[0, 0, 3]]);
    const placement = add('IfcLocalPlacement', [null, `#${add('IfcAxis2Placement3D', [`#${point}`, null, null])}`]);
    const upper = add('IfcBuildingStorey', [generateIfcGuid(), null, 'Upper', null, null, `#${placement}`, null, null, '.ELEMENT.', 3]);
    add('IfcRelAggregates', [generateIfcGuid(), null, null, null, '#36', [`#${upper}`]]);
    reassignElementsToStoreyInStore(s.store, s.editor, [9100], 42, upper);
    const split = exportText(s).split('\n').find(row => row.includes('=IFCRELCONTAINEDINSPATIALSTRUCTURE(') && row.includes(`#${upper});`));
    expect(split).toMatch(/\('[^']{22}',\$,'#12','\*',\(#9100\),/);
  });
});
