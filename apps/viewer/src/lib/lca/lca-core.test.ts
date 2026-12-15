/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { materialKey, type Factors, type IndicatorKey, type LcaResult, type LcaRow } from '@ifc-lite/lca';
import { commit, EMPTY_HISTORY, findOverride, redo, undo, withOverride, withoutOverride } from './override-history';
import { parseLocaleNumber } from '@/i18n/intlFormat';
import { useViewerStore } from '@/store';
import { factorText } from './labels';
import type { GeometryResult } from '@ifc-lite/geometry';
import { seedSharedMeshedIds } from '@/lib/object-count';
import * as colours from './impact-colours';

// A namespace import, so with #13657's production reverted the new exports read
// as undefined and fail an assertion instead of the file failing to load.
const { CREDIT_COLOUR, IMPACT_RAMP, impactColours, NOT_ASSESSED_COLOUR, UNQUANTIFIED_COLOUR } = colours;
const opaqueDrawnIds = (...args: Parameters<typeof colours.opaqueDrawnIds>) => {
  assert.equal(typeof colours.opaqueDrawnIds, 'function', 'opaqueDrawnIds is exported');
  return colours.opaqueDrawnIds(...args);
};

const factors = (total: number): Factors => ({ total, production: total, disposal: 0 });
const impacts = (gwp: number) => ({ gwp: factors(gwp), ubp21: factors(0), pe: factors(0), peRenewable: factors(0), peNonRenewable: factors(0) }) as Record<IndicatorKey, Factors>;
const row = (elementId: number, gwp: number | null): LcaRow => ({
  elementId, materialName: 'Beton', code: gwp === null ? null : '01.002', quantity: null,
  impacts: gwp === null ? null : impacts(gwp), ...(gwp === null ? { issue: 'incomplete' as const } : {}),
});
const result = (rows: LcaRow[]): LcaResult => ({ datasetVersion: 'v', rows, byMaterial: [], totals: impacts(0), incompleteRows: 0 });

describe('override history (#13356)', () => {
  it('undoes and redoes whole lists, and a new edit clears redo', () => {
    const a = commit(EMPTY_HISTORY, [{ materialName: 'Stahl', code: '06.001' }]);
    const b = commit(a, withOverride(a.present, { materialName: ' Stahl ', code: '06.002', quantityFactor: 1.4 }));
    assert.deepEqual(b.present, [{ materialName: ' Stahl ', code: '06.002', quantityFactor: 1.4 }]);
    const back = undo(b);
    assert.deepEqual(back.present, a.present);
    assert.deepEqual(redo(back).present, b.present);
    const branched = commit(back, withoutOverride(back.present, 'Stahl'));
    assert.deepEqual(branched.present, []);
    assert.equal(branched.future.length, 0);
    assert.equal(undo(EMPTY_HISTORY), EMPTY_HISTORY);
    assert.equal(redo(EMPTY_HISTORY), EMPTY_HISTORY);
  });

  it('records no step for an edit that leaves the list as it was, in any order', () => {
    const steel = { materialName: 'Stahl', code: '06.002', quantityFactor: 1.4 };
    const glass = { materialName: 'Glas', code: '04.001' };
    const h = commit(EMPTY_HISTORY, [steel, glass]);
    assert.equal(commit(h, [glass, { ...steel, materialName: ' Stahl ' }]), h);
    assert.equal(commit(EMPTY_HISTORY, []), EMPTY_HISTORY);
    assert.notEqual(commit(h, [glass, { ...steel, quantityFactor: undefined }]), h);
    assert.equal(findOverride(h.present, ' Stahl')?.code, '06.002');
  });

  it('keys materials as @ifc-lite/lca does, without importing it at boot', () => {
    const list = [{ materialName: ' Stahl\t', code: '06.002' }];
    for (const name of ['Stahl', ' Stahl ', 'Stahl\n', 'stahl', '\u00a0Stahl']) {
      assert.equal(findOverride(list, name) !== undefined, materialKey(name) === materialKey(' Stahl\t'), JSON.stringify(name));
    }
  });

  it('keeps at most 100 undo steps', () => {
    let h = EMPTY_HISTORY;
    for (let i = 0; i < 120; i++) h = commit(h, [{ materialName: 'M', code: String(i) }]);
    assert.equal(h.past.length, 100);
  });
});

