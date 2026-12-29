/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { evaluateLens, evaluateAutoColorLens } from './engine.js';
import { GHOST_COLOR, hexToRgba } from './colors.js';
import type { Lens, LensRule, LensDataProvider, AutoColorSpec } from './types.js';

/** Simple mock provider from entity list */
function createMockProvider(entities: Array<{
  id: number;
  type: string;
}>): LensDataProvider {
  const entityMap = new Map(entities.map(e => [e.id, e]));

  return {
    getEntityCount: () => entities.length,
    forEachEntity: (cb) => {
      for (const e of entities) cb(e.id, 'model-1');
    },
    getEntityType: (id) => entityMap.get(id)?.type,
    getPropertyValue: () => undefined,
    getPropertySets: () => [],
  };
}

afterEach(() => vi.restoreAllMocks());

/**
 * Run `fn` with a clock that reads 1000 then 1007.5, so `executionTime` has a
 * single correct value. A bare `>= 0` check passes for a constant 0.
 */
function withClock<T extends { executionTime: number }>(fn: () => T): T {
  vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1007.5);
  const result = fn();
  expect(result.executionTime).toBe(7.5);
  return result;
}

function typeGroups(ifcType: string): NonNullable<LensRule['groups']> {
  return [{ rules: [{ kind: 'ifcType', op: 'in', values: [ifcType] }], combinator: 'AND' }];
}

describe('evaluateLens', () => {
  it('should return empty results for lens with no enabled rules', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r1', name: 'Disabled', enabled: false, groups: typeGroups('IfcWall'), action: 'colorize', color: '#FF0000' },
      ],
    };
    const provider = createMockProvider([{ id: 1, type: 'IfcWall' }]);
    const result = withClock(() => evaluateLens(lens, provider, new Map()));

    expect(result.colorMap.size).toBe(0);
    expect(result.hiddenIds.size).toBe(0);
  });

  it('should colorize matching entities and ghost non-matches', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r1', name: 'Walls', enabled: true,
          groups: typeGroups('IfcWall'),
          action: 'colorize', color: '#FF0000' },
      ],
    };
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcSlab' },
    ]);
    const result = evaluateLens(lens, provider, new Map([['r1', new Set([1])]]));

    expect(result.colorMap.get(1)).toEqual(hexToRgba('#FF0000', 1));
    expect(result.colorMap.get(2)).toEqual(GHOST_COLOR);
    expect(result.ruleCounts.get('r1')).toBe(1);
  });

  it('should hide entities with hide action', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r1', name: 'Hide Slabs', enabled: true, groups: typeGroups('IfcSlab'), action: 'hide', color: '#000000' },
      ],
    };
    const provider = createMockProvider([
      { id: 1, type: 'IfcSlab' },
      { id: 2, type: 'IfcWall' },
    ]);
    const result = evaluateLens(lens, provider, new Map([['r1', new Set([1])]]));

    expect(result.hiddenIds.has(1)).toBe(true);
    expect(result.hiddenIds.has(2)).toBe(false);
    expect(result.colorMap.has(1)).toBe(false); // Hidden, not colored
    expect(result.colorMap.get(2)).toEqual(GHOST_COLOR);
  });

  it('should apply transparent action with alpha 0.3', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r1', name: 'Transparent Walls', enabled: true, groups: typeGroups('IfcWall'), action: 'transparent', color: '#00FF00' },
      ],
    };
    const provider = createMockProvider([{ id: 1, type: 'IfcWall' }]);
    const result = evaluateLens(lens, provider, new Map([['r1', new Set([1])]]));

    const color = result.colorMap.get(1);
    expect(color).toBeDefined();
    expect(color![3]).toBeCloseTo(0.3);
  });

  it('should match first rule only (short-circuit)', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r1', name: 'Walls Red', enabled: true, groups: typeGroups('IfcWall'), action: 'colorize', color: '#FF0000' },
        { id: 'r2', name: 'Walls Blue', enabled: true, groups: typeGroups('IfcWall'), action: 'colorize', color: '#0000FF' },
      ],
    };
    const provider = createMockProvider([{ id: 1, type: 'IfcWall' }]);
    const result = evaluateLens(lens, provider, new Map([
      ['r1', new Set([1])], ['r2', new Set([1])],
    ]));

    // First rule (red) should win
    expect(result.colorMap.get(1)).toEqual(hexToRgba('#FF0000', 1));
    expect(result.ruleCounts.get('r1')).toBe(1);
    expect(result.ruleCounts.get('r2')).toBe(0);
  });

  it('should count matches per rule correctly', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r-wall', name: 'Walls', enabled: true, groups: typeGroups('IfcWall'), action: 'colorize', color: '#FF0000' },
        { id: 'r-slab', name: 'Slabs', enabled: true, groups: typeGroups('IfcSlab'), action: 'colorize', color: '#0000FF' },
      ],
    };
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcSlab' },
      { id: 4, type: 'IfcDoor' },
    ]);
    const result = evaluateLens(lens, provider, new Map([
      ['r-wall', new Set([1, 2])], ['r-slab', new Set([3])],
    ]));

    expect(result.ruleCounts.get('r-wall')).toBe(2);
    expect(result.ruleCounts.get('r-slab')).toBe(1);
    // Door is ghosted
    expect(result.colorMap.get(4)).toEqual(GHOST_COLOR);
  });

  it('should return execution time', () => {
    const lens: Lens = {
      id: 'test',
      name: 'Test',
      rules: [
        { id: 'r1', name: 'Walls', enabled: true, groups: typeGroups('IfcWall'), action: 'colorize', color: '#FF0000' },
      ],
    };
    const provider = createMockProvider([{ id: 1, type: 'IfcWall' }]);
    withClock(() => evaluateLens(lens, provider, new Map([['r1', new Set([1])]])));
  });
});

