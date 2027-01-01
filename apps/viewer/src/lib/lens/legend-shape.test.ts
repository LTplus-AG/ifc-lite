/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitLegendByShape } from './legend-shape.js';

const entry = (name: string) => ({ id: name, name, color: '#123456', count: 1 });
const legend = ['IfcRelDefinesByProperties', 'IfcWall', 'IfcStair', 'IfcDoorType'].map(entry);
const ids = new Map([
  ['IfcRelDefinesByProperties', [4]], ['IfcWall', [1]], ['IfcStair', [2]], ['IfcDoorType', [5]],
]);
const names = (rows: { name: string }[]) => rows.map((row) => row.name);

describe('splitLegendByShape', () => {
  it('sets apart relations, assemblies drawn through their parts, and types the model view does not draw', () => {
    const meshes = [{ expressId: 1, geometryClass: 0 }, { expressId: 5, geometryClass: 2 }];
    const { shaped, shapeless } = splitLegendByShape(legend, ids, [{ meshes }]);
    assert.deepEqual(names(shaped), ['IfcWall']);
    assert.deepEqual(names(shapeless), ['IfcRelDefinesByProperties', 'IfcStair', 'IfcDoorType']);
  });

  it('reads the geometry of every loaded model', () => {
    const { shaped } = splitLegendByShape(legend, ids, [{ meshes: [{ expressId: 1 }] }, { meshes: [{ expressId: 2 }] }]);
    assert.deepEqual(names(shaped), ['IfcWall', 'IfcStair']);
  });

  it('hides nothing while no geometry has arrived', () => {
    const { shaped, shapeless } = splitLegendByShape(legend, ids, [undefined]);
    assert.deepEqual(names(shaped), names(legend));
    assert.deepEqual(shapeless, []);
  });
});
