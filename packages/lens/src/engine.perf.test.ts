/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import {
  evaluateLens,
  evaluateAutoColorLens,
  hexToRgba,
  GHOST_COLOR,
  uniqueColor,
} from './index.js';
import type {
  Lens,
  LensRule,
  LensDataProvider,
  AutoColorSpec,
  ClassificationInfo,
} from './index.js';

function emptyGroups(): LensRule['groups'] {
  return [{ rules: [], combinator: 'AND' }];
}

describe('lens large-model work & allocation reductions', () => {
  it('evaluateLens resolves matched sets and RGBA colors once per rule instead of per entity', () => {
    const entityCount = 240;
    const ids = Array.from({ length: entityCount }, (_, i) => i + 1);
    const provider: LensDataProvider = {
      getEntityCount: () => entityCount,
      forEachEntity: (cb) => {
        for (let i = 0; i < ids.length; i++) cb(ids[i], 'model-1');
      },
      getEntityType: () => 'IfcWall',
      getPropertyValue: () => undefined,
      getPropertySets: () => [],
    };

    const redIds = new Set(ids.filter((id) => id % 4 === 0));
    const transIds = new Set(ids.filter((id) => id % 4 === 1));
    const hideIds = new Set(ids.filter((id) => id % 4 === 2));
    const emptySetRaw = new Set<number>();
    let emptyHasCalls = 0;
    const countingEmptySet: ReadonlySet<number> = {
      get size() {
        return emptySetRaw.size;
      },
      has(v: number) {
        emptyHasCalls++;
        return emptySetRaw.has(v);
      },
      forEach: emptySetRaw.forEach.bind(emptySetRaw),
      entries: emptySetRaw.entries.bind(emptySetRaw),
      keys: emptySetRaw.keys.bind(emptySetRaw),
      values: emptySetRaw.values.bind(emptySetRaw),
      [Symbol.iterator]: emptySetRaw[Symbol.iterator].bind(emptySetRaw),
    };

    const backingMap = new Map<string, ReadonlySet<number>>([
      ['r-legacy', new Set(ids)],
      ['r-empty', countingEmptySet],
      ['r-red', redIds],
      ['r-trans', transIds],
      ['r-hide', hideIds],
      ['r-shadowed', redIds],
    ]);
    let mapGetCalls = 0;
    const countingMatchedByRule: ReadonlyMap<string, ReadonlySet<number>> = {
      get size() {
        return backingMap.size;
      },
      get(key: string) {
        mapGetCalls++;
        return backingMap.get(key);
      },
      has: backingMap.has.bind(backingMap),
      forEach: backingMap.forEach.bind(backingMap),
      entries: backingMap.entries.bind(backingMap),
      keys: backingMap.keys.bind(backingMap),
      values: backingMap.values.bind(backingMap),
      [Symbol.iterator]: backingMap[Symbol.iterator].bind(backingMap),
    };

    const lens: Lens = {
      id: 'perf-lens',
      name: 'Perf Lens',
      rules: [
        {
          id: 'r-legacy',
          name: 'Legacy',
          enabled: true,
          groups: emptyGroups(),
          unreadableLegacy: { criteria: {}, reason: 'legacy' },
          action: 'colorize',
          color: '#111111',
        },
        {
          id: 'r-empty',
          name: 'Empty',
          enabled: true,
          groups: emptyGroups(),
          action: 'colorize',
          color: '#222222',
        },
        {
          id: 'r-missing',
          name: 'Missing',
          enabled: true,
          groups: emptyGroups(),
          action: 'colorize',
          color: '#333333',
        },
        {
          id: 'r-red',
          name: 'Red',
          enabled: true,
          groups: emptyGroups(),
          action: 'colorize',
          color: '#E53935',
        },
        {
          id: 'r-trans',
          name: 'Transparent',
          enabled: true,
          groups: emptyGroups(),
          action: 'transparent',
          color: '#1E88E5',
        },
        {
          id: 'r-hide',
          name: 'Hide',
          enabled: true,
          groups: emptyGroups(),
          action: 'hide',
          color: '#000000',
        },
        {
          id: 'r-shadowed',
          name: 'Shadowed',
          enabled: true,
          groups: emptyGroups(),
          action: 'colorize',
          color: '#00FF00',
        },
        {
          id: 'r-disabled',
          name: 'Disabled',
          enabled: false,
          groups: emptyGroups(),
          action: 'colorize',
          color: '#FFFFFF',
        },
      ],
    };

    const result = evaluateLens(lens, provider, countingMatchedByRule);

    // Precompiled rule lookups: at most once per enabled rule, never per entity.
    expect(mapGetCalls).toBeLessThanOrEqual(7);
    // Empty rule set is skipped completely during the entity scan.
    expect(emptyHasCalls).toBe(0);

    // Precomputed read-only RGBA tuple is intentionally shared across all entities
    // matched by the same rule (consistent with evaluateAutoColorLens and GHOST_COLOR).
    expect(result.colorMap.get(4)).toBe(result.colorMap.get(8));
    expect(result.colorMap.get(1)).toBe(result.colorMap.get(5));
    expect(result.colorMap.get(4)).toEqual(hexToRgba('#E53935', 1));
    expect(result.colorMap.get(1)).toEqual(hexToRgba('#1E88E5', 0.3));

    // Exact rule precedence, hide, ghost, and counts parity.
    expect(result.ruleCounts.get('r-legacy')).toBe(0);
    expect(result.ruleCounts.get('r-empty')).toBe(0);
    expect(result.ruleCounts.get('r-missing')).toBe(0);
    expect(result.ruleCounts.get('r-red')).toBe(60);
    expect(result.ruleCounts.get('r-trans')).toBe(60);
    expect(result.ruleCounts.get('r-hide')).toBe(60);
    expect(result.ruleCounts.get('r-shadowed')).toBe(0);
    expect(result.ruleCounts.has('r-disabled')).toBe(false);
    expect(result.hiddenIds.size).toBe(60);
    expect(result.hiddenIds.has(2)).toBe(true);
    expect(result.colorMap.has(2)).toBe(false);
    expect(result.colorMap.get(3)).toBe(GHOST_COLOR);
  });

  it('evaluateAutoColorLens reads getClassifications once per entity when includeUnclassified is enabled', () => {
    const entityCount = 150;
    let classificationCalls = 0;

    const provider: LensDataProvider = {
      getEntityCount: () => entityCount,
      forEachEntity: (cb) => {
        for (let id = 1; id <= entityCount; id++) cb(id, 'm1');
      },
      getEntityType: () => 'IfcWall',
      getPropertyValue: () => undefined,
      getPropertySets: () => [],
      getClassifications: (id: number): ClassificationInfo[] => {
        classificationCalls++;
        if (id <= 50) {
          return [{ system: 'Uniclass', identification: 'EF_25_10', name: 'Walls' }];
        }
        if (id <= 100) {
          return [{ system: 'OmniClass', identification: '23-13', name: 'Other' }];
        }
        return [];
      },
    };

    const spec: AutoColorSpec = {
      source: 'classification',
      psetName: 'uniclass',
      includeUnclassified: true,
    };
    const result = evaluateAutoColorLens(spec, provider);

    // Single pass: no second getClassifications lookup for absent/not-in-system entities.
    expect(classificationCalls).toBe(entityCount);

    // Exact parity for real group + both absence buckets.
    expect(result.legend).toHaveLength(3);
    expect(result.legend[0].name).toBe('Uniclass: EF_25_10 (Walls)');
    expect(result.legend[0].count).toBe(50);
    expect(result.ruleCounts.get('auto-absent-no-classification')).toBe(50);
    expect(result.ruleCounts.get('auto-absent-not-in-system')).toBe(50);
    expect(result.colorMap.size).toBe(entityCount);
  });

  it('preserves exact parity across all auto-color sources, multi-material precedence, and hexToRgba edge cases', () => {
    const provider: LensDataProvider = {
      getEntityCount: () => 5,
      forEachEntity: (cb) => {
        for (let id = 1; id <= 5; id++) cb(id, id <= 3 ? 'mA' : 'mB');
      },
      getEntityType: (id) => (id === 5 ? '  ' : id <= 2 ? 'IfcWall' : 'IfcSlab'),
      getPropertyValue: (id, pset, prop) => {
        if (pset === 'Pset_Common' && prop === 'Score') {
          if (id === 1) return 0;
          if (id === 2) return Number.NaN;
          if (id === 3) return false;
          return null;
        }
        return undefined;
      },
      getPropertySets: () => [],
      getQuantityValue: (id, qset, qname) =>
        qset === 'Qto_Base' && qname === 'Area' && id <= 2 ? 12.5 : undefined,
      getMaterialNames: (id) => {
        if (id === 1) return ['Concrete'];
        if (id === 2) return ['Concrete', 'Insulation', 'Concrete'];
        if (id === 3) return ['Insulation', 'Concrete'];
        if (id === 4) return ['   '];
        return [];
      },
      getMaterialName: (id) => (id === 4 ? 'FallbackBrick' : undefined),
      getModelId: (id) => (id <= 3 ? 'mA' : 'mB'),
      getModelName: (m) => (m === 'mA' ? 'Alpha' : 'Beta'),
      getEntityGroups: (id) => {
        if (id === 1) return [{ id: 10, type: 'IfcGroup', name: 'G1' }, { id: 11, type: 'IfcZone', name: 'Zone 1' }];
        if (id === 2) return [{ id: 12, type: 'IfcSystem', objectType: 'HVAC' }];
        if (id === 3) return [{ id: 13, type: 'IfcGroup' }];
        return [];
      },
    };

    // Property source preserves 0, NaN, and false stringification while ghosting null/undefined.
    const propRes = evaluateAutoColorLens(
      { source: 'property', psetName: 'Pset_Common', propertyName: 'Score' },
      provider,
    );
    expect(propRes.legend.map((e) => e.name).sort()).toEqual(['0', 'NaN', 'false']);
    expect(propRes.colorMap.get(4)).toBe(GHOST_COLOR);
    expect(propRes.colorMap.get(5)).toBe(GHOST_COLOR);

    // Multi-material: Concrete (3) > Insulation (2), fallback to getMaterialName for id 4, ghost id 5.
    const matRes = evaluateAutoColorLens({ source: 'material' }, provider);
    expect(matRes.legend.map((e) => [e.name, e.count])).toEqual([
      ['Concrete', 3],
      ['Insulation', 2],
      ['FallbackBrick', 1],
    ]);
    expect(matRes.colorMap.get(3)).toEqual(hexToRgba(matRes.legend[0].color, 1));
    expect(matRes.colorMap.get(5)).toBe(GHOST_COLOR);

    // Quantity, model, and group sources.
    expect(evaluateAutoColorLens({ source: 'quantity', psetName: 'Qto_Base', propertyName: 'Area' }, provider).legend[0]?.name).toBe('12.5');
    expect(evaluateAutoColorLens({ source: 'model' }, provider).legend.map((e) => e.name)).toEqual(['Alpha', 'Beta']);
    expect(evaluateAutoColorLens({ source: 'group' }, provider).legend.map((e) => e.name).sort()).toEqual([
      'IfcGroup #13',
      'IfcSystem: HVAC',
      'Zone 1',
    ]);

    // hexToRgba fast path and fallback edge-case parity.
    expect(hexToRgba('#E53935', 1)).toEqual([0xe5 / 255, 0x39 / 255, 0x35 / 255, 1]);
    expect(hexToRgba('1e88e5', 0.3)).toEqual([0x1e / 255, 0x88 / 255, 0xe5 / 255, 0.3]);
    expect(hexToRgba(' #abc ', 0.5)).toEqual([0xaa / 255, 0xbb / 255, 0xcc / 255, 0.5]);
    expect(hexToRgba('#11223380', 1)).toEqual([0x11 / 255, 0x22 / 255, 0x33 / 255, 1]);
    expect(hexToRgba('red', 1)).toEqual([0, 0, 0, 1]);
    expect(hexToRgba('#1234567', 1)).toEqual([0, 0, 0, 1]);
    expect(hexToRgba('##112233', 1)).toEqual([0, 0, 0, 1]);
    expect(uniqueColor(0)).toMatch(/^#[0-9a-f]{6}$/);
    expect(uniqueColor(1)).not.toBe(uniqueColor(0));
  });
});