// ============================================================================
// evaluateAutoColorLens
// ============================================================================

describe('evaluateAutoColorLens', () => {
  it('should group entities by IFC type and assign distinct colors', () => {
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcSlab' },
      { id: 4, type: 'IfcColumn' },
    ]);

    const spec: AutoColorSpec = { source: 'ifcType' };
    const result = evaluateAutoColorLens(spec, provider);

    // All 4 entities should have colors (3 groups)
    expect(result.colorMap.size).toBe(4);
    expect(result.legend.length).toBe(3);

    // Walls (2 entities) should be the largest group → first color
    const wallEntry = result.legend.find(e => e.name === 'IfcWall');
    expect(wallEntry).toBeDefined();
    expect(wallEntry!.count).toBe(2);

    // Each group gets a distinct color from uniqueColor()
    const colors = result.legend.map(e => e.color);
    expect(new Set(colors).size).toBe(3); // all distinct
  });

  it('should ghost entities with empty/null values', () => {
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: '' },
    ]);

    const spec: AutoColorSpec = { source: 'ifcType' };
    const result = evaluateAutoColorLens(spec, provider);

    // Entity with empty type should be ghosted
    expect(result.colorMap.get(2)).toEqual(GHOST_COLOR);
    expect(result.legend.length).toBe(1); // Only "IfcWall"
  });

  it('should auto-color by attribute when provider supports it', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcSlab' },
    ];
    const provider = createMockProvider(entities);
    provider.getEntityAttribute = (id: number, attr: string) => {
      if (attr === 'Name') {
        if (id === 1) return 'Wall A';
        if (id === 2) return 'Wall A';
        if (id === 3) return 'Slab B';
      }
      return undefined;
    };

    const spec: AutoColorSpec = { source: 'attribute', propertyName: 'Name' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(2); // "Wall A" and "Slab B"
    const wallGroup = result.legend.find(e => e.name === 'Wall A');
    expect(wallGroup!.count).toBe(2);
  });

  it('should sort legend by count descending (largest group first)', () => {
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcWall' },
      { id: 4, type: 'IfcSlab' },
      { id: 5, type: 'IfcColumn' },
      { id: 6, type: 'IfcColumn' },
    ]);

    const spec: AutoColorSpec = { source: 'ifcType' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend[0].name).toBe('IfcWall');
    expect(result.legend[0].count).toBe(3);
    expect(result.legend[1].count).toBe(2);
    expect(result.legend[2].count).toBe(1);
  });

  it('should populate ruleEntityIds for isolation', () => {
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcSlab' },
    ]);

    const spec: AutoColorSpec = { source: 'ifcType' };
    const result = evaluateAutoColorLens(spec, provider);

    // Each legend entry has a corresponding ruleEntityIds entry
    for (const entry of result.legend) {
      const ids = result.ruleEntityIds.get(entry.id);
      expect(ids).toBeDefined();
      expect(ids!.length).toBe(entry.count);
    }
  });

  it('should return execution time', () => {
    const provider = createMockProvider([{ id: 1, type: 'IfcWall' }]);
    const spec: AutoColorSpec = { source: 'ifcType' };
    withClock(() => evaluateAutoColorLens(spec, provider));
  });

  it('should group a multi-material element under EVERY one of its materials (#1366)', () => {
    // 4 walls with Gypsum, plus Insulation on three of them; one is single-mat.
    const materials = new Map<number, string[]>([
      [1, ['Gypsum']],
      [2, ['Gypsum', 'Insulation']],
      [3, ['Gypsum', 'Insulation']],
      [4, ['Insulation']],
    ]);
    const provider: LensDataProvider = {
      getEntityCount: () => materials.size,
      forEachEntity: (cb) => { for (const id of materials.keys()) cb(id, 'm1'); },
      getEntityType: () => 'IfcWall',
      getPropertyValue: () => undefined,
      getPropertySets: () => [],
      getMaterialNames: (id) => materials.get(id) ?? [],
    };

    const result = evaluateAutoColorLens({ source: 'material' }, provider);

    const byName = new Map(result.legend.map(e => [e.name, e]));
    expect(new Set(byName.keys())).toEqual(new Set(['Gypsum', 'Insulation']));
    // Gypsum: walls 1,2,3 — Insulation: walls 2,3,4. Multi-material walls
    // appear in BOTH buckets (previously they bucketed by the layer-set name).
    expect(new Set(result.ruleEntityIds.get(byName.get('Gypsum')!.id))).toEqual(new Set([1, 2, 3]));
    expect(new Set(result.ruleEntityIds.get(byName.get('Insulation')!.id))).toEqual(new Set([2, 3, 4]));
    expect(byName.get('Gypsum')!.count).toBe(3);
    expect(byName.get('Insulation')!.count).toBe(3);
    // Every element still renders in exactly one colour.
    for (const id of materials.keys()) {
      expect(result.colorMap.has(id)).toBe(true);
    }
  });

  it('renders a multi-material element in its LARGEST material group colour (#1366)', () => {
    // The test above proves a multi-material element joins every bucket, but
    // only that it gets *some* colour. Which one is the load-bearing part: an
    // element renders once, so the engine keeps the first assignment and the
    // groups are sorted by count desc — i.e. the element takes the colour of
    // its biggest material group.
    //
    // Gypsum:     1, 2, 3, 5  (4 elements — the larger group)
    // Insulation: 3, 4, 5     (3 elements)
    // Element 3 lists Gypsum first, element 5 lists Insulation first. Both
    // must end up Gypsum-coloured, which discriminates "largest group wins"
    // from "whichever material the element happens to list first".
    const materials = new Map<number, string[]>([
      [1, ['Gypsum']],
      [2, ['Gypsum']],
      [3, ['Gypsum', 'Insulation']],
      [4, ['Insulation']],
      [5, ['Insulation', 'Gypsum']],
    ]);
    const provider: LensDataProvider = {
      getEntityCount: () => materials.size,
      forEachEntity: (cb) => { for (const id of materials.keys()) cb(id, 'm1'); },
      getEntityType: () => 'IfcWall',
      getPropertyValue: () => undefined,
      getPropertySets: () => [],
      getMaterialNames: (id) => materials.get(id) ?? [],
    };

    const result = evaluateAutoColorLens({ source: 'material' }, provider);

    const byName = new Map(result.legend.map(e => [e.name, e]));
    const gypsum = byName.get('Gypsum')!;
    const insulation = byName.get('Insulation')!;
    expect(gypsum.count).toBe(4);
    expect(insulation.count).toBe(3);
    // Legend is ordered by count desc, so Gypsum is allocated first.
    expect(result.legend[0].name).toBe('Gypsum');

    const gypsumRgba = hexToRgba(gypsum.color, 1);
    const insulationRgba = hexToRgba(insulation.color, 1);
    expect(gypsumRgba).not.toEqual(insulationRgba);

    // Single-material elements anchor each colour (positive controls).
    expect(result.colorMap.get(1)).toEqual(gypsumRgba);
    expect(result.colorMap.get(4)).toEqual(insulationRgba);
    // Shared elements take the larger group's colour, regardless of the order
    // their own material list happens to be in.
    expect(result.colorMap.get(3)).toEqual(gypsumRgba);
    expect(result.colorMap.get(5)).toEqual(gypsumRgba);
    expect(result.colorMap.get(3)).not.toEqual(insulationRgba);
    expect(result.colorMap.get(5)).not.toEqual(insulationRgba);
    // Membership is still multi-valued — the colour choice must not have
    // narrowed the buckets.
    expect(new Set(result.ruleEntityIds.get(insulation.id))).toEqual(new Set([3, 4, 5]));
  });

  it('falls back to single getMaterialName when getMaterialNames is absent', () => {
    const provider: LensDataProvider = {
      getEntityCount: () => 1,
      forEachEntity: (cb) => cb(1, 'm1'),
      getEntityType: () => 'IfcWall',
      getPropertyValue: () => undefined,
      getPropertySets: () => [],
      getMaterialName: () => 'Concrete',
    };
    const result = evaluateAutoColorLens({ source: 'material' }, provider);
    expect(result.legend.map(e => e.name)).toEqual(['Concrete']);
    expect(result.ruleEntityIds.get(result.legend[0].id)).toEqual([1]);
  });

  it('should auto-color by property when provider supports getPropertyValue', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcSlab' },
    ];
    const provider = createMockProvider(entities);
    provider.getPropertyValue = (id: number, pset: string, prop: string) => {
      if (pset === 'Pset_WallCommon' && prop === 'IsExternal') {
        if (id === 1) return 'True';
        if (id === 2) return 'False';
      }
      return undefined;
    };

    const spec: AutoColorSpec = { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(2); // "True" and "False"
    expect(result.colorMap.size).toBe(3); // 2 matched + 1 ghosted (entity 3)
    expect(result.colorMap.get(3)).toEqual(GHOST_COLOR);
  });

  it('should auto-color by quantity when provider supports getQuantityValue', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcSlab' },
    ];
    const provider = createMockProvider(entities);
    provider.getQuantityValue = (id: number, qset: string, qname: string) => {
      if (qset === 'Qto_WallBaseQuantities' && qname === 'Width') {
        if (id === 1) return 0.3;
        if (id === 2) return 0.3;
      }
      return undefined;
    };

    const spec: AutoColorSpec = { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Width' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(1); // "0.3"
    const group = result.legend[0];
    expect(group.count).toBe(2);
    expect(result.colorMap.get(3)).toEqual(GHOST_COLOR);
  });

  it('should auto-color by classification when provider supports getClassifications', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcSlab' },
      { id: 3, type: 'IfcColumn' },
    ];
    const provider = createMockProvider(entities);
    provider.getClassifications = (id: number) => {
      if (id === 1) return [{ system: 'Uniclass', identification: 'EF_25_10', name: 'Walls' }];
      if (id === 2) return [{ system: 'Uniclass', identification: 'EF_25_30', name: 'Floors' }];
      return [];
    };

    const spec: AutoColorSpec = { source: 'classification', psetName: 'Uniclass' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(2); // two classification values
    expect(result.colorMap.get(3)).toEqual(GHOST_COLOR); // no classification → ghost
    // Legend shows the name alongside System: Code, not just the code. (#1460)
    const labels = result.legend.map((e) => e.name).sort();
    expect(labels).toEqual(['Uniclass: EF_25_10 (Walls)', 'Uniclass: EF_25_30 (Floors)']);
  });

  it('should drop the name parenthetical when the classification has no name (#1460)', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcSlab' },
    ];
    const provider = createMockProvider(entities);
    provider.getClassifications = (id: number) => {
      // Code only, no name.
      if (id === 1) return [{ system: 'Uniclass', identification: 'EF_25_10' }];
      // Name repeats the bare code -> no redundant parenthetical.
      if (id === 2) return [{ system: 'Uniclass', identification: 'EF_25_30', name: 'EF_25_30' }];
      return [];
    };

    const spec: AutoColorSpec = { source: 'classification', psetName: 'Uniclass' };
    const result = evaluateAutoColorLens(spec, provider);

    const labels = result.legend.map((e) => e.name).sort();
    expect(labels).toEqual(['Uniclass: EF_25_10', 'Uniclass: EF_25_30']);
  });

  it('groups padded classification codes with their trimmed equivalents', () => {
    const provider = createMockProvider([{ id: 1, type: 'IfcWall' }, { id: 2, type: 'IfcWall' }]);
    provider.getClassifications = (id) => [
      id === 1
        ? { system: ' Uniclass ', identification: ' EF_25_10 ', name: 'EF_25_10' }
        : { system: 'Uniclass', identification: 'EF_25_10', name: 'EF_25_10' },
    ];

    const result = evaluateAutoColorLens({ source: 'classification' }, provider);
    expect(result.legend.map((e) => e.name)).toEqual(['Uniclass: EF_25_10']);
  });

  it('keeps leading zeros and uses the first matching reference and first group label', () => {
    const provider = createMockProvider([1, 2, 3].map(id => ({ id, type: 'IfcWall' })));
    provider.getClassifications = (id) => [
      { system: 'Other', identification: 'X' },
      { system: ' DIN ', identification: id === 3 ? ' 3 ' : ' 03 ', name: id === 2 ? 'Walls' : '  Wände / 壁  ' },
      { system: 'DIN', identification: '99' },
    ];

    const result = evaluateAutoColorLens({ source: 'classification', psetName: 'DIN' }, provider);
    expect(result.legend.map(({ name, count }) => [name, count])).toEqual([
      ['DIN: 03 (Wände / 壁)', 2],
      ['DIN: 3 (Wände / 壁)', 1],
    ]);
  });

  it('falls back to the system or name when the classification code is missing', () => {
    const provider = createMockProvider([1, 2, 3].map(id => ({ id, type: 'IfcWall' })));
    provider.getClassifications = (id) => [
      { system: id === 1 ? ' DIN ' : ' ', identification: ' ', name: id === 3 ? '' : ' 壁 ' },
    ];

    const result = evaluateAutoColorLens({ source: 'classification' }, provider);
    expect(result.legend.map((e) => e.name).sort()).toEqual(['DIN (壁)', '壁']);
  });

  it('drops the parenthetical when the name repeats the full System: Code string (#1469)', () => {
    const entities = [{ id: 1, type: 'IfcWall' }];
    const provider = createMockProvider(entities);
    provider.getClassifications = () => [
      // Some exports store the whole "System: Code" string in the name attribute.
      { system: 'Uniclass', identification: 'EF_25_10', name: 'Uniclass: EF_25_10' },
    ];

    const spec: AutoColorSpec = { source: 'classification', psetName: 'Uniclass' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.map((e) => e.name)).toEqual(['Uniclass: EF_25_10']);
  });

  it('should honor psetName as a classification-system filter for multi-system entities', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcSlab' },
    ];
    const provider = createMockProvider(entities);
    // Each entity carries references from two classification systems. The first
    // reference is Uniclass; psetName must steer grouping to OmniClass instead.
    provider.getClassifications = (id: number) => {
      if (id === 1) {
        return [
          { system: 'Uniclass', identification: 'EF_25_10', name: 'Walls' },
          { system: 'OmniClass', identification: '23-13', name: 'Walls' },
        ];
      }
      if (id === 2) {
        return [
          { system: 'Uniclass', identification: 'EF_25_30', name: 'Floors' },
          { system: 'OmniClass', identification: '23-13', name: 'Floors' },
        ];
      }
      return [];
    };

    const spec: AutoColorSpec = { source: 'classification', psetName: 'OmniClass' };
    const result = evaluateAutoColorLens(spec, provider);

    // Both entities share the same OmniClass code -> a single group (grouping is
    // by System: Code, not the name). The label carries the first-seen name. (#1460)
    expect(result.legend.length).toBe(1);
    expect(result.legend[0].name).toBe('OmniClass: 23-13 (Walls)');
    expect(result.legend[0].count).toBe(2);
  });

  it('ghosts entities whose classifications never include the selected system, instead of grouping them under an unrelated one (#1923)', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcDoor' },
      { id: 3, type: 'IfcColumn' },
    ];
    const provider = createMockProvider(entities);
    // Entity 1 is classified under the selected system. Entity 2 carries a
    // classification, but from an entirely different system ('CCI Construction' —
    // mirrors the reported bug's second, unrelated system). Entity 3 has none.
    // Selecting "NL-SfB tabel 1" must filter to entity 1 only: entity 2 must not
    // leak into the legend under its unrelated system, and must ghost like entity 3.
    provider.getClassifications = (id: number) => {
      if (id === 1) return [{ system: 'NL-SfB tabel 1', identification: '22.11', name: 'Walls' }];
      if (id === 2) return [{ system: 'CCI Construction', identification: 'L-AD', name: 'Wall construction' }];
      return [];
    };

    const spec: AutoColorSpec = { source: 'classification', psetName: 'NL-SfB tabel 1' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(1);
    expect(result.legend[0].name).toBe('NL-SfB tabel 1: 22.11 (Walls)');
    expect(result.legend[0].count).toBe(1);
    // Entity 2 (unrelated system) and entity 3 (no classification) both ghost —
    // neither is silently absorbed into entity 1's group or its own bogus group.
    expect(result.colorMap.get(2)).toEqual(GHOST_COLOR);
    expect(result.colorMap.get(3)).toEqual(GHOST_COLOR);
  });

  it('gives unclassified entities real legend entries, split into two buckets, when includeUnclassified opts in', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcWall' },
      { id: 4, type: 'IfcWall' },
      { id: 5, type: 'IfcDoor' },
      { id: 6, type: 'IfcDoor' },
      { id: 7, type: 'IfcDoor' },
      { id: 8, type: 'IfcColumn' },
      { id: 9, type: 'IfcColumn' },
    ];
    const provider = createMockProvider(entities);
    // 4 entities properly classified under the selected system (NL-SfB tabel 1).
    // 3 entities classified, but only in an unrelated system (CCI Construction) —
    // "not in this system". 2 entities carry no classification at all — "no
    // classification". Three distinct counts (4 / 3 / 2) so no bucket can pass
    // by coincidentally matching another's size.
    provider.getClassifications = (id: number) => {
      if (id >= 1 && id <= 4) return [{ system: 'NL-SfB tabel 1', identification: '22.11', name: 'Walls' }];
      if (id >= 5 && id <= 7) return [{ system: 'CCI Construction', identification: 'L-AD', name: 'Wall construction' }];
      return [];
    };

    const spec: AutoColorSpec = { source: 'classification', psetName: 'NL-SfB tabel 1', includeUnclassified: true };
    const result = evaluateAutoColorLens(spec, provider);

    // One real value group + two absence buckets = 3 legend entries.
    expect(result.legend.length).toBe(3);

    const realGroup = result.legend.find((e) => !e.isAbsent);
    expect(realGroup?.name).toBe('NL-SfB tabel 1: 22.11 (Walls)');
    expect(realGroup?.count).toBe(4);

    const notInSystem = result.legend.find((e) => e.id === 'auto-absent-not-in-system');
    expect(notInSystem).toBeDefined();
    expect(notInSystem!.name).toBe('Not in this system');
    expect(notInSystem!.count).toBe(3);
    expect(notInSystem!.isAbsent).toBe(true);

    const noClassification = result.legend.find((e) => e.id === 'auto-absent-no-classification');
    expect(noClassification).toBeDefined();
    expect(noClassification!.name).toBe('No classification');
    expect(noClassification!.count).toBe(2);
    expect(noClassification!.isAbsent).toBe(true);

    // Every formerly-ghosted entity now has a real, non-ghost color and is
    // reachable through ruleEntityIds (i.e. clickable/isolatable).
    for (const id of [5, 6, 7, 8, 9]) {
      const color = result.colorMap.get(id);
      expect(color).toBeDefined();
      expect(color).not.toEqual(GHOST_COLOR);
    }
    expect(result.ruleEntityIds.get('auto-absent-not-in-system')?.sort()).toEqual([5, 6, 7]);
    expect(result.ruleEntityIds.get('auto-absent-no-classification')?.sort()).toEqual([8, 9]);

    // Absence buckets get reserved neutral colors, not palette-ranked ones —
    // they must not collide with the real group's rank-assigned color.
    expect(notInSystem!.color).toBe('#bdbdbd');
    expect(noClassification!.color).toBe('#8a8a8a');
    expect(realGroup?.color).not.toBe(notInSystem!.color);
    expect(realGroup?.color).not.toBe(noClassification!.color);
  });

  it('collapses to a single "No classification" bucket when includeUnclassified is on but no system (psetName) is named', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcDoor' },
      { id: 3, type: 'IfcColumn' },
    ];
    const provider = createMockProvider(entities);
    // Entity 1 is classified (any system counts, since none is named).
    // Entities 2 and 3 have none.
    provider.getClassifications = (id: number) => {
      if (id === 1) return [{ system: 'Uniclass', identification: 'EF_25_10', name: 'Walls' }];
      return [];
    };

    // No psetName -> there is no specific system to be "not in", so only one
    // absence bucket can ever mean anything.
    const spec: AutoColorSpec = { source: 'classification', includeUnclassified: true };
    const result = evaluateAutoColorLens(spec, provider);

    const absentEntries = result.legend.filter((e) => e.isAbsent);
    expect(absentEntries.length).toBe(1);
    expect(absentEntries[0].id).toBe('auto-absent-no-classification');
    expect(absentEntries[0].name).toBe('No classification');
    expect(absentEntries[0].count).toBe(2);
  });

  it('should auto-color by material when provider supports getMaterialName', () => {
    const entities = [
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcWall' },
      { id: 3, type: 'IfcSlab' },
    ];
    const provider = createMockProvider(entities);
    provider.getMaterialName = (id: number) => {
      if (id === 1) return 'Concrete';
      if (id === 2) return 'Concrete';
      if (id === 3) return 'Steel';
      return undefined;
    };

    const spec: AutoColorSpec = { source: 'material' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(2); // "Concrete" and "Steel"
    const concreteGroup = result.legend.find(e => e.name === 'Concrete');
    expect(concreteGroup!.count).toBe(2);
  });

  it('should gracefully handle missing optional provider methods', () => {
    const provider = createMockProvider([
      { id: 1, type: 'IfcWall' },
      { id: 2, type: 'IfcSlab' },
    ]);
    // Provider has no getPropertyValue, getMaterialName, etc.

    const spec: AutoColorSpec = { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal' };
    const result = evaluateAutoColorLens(spec, provider);

    // All entities should be ghosted (no property data available)
    expect(result.legend.length).toBe(0);
    for (const [, color] of result.colorMap) {
      expect(color).toEqual(GHOST_COLOR);
    }
  });

  it('should generate unique colors for any number of distinct values', () => {
    const entities = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      type: `IfcType${i}`,
    }));
    const provider = createMockProvider(entities);

    const spec: AutoColorSpec = { source: 'ifcType' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(30);
    // All 30 colors should be unique (no repeats)
    const colors = new Set(result.legend.map(l => l.color));
    expect(colors.size).toBe(30);
  });

  it('should auto-color by model when provider supports getModelId', () => {
    const entities = [
      { id: 1, type: 'IfcWall', modelId: 'model-a' },
      { id: 2, type: 'IfcWall', modelId: 'model-a' },
      { id: 3, type: 'IfcSlab', modelId: 'model-b' },
    ];
    const entityMap = new Map(entities.map(e => [e.id, e]));
    const modelNames = new Map([
      ['model-a', 'Building A.ifc'],
      ['model-b', 'Building B.ifc'],
    ]);

    const provider = createMockProvider(entities);
    (provider as LensDataProvider).getModelId = (id) => entityMap.get(id)?.modelId;
    (provider as LensDataProvider).getModelName = (modelId) => modelNames.get(modelId);

    const spec: AutoColorSpec = { source: 'model' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(2);
    expect(result.colorMap.size).toBe(3);

    const groupA = result.legend.find(e => e.name === 'Building A.ifc');
    const groupB = result.legend.find(e => e.name === 'Building B.ifc');
    expect(groupA).toBeDefined();
    expect(groupA!.count).toBe(2);
    expect(groupB).toBeDefined();
    expect(groupB!.count).toBe(1);

    const colors = new Set(result.legend.map(e => e.color));
    expect(colors.size).toBe(2);
  });

  it('should auto-color single model as one group', () => {
    const entities = [
      { id: 1, type: 'IfcWall', modelId: 'legacy' },
      { id: 2, type: 'IfcSlab', modelId: 'legacy' },
    ];
    const entityMap = new Map(entities.map(e => [e.id, e]));

    const provider = createMockProvider(entities);
    (provider as LensDataProvider).getModelId = (id) => entityMap.get(id)?.modelId;
    (provider as LensDataProvider).getModelName = () => 'Model';

    const spec: AutoColorSpec = { source: 'model' };
    const result = evaluateAutoColorLens(spec, provider);

    expect(result.legend.length).toBe(1);
    expect(result.legend[0].name).toBe('Model');
    expect(result.legend[0].count).toBe(2);
  });
});