describe('impact colours (#13356)', () => {
  it('sums rows per element, bins positives into quintiles, and greys elements with nothing calculated', () => {
    const rows = [1, 2, 3, 4, 5].map((id) => row(id, id * 10));
    rows.push(row(1, 5), row(6, null), row(7, -3), row(8, 0));
    const { colours, thresholds } = impactColours(result(rows), 'gwp');
    assert.deepEqual(thresholds, [15, 20, 30, 40, 50]);
    assert.deepEqual(colours.get(1), IMPACT_RAMP[0]);
    assert.deepEqual(colours.get(5), IMPACT_RAMP[4]);
    assert.deepEqual(colours.get(6), UNQUANTIFIED_COLOUR);
    assert.deepEqual(colours.get(7), CREDIT_COLOUR);
    assert.deepEqual(colours.get(8), CREDIT_COLOUR);
  });

  it('greys an element with any uncalculated share, whatever the row order', () => {
    const { colours, thresholds } = impactColours(result([row(1, null), row(1, 7), row(2, 7), row(2, null), row(3, 4)]), 'gwp');
    assert.deepEqual(colours.get(1), UNQUANTIFIED_COLOUR);
    assert.deepEqual(colours.get(2), UNQUANTIFIED_COLOUR);
    assert.deepEqual(thresholds, [4, 4, 4, 4, 4]);
  });

  it('greys an element whose sum is not finite, so no bin or threshold is Infinity (Neon r1 on PR4)', () => {
    const { colours, thresholds } = impactColours(result([row(1, Number.MAX_VALUE), row(1, Number.MAX_VALUE), row(2, Number.NaN), row(3, 4)]), 'gwp');
    assert.deepEqual(colours.get(1), UNQUANTIFIED_COLOUR);
    assert.deepEqual(colours.get(2), UNQUANTIFIED_COLOUR);
    assert.ok(thresholds.every(Number.isFinite));
    assert.ok([...colours.values()].every(Boolean));
  });

  it('has no thresholds without a positive total', () => {
    assert.deepEqual(impactColours(result([row(1, null)]), 'gwp').thresholds, []);
  });

  it('paints drawn elements outside the assessment neutral grey, a colour no legend entry has (#13657)', () => {
    const { colours, thresholds } = impactColours(result([row(1, 10), row(2, null), row(3, -1)]), 'gwp', [1, 2, 3, 4, 5]);
    assert.deepEqual([colours.get(1), colours.get(2), colours.get(3)], [IMPACT_RAMP[0], UNQUANTIFIED_COLOUR, CREDIT_COLOUR]);
    assert.deepEqual([colours.get(4), colours.get(5)], [NOT_ASSESSED_COLOUR, NOT_ASSESSED_COLOUR]);
    assert.deepEqual(thresholds, [10, 10, 10, 10, 10]);
    const legend = [...IMPACT_RAMP, CREDIT_COLOUR, UNQUANTIFIED_COLOUR, NOT_ASSESSED_COLOUR].map((c) => c.join());
    assert.equal(new Set(legend).size, legend.length);
  });

  it('leaves see-through elements (glass, spaces) as drawn, in every model (/code-review on f43c371e42)', () => {
    const mesh = (expressId: number, alpha: number) => ({ expressId, color: [1, 1, 1, alpha] });
    const model = (...meshes: ReturnType<typeof mesh>[]) => ({ meshes }) as unknown as GeometryResult;
    // 2 is a window: an opaque frame and a glass pane.
    const ids = [...opaqueDrawnIds([model(mesh(1, 1), mesh(2, 1), mesh(2, 0.3)), null, model(mesh(10, 0.5), mesh(11, 1))])];
    assert.deepEqual(ids.sort((a, b) => a - b), [1, 11]);
    // A reopened snapshot has seeded ids but no meshes to read see-through from.
    const reopened = { meshes: [] } as unknown as GeometryResult;
    seedSharedMeshedIds(reopened, new Set([20, 21]));
    assert.deepEqual([...opaqueDrawnIds([reopened])], []);
    // Its instanced-only elements are opaque, as they are live.
    const reopenedInstanced = { meshes: [], instancedGeometryHashes: new Map([[22, 1n]]) } as unknown as GeometryResult;
    seedSharedMeshedIds(reopenedInstanced, new Set([20, 21, 22]));
    assert.deepEqual([...opaqueDrawnIds([reopenedInstanced])], [22]);
    // A live model drawn only through GPU instancing has no flat meshes but is opaque (Astra on 7d3ae04654).
    const instanced = { meshes: [], instancedGeometryHashes: new Map([[30, 1n], [31, 2n]]) } as unknown as GeometryResult;
    assert.deepEqual([...opaqueDrawnIds([instanced])].sort((a, b) => a - b), [30, 31]);
  });

  it('leaves spaces, zones and openings as drawn, whatever their alpha (Astra on 914b015e34)', () => {
    const typed = (expressId: number, ifcType: string) => ({ expressId, ifcType, color: [1, 1, 1, 1] });
    const types = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcWall', 'IfcSite', 'IFCSITE', 'IfcGeographicElement', 'IfcNotAClass', 'IfcProduct'];
    const model = { meshes: types.map((t, i) => typed(i + 1, t)) } as unknown as GeometryResult;
    // Walls, terrain (on the site or a geographic element), a class the schemas do not know and an unclassed IFCX mesh are painted.
    assert.deepEqual([...opaqueDrawnIds([model])], [5, 6, 7, 8, 9, 10]);
  });
});

describe('what-if factor text (#13356)', () => {
  it('reads back unchanged in every shipped locale', () => {
    for (const locale of ['en', 'de', 'de-CH', 'fr', 'it']) {
      for (const factor of [1, 1.5, 0.25, 1234.5, 1.5e-25]) assert.equal(parseLocaleNumber(locale, factorText(locale, factor)), factor, `${locale} ${factor}`);
    }
  });
});

describe('lcaSlice (#13356)', () => {
  afterEach(() => useViewerStore.setState({ lcaOverrides: EMPTY_HISTORY }));

  it('does not record re-applying the same what-if as an undo step', () => {
    useViewerStore.setState({ lcaOverrides: EMPTY_HISTORY });
    const { setLcaOverride } = useViewerStore.getState();
    setLcaOverride({ materialName: 'Stahl', code: '06.002', quantityFactor: 1.4 });
    setLcaOverride({ materialName: ' Stahl ', code: '06.002', quantityFactor: 1.4 });
    assert.equal(useViewerStore.getState().lcaOverrides.past.length, 1);
    setLcaOverride({ materialName: 'Stahl', code: '06.002' });
    assert.equal(useViewerStore.getState().lcaOverrides.past.length, 2);
  });
});
