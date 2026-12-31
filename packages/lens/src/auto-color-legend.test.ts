/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { collectAutoColorGroups } from './auto-color-values.js';
import { evaluateAutoColorLens, GHOST_COLOR, hexToRgba, uniqueColor } from './index.js';
import type { AutoColorSpec, LensDataProvider } from './index.js';

function entities(count: number): LensDataProvider {
  return {
    getEntityCount: () => count,
    forEachEntity: (visit) => {
      for (let id = 1; id <= count; id++) visit(id, id <= 3 ? 'A' : 'B');
    },
    getEntityType: () => 'IfcWall',
    getPropertyValue: () => undefined,
    getPropertySets: () => [],
  };
}

describe('auto-color legend storage (#15259)', () => {
  it('uses the scoped tag keys directly and preserves rank, tie order and ghost colors', () => {
    const spec: AutoColorSpec = { source: 'attribute', propertyName: 'Tag' };
    const tags = [' Z ', 'B', 'A', ' B ', '   '];
    const getEntityAttribute = (id: number) => tags[id - 1] ?? `T-${id}`;
    const scope = new Set(Array.from({ length: 1000 }, (_, i) => i + 1));
    const groups = collectAutoColorGroups(spec, { ...entities(1001), getEntityAttribute }, scope);
    expect(groups.valueGroups.size).toBe(998);
    expect(groups.valueGroups.has('T-1001')).toBe(false);
    expect(groups.ghostIds).toEqual([5]);
    expect(groups.valueLabels).toBeUndefined();

    const result = evaluateAutoColorLens(spec, { ...entities(5), getEntityAttribute });
    expect(result.legend).toEqual([
      { id: 'auto-0', name: 'B', color: uniqueColor(0), count: 2 },
      { id: 'auto-1', name: 'Z', color: uniqueColor(1), count: 1 },
      { id: 'auto-2', name: 'A', color: uniqueColor(2), count: 1 },
    ]);
    expect([...result.ruleCounts]).toEqual([['auto-0', 2], ['auto-1', 1], ['auto-2', 1]]);
    expect([...result.ruleEntityIds]).toEqual([['auto-0', [2, 4]], ['auto-1', [1]], ['auto-2', [3]]]);
    expect([...result.colorMap]).toEqual([
      [2, hexToRgba(uniqueColor(0), 1)], [4, hexToRgba(uniqueColor(0), 1)],
      [1, hexToRgba(uniqueColor(1), 1)], [3, hexToRgba(uniqueColor(2), 1)],
      [5, GHOST_COLOR],
    ]);
    expect(result.hiddenIds.size).toBe(0);
  });

  it('resolves model names without a label map and retains the first classification label per code', () => {
    const provider: LensDataProvider = {
      ...entities(4),
      getModelId: (id) => id <= 3 ? 'A' : 'B',
      getModelName: (model) => model === 'A' ? 'Architecture' : undefined,
      getClassifications: (id) => id <= 3
        ? [{ system: 'Uniclass', identification: 'EF_25', name: id === 1 ? 'Walls' : 'Later' }]
        : [{ system: 'Uniclass', identification: 'EF_30', name: 'EF_30' }],
    };
    const model: AutoColorSpec = { source: 'model' };
    expect(collectAutoColorGroups(model, provider, undefined).valueLabels).toBeUndefined();
    expect(evaluateAutoColorLens(model, provider).legend).toEqual([
      { id: 'auto-0', name: 'Architecture', color: uniqueColor(0), count: 3 },
      { id: 'auto-1', name: 'B', color: uniqueColor(1), count: 1 },
    ]);
    expect(evaluateAutoColorLens({ source: 'classification' }, provider).legend).toEqual([
      { id: 'auto-0', name: 'Uniclass: EF_25 (Walls)', color: uniqueColor(0), count: 3 },
      { id: 'auto-1', name: 'Uniclass: EF_30', color: uniqueColor(1), count: 1 },
    ]);
  });
});