// ============================================================================
// evaluateAutoColorLens — "By Zone" (group) source (#1075)
// ============================================================================

/** Mock provider where each entity belongs to a set of groups/zones. */
function createGroupProvider(
  entities: Array<{ id: number; groups: Array<{ id: number; name?: string; type: string; objectType?: string }> }>,
): LensDataProvider {
  const map = new Map(entities.map((e) => [e.id, e]));
  return {
    getEntityCount: () => entities.length,
    forEachEntity: (cb) => { for (const e of entities) cb(e.id, 'model-1'); },
    getEntityType: () => 'IfcSpace',
    getPropertyValue: () => undefined,
    getPropertySets: () => [],
    getEntityGroups: (id) => map.get(id)?.groups ?? [],
  };
}

describe('evaluateAutoColorLens — By Zone', () => {
  it('buckets by distinct named zones instead of collapsing to one (#1075 47-vs-4)', () => {
    // Each space sits in its own named zone — must yield one legend entry per zone.
    const provider = createGroupProvider([
      { id: 1, groups: [{ id: 100, name: 'Dwelling A', type: 'IfcZone' }] },
      { id: 2, groups: [{ id: 101, name: 'Dwelling B', type: 'IfcZone' }] },
      { id: 3, groups: [{ id: 102, name: 'Dwelling C', type: 'IfcZone' }] },
    ]);
    const result = evaluateAutoColorLens({ source: 'group' }, provider);
    expect(result.legend.map((e) => e.name).sort()).toEqual(['Dwelling A', 'Dwelling B', 'Dwelling C']);
  });

  it('prefers the IfcZone membership when an element is in several groups', () => {
    const provider = createGroupProvider([
      { id: 1, groups: [
        { id: 200, name: 'HVAC', type: 'IfcDistributionSystem' },
        { id: 201, name: 'Fire Compartment 1', type: 'IfcZone' },
      ] },
    ]);
    const result = evaluateAutoColorLens({ source: 'group' }, provider);
    expect(result.legend).toHaveLength(1);
    expect(result.legend[0].name).toBe('Fire Compartment 1');
  });

  it('falls back to ObjectType (system type) when a group has no name', () => {
    const provider = createGroupProvider([
      { id: 1, groups: [{ id: 300, type: 'IfcDistributionSystem', objectType: 'AHU-01' }] },
    ]);
    const result = evaluateAutoColorLens({ source: 'group' }, provider);
    expect(result.legend[0].name).toBe('IfcDistributionSystem: AHU-01');
  });

  it('ghosts elements with no group membership', () => {
    const provider = createGroupProvider([
      { id: 1, groups: [{ id: 400, name: 'Zone A', type: 'IfcZone' }] },
      { id: 2, groups: [] },
    ]);
    const result = evaluateAutoColorLens({ source: 'group' }, provider);
    expect(result.legend).toHaveLength(1);
    expect(result.colorMap.get(2)).toEqual(GHOST_COLOR);
  });

  it('falls back to "Type #id" when a group has neither a name nor an ObjectType', () => {
    // Last-resort bucket key so completely unnamed groups still get their own
    // distinct legend entry instead of silently merging into another group.
    const provider = createGroupProvider([
      { id: 1, groups: [{ id: 500, type: 'IfcGroup' }] },
    ]);
    const result = evaluateAutoColorLens({ source: 'group' }, provider);
    expect(result.legend).toHaveLength(1);
    expect(result.legend[0].name).toBe('IfcGroup #500');
  });
});

