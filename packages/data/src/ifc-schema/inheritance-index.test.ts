/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { getEntities, getInheritanceChain, isEntitySubtypeOf } from './index.js';

describe('IFC inheritance lookup (#15259)', () => {
  it('scans the shared IFC4X3 table at most once across chain and subtype queries', async () => {
    const rows = await getEntities('IFC4X3');
    expect(await getEntities('IFC4X3_ADD2')).toBe(rows);

    // Observe a real row outside both chains. Each full table traversal
    // reads this slot once. Restore its original descriptor even on failure.
    const index = rows.findIndex((row) => row.name === 'IfcDoor');
    const slot = Object.getOwnPropertyDescriptor(rows, index);
    if (!slot) throw new Error('Missing IfcDoor in IFC4X3');
    const door = rows[index];
    let reads = 0;
    Object.defineProperty(rows, index, {
      configurable: true,
      get() {
        reads++;
        return door;
      },
    });
    try {
      expect(rows[index]).toBe(door);
      expect(reads).toBe(1);
      reads = 0;
      const ancestors = ['IfcBuiltElement', 'IfcElement', 'IfcProduct', 'IfcObject', 'IfcObjectDefinition', 'IfcRoot'];
      for (let i = 0; i < 64; i++) {
        const name = i % 2 === 0 ? 'IfcCourse' : 'IfcWall';
        const chain = await getInheritanceChain('IFC4X3', name.toLowerCase());
        expect(chain.map((row) => row.name)).toEqual([name, ...ancestors]);
        const target = i % 3 === 0 ? 'IFCDOOR' : 'IFCBUILTELEMENT';
        expect(await isEntitySubtypeOf('IFC4X3_ADD2', name, target)).toBe(i % 3 !== 0);
      }
      expect(reads).toBeLessThanOrEqual(1);
    } finally {
      Object.defineProperty(rows, index, slot);
    }
  });

  it('keeps version-specific parents and the corrected IFC4 hierarchy separate', async () => {
    for (const version of ['IFC4', 'IFC4X3', 'IFC2X3', 'IFC4X3_ADD2', 'IFC4'] as const) {
      const modern = version === 'IFC4X3' || version === 'IFC4X3_ADD2';
      const wall = await getInheritanceChain(version, 'IfcWall');
      expect(wall[1].name).toBe(modern ? 'IfcBuiltElement' : 'IfcBuildingElement');
      const curve = await getInheritanceChain(version, 'IfcOffsetCurve2D');
      expect(curve[1].name).toBe(modern ? 'IfcOffsetCurve' : 'IfcCurve');
      expect(await isEntitySubtypeOf(version, 'IfcCourse', 'IfcElement')).toBe(modern);
    }
  });

  it('returns fresh arrays with original rows and keeps misses out of later queries', async () => {
    const rows = await getEntities('IFC4');
    const root = rows.find((row) => row.name === 'IfcRoot');
    expect(root).toBeDefined();
    expect(await getInheritanceChain('IFC4', 'IfcMissingEntity')).toEqual([]);
    const [first, second] = await Promise.all([
      getInheritanceChain('IFC4', 'ifcroot'),
      getInheritanceChain('IFC4', 'IFCROOT'),
    ]);
    expect(first).toEqual([root]);
    expect(first).not.toBe(second);
    expect(first[0]).toBe(root);
    expect(second[0]).toBe(root);
    expect(await isEntitySubtypeOf('IFC4', 'IfcRoot', 'ifcroot')).toBe(true);
  });
});
