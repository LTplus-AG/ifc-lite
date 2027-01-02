/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { houseText, ID } from '../../contract/house.js';
import { choose } from '../core/choose.js';
import { treeOf } from '../core/tree.js';
import { IfcError, open } from '../index.js';
import { fileOf } from '../model.js';

const room = '000000000000000000Room';
const extra = `
#60=IFCSPACE('${room}',$,'Room',$,$,$,$,$,.ELEMENT.,$,$);
#61=IFCRELAGGREGATES('R61',$,$,$,#13,(#60));
#62=IFCRELCONTAINEDINSPATIALSTRUCTURE('R62',$,$,$,(#63),#60);
#63=IFCWALLSTANDARDCASE('W',$,'Fourth',$,$,$,$,$,$);
#64=IFCBUILDINGELEMENTPART('P',$,$,$,$,$,$,$,$);
#65=IFCRELNESTS('R65',$,$,$,#24,(#64));
#66=IFCOPENINGELEMENT('O',$,$,$,$,$,$,$,$);
#67=IFCRELVOIDSELEMENT('R67',$,$,$,#63,#66);
#68=IFCDOORSTANDARDCASE('D',$,$,$,$,$,$,$,$,$,$,$,$);
#69=IFCRELFILLSELEMENT('R69',$,$,$,#66,#68);`;
const load = async (records = extra) => fileOf(await open(
  new TextEncoder().encode(houseText().replace('ENDSEC;\nEND-ISO', records + '\nENDSEC;\nEND-ISO')),
  { shapes: 'none' },
));

// #16136. Use the real parser for both directions of the relationship graph.
it('keeps spatial parents out of physical wholes, including nested pieces and rooms', async () => {
  const state = await (await load()).now();
  const tree = await treeOf(state);
  expect(tree.problems).toEqual([]);
  expect(tree.wholes(64)).toEqual([24, 23]);
  expect(new Set(tree.pieces(23))).toEqual(new Set([24, 25, 64]));
  expect(tree.pieces(13)).toEqual([]);
  expect(tree.parent(63)).toBe(60);
  expect(tree.storey(63)).toBe(13);
  expect(tree.storey(64)).toBe(13);
  expect(tree.storey(68)).toBeNull();
  expect(new Set(tree.within(12))).toEqual(new Set([13, 14, 20, 21, 22, 23, 24, 25, 60, 63, 64]));
});

it('selects subclasses, whole stairs, types and empty sets without duplicate keys', async () => {
  const state = await (await load()).now();
  const keys = async (what: string | string[]) => (await choose(state, what)).keys;
  expect(await keys('IfcWall')).toEqual(new Set([20, 21, 22, 63]));
  expect(await keys('IfcDoorStandardCase')).toEqual(new Set([68]));
  expect(await keys(['IfcStair', ID.flightA, ID.stair])).toEqual(new Set([23, 24, 25, 64]));
  expect(await keys(ID.flightB)).toEqual(new Set([25]));
  expect(await keys(ID.wallType)).toEqual(new Set([30]));
  expect(await keys('IfcSpace')).toEqual(new Set([60]));
  expect(await keys(room)).toEqual(new Set([60, 63]));
  expect(await keys(ID.ground)).toEqual(new Set([13, 20, 21, 23, 24, 25, 60, 63, 64]));
  expect(await choose(state, [])).toEqual({ keys: new Set(), problems: [] });
  expect(await choose(state, 'IfcBuildingStorey')).toMatchObject({
    keys: new Set([13, 14]), problems: [{ code: 'unclear', ids: [ID.ground, ID.upper] }],
  });
});

it('distinguishes typos from a class renamed in a later schema', async () => {
  const state = await (await load()).now();
  await expect(choose(state, 'IfcWal')).rejects.toBeInstanceOf(IfcError);
  await expect(choose(state, 'missing-id')).rejects.toMatchObject({ code: 'not-found' });
  expect((await choose(state, 'IfcBuiltElement')).problems).toMatchObject([
    { code: 'unknown-name', message: expect.stringContaining('IfcBuildingElement') },
  ]);
});

it('names a cycle once, keeps unrelated choices clean and never goes round twice', async () => {
  const state = await (await load("#70=IFCRELAGGREGATES('R70',$,$,$,#24,(#23));")).now();
  const tree = await treeOf(state);
  expect(tree.problems).toHaveLength(1);
  expect(new Set(tree.problems[0].ids)).toEqual(new Set([ID.stair, ID.flightA]));
  expect(tree.pieces(23)).toEqual([24, 25]);
  expect(tree.wholes(23)).toEqual([24]);
  expect((await choose(state, ID.stair)).problems).toEqual(tree.problems);
  expect((await choose(state, 'IfcWall')).problems).toEqual([]);
});

it('keeps both states usable after a change', async () => {
  const file = await load('');
  const first = await file.now();
  const before = await treeOf(first);
  const next = await file.change(async () => ({ ...await (await load()).now(), touched: null }));
  expect(await treeOf(first)).toBe(before);
  expect(before.wholes(64)).toEqual([]);
  expect((await treeOf(next)).wholes(64)).toEqual([24, 23]);
  expect((await choose(first, 'IfcWall')).keys.size).toBe(3);
  expect((await choose(next, 'IfcWall')).keys.size).toBe(4);
});

it('warns only for shapeless spatial rows with omitted contents, including inherited classes', async () => {
  const terrain = houseText().replace("'Site',$,$,$,$,", "'Site',$,$,$,#72,")
    .replace('ENDSEC;\nEND-ISO', "#72=IFCPRODUCTDEFINITIONSHAPE($,$,(#73));\n#73=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#74));\nENDSEC;\nEND-ISO");
  const state = await fileOf(await open(new TextEncoder().encode(terrain), { shapes: 'none' })).now();
  expect((await choose(state, 'IfcSite')).problems).toEqual([]);
  expect((await choose(state, 'IfcProduct')).problems).toEqual([]);
  expect((await choose(state, ['IfcBuildingStorey', 'IfcWall', 'IfcStair'])).problems).toEqual([]);
  const { problems } = await choose(state, 'IfcSpatialStructureElement');
  expect(problems).toHaveLength(1);
  expect(new Set(problems[0].ids)).toEqual(new Set(['00000000000000Building', ID.ground, ID.upper]));
});
