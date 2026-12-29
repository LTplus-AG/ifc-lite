/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { IfcTypeEnum, type SpatialHierarchy } from '@ifc-lite/data';
import { spatialHierarchyFromColumns, type SpatialHierarchyColumns } from '../src/spatial-hierarchy-transport.js';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

/** Whether `ref` is collected; a WeakRef keeps its target until the job that made or read it ends. */
async function released(ref: WeakRef<object>): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();
    if (!ref.deref()) return true;
  }
  return false;
}

/** A hierarchy from packed columns, and weak references to those columns. */
function packedHierarchy(): { hierarchy: SpatialHierarchy; storey: WeakRef<object>; container: WeakRef<object> } {
  const packedElementToStorey = { keys: Uint32Array.of(20, 21), values: Uint32Array.of(10, 10) };
  const packedElementToContainer = { keys: Uint32Array.of(20, 21), values: Uint32Array.of(11, 10) };
  const columns: SpatialHierarchyColumns = {
    project: {
      expressId: 1, type: IfcTypeEnum.IfcProject, name: 'P', elements: [], children: [{
        expressId: 10, type: IfcTypeEnum.IfcBuildingStorey, name: 'L1', elements: [21], children: [
          { expressId: 11, type: IfcTypeEnum.IfcSpace, name: 'Room', elements: [20], children: [] },
        ],
      }],
    },
    byStorey: [[10, [20, 21]]], byBuilding: [], bySite: [], bySpace: [[11, [20]]],
    storeyElevations: [], storeyHeights: [], elementToStorey: [],
    packedElementToStorey, packedElementToContainer,
  };
  return {
    hierarchy: spatialHierarchyFromColumns(columns),
    storey: new WeakRef(packedElementToStorey.keys),
    container: new WeakRef(packedElementToContainer.keys),
  };
}

describe('packed hierarchy lookups', () => {
  it('let go of their columns once their maps are built', async () => {
    const { hierarchy, storey, container } = packedHierarchy();
    expect(await released(container)).toBe(false); // nothing has read it: the columns are still the only copy

    expect(hierarchy.elementToStorey.get(21)).toBe(10);
    expect(hierarchy.getContainingSpace(20)).toBe(11);
    expect(await released(storey)).toBe(true);
    expect(await released(container)).toBe(true);

    expect(hierarchy.getContainingSpace(20)).toBe(11);
    expect(hierarchy.elementToContainer).toEqual(new Map([[20, 11], [21, 10]]));
  });
});