describe('evaluateLens - shared selections', () => {
  const provider = createMockProvider([
    { id: 1, type: 'IfcWall' }, { id: 2, type: 'IfcWall' },
    { id: 3, type: 'IfcSlab' },
  ]);

  it('uses shared selected IDs even when the group would select other entities (#5896)', () => {
    const lens: Lens = {
      id: 'l1',
      name: 'Slabs',
      rules: [{
        id: 'r1',
        name: 'Selected slabs',
        enabled: true,
        groups: typeGroups('IfcWall'),
        action: 'colorize',
        color: '#E53935',
      }],
    };
    const result = evaluateLens(lens, provider, new Map([['r1', new Set([3])]]));
    expect(result.ruleCounts.get('r1')).toBe(1);
    expect(result.ruleEntityIds.get('r1')).toEqual([3]);
    expect(result.colorMap.get(3)).toEqual(hexToRgba('#E53935', 1));
    expect(result.colorMap.get(1)).toEqual(GHOST_COLOR);
    expect(result.colorMap.get(2)).toEqual(GHOST_COLOR);
    const missingSelection = evaluateLens(lens, provider, new Map());
    expect(missingSelection.ruleCounts.get('r1')).toBe(0);
    expect(missingSelection.colorMap.get(1)).toEqual(GHOST_COLOR);

    const unreadable: Lens = { ...lens, rules: [{ ...lens.rules[0],
      unreadableLegacy: { criteria: { type: 'material', materialName: 'Concrete' }, reason: 'Unrepresentable' },
    }] };
    const guarded = evaluateLens(unreadable, provider, new Map([['r1', new Set([3])]]));
    expect(guarded.ruleCounts.get('r1')).toBe(0);
    expect(guarded.colorMap.get(3)).toEqual(GHOST_COLOR);
  });
});
