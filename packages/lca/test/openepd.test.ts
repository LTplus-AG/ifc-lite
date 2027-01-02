/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  calculate,
  DatasetError,
  isValidityExpired,
  openEpdFilesSource,
  parseOpenEpdFiles,
  type MaterialQuantity,
} from '../src/index.js';

const NOW = new Date('2027-01-02T00:00:00Z');

const concreteEpd = {
  doctype: 'openEPD',
  openepd_version: '0.1',
  id: 'epd-concrete-001',
  name: 'Ready-Mix Concrete C30/37',
  category: { display_name: 'Concrete' },
  manufacturer: { name: 'Example Concrete Works' },
  program_operator: { name: 'IBU e.V.' },
  date_validity_ends: '2029-06-30',
  declared_unit: { qty: 1, unit: 'm3' },
  density: { qty: 2350, unit: 'kg/m3' },
  lcia_method: 'EF 3.1',
  impacts: {
    'gwp-fossil': {
      A1A2A3: { mean: 240, unit: 'kgCO2e' },
      C3: { mean: 12, unit: 'kgCO2e' },
      D: { mean: -5, unit: 'kgCO2e' },
    },
    'gwp-luluc': {
      A1A2A3: { mean: 1.5, unit: 'kgCO2e' },
      C3: { mean: 0.5, unit: 'kgCO2e' },
    },
    'gwp-biogenic': {
      A1A2A3: { mean: -2, unit: 'kgCO2e' },
    },
  },
};

const steelSplitEpd = {
  doctype: 'openEPD',
  id: 'epd-steel-002',
  name: 'Structural Steel Section',
  program_operator: { name: 'EPD International' },
  date_validity_ends: '2025-12-31',
  declared_unit: { qty: 1, unit: 't' },
  density: { qty: 7850, unit: 'kg/m3' },
  impacts: {
    gwp: {
      A1: { mean: 500, unit: 'kgCO2e' },
      A2: { mean: 40, unit: 'kgCO2e' },
      A3: { mean: 60, unit: 'kgCO2e' },
      C4: { mean: 10, unit: 'kgCO2e' },
      D: { mean: -200, unit: 'kgCO2e' },
    },
  },
};

describe('parseOpenEpdFiles & openEpdFilesSource', () => {
  it('imports multiple openEPD files, scales declared units, sums A1+A2+A3, keeps D separate, and records validity & publisher', () => {
    const res = parseOpenEpdFiles(
      [
        { fileName: 'concrete.json', content: JSON.stringify(concreteEpd) },
        { fileName: 'steel.json', content: JSON.stringify(steelSplitEpd) },
      ],
      { now: NOW },
    );

    expect(res.loadedFiles).toBe(2);
    expect(res.loadedEntries).toBe(2);
    expect(res.skippedEntries).toBe(0);
    // Steel EPD expired in 2025 -> warning emitted, entry still loaded so user can see validity date.
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0]).toMatchObject({ fileName: 'steel.json', code: 'expired', severity: 'warning' });

    const ds = res.dataset!;
    expect(ds.source).toBe('openepd');
    const conc = ds.materials.find((m) => m.code === 'epd-concrete-001')!;
    expect(conc.publisher).toBe('IBU e.V.');
    expect(conc.validUntil).toBe('2029-06-30');
    expect(conc.standard).toBe('EN 15804+A2 (EF 3.1)');
    expect(conc.modules?.['A1-A3']?.gwp).toBeCloseTo(241.5);
    expect(conc.modules?.C3?.gwp).toBeCloseTo(12.5);
    expect(conc.modules?.D?.gwp).toBeCloseTo(-5);
    expect(conc.impacts.gwp.total).toBeCloseTo(254);
    expect(conc.biogenicCarbon).toBeCloseTo(-2);

    const steel = ds.materials.find((m) => m.code === 'epd-steel-002')!;
    expect(steel.unit).toBe('kg');
    expect(steel.publisher).toBe('EPD International');
    expect(steel.validUntil).toBe('2025-12-31');
    expect(isValidityExpired(steel.validUntil, NOW)).toBe(true);
    expect(isValidityExpired(conc.validUntil, NOW)).toBe(false);
    // 1 t = 1000 kg -> A1+A2+A3 = (500+40+60)/1000 = 0.60, C4 = 0.01, Total = 0.61 (D = -0.20 separate!)
    expect(steel.modules?.['A1-A3']?.derivedFromSplit).toBe(true);
    expect(steel.modules?.['A1-A3']?.gwp).toBeCloseTo(0.6);
    expect(steel.modules?.C4?.gwp).toBeCloseTo(0.01);
    expect(steel.modules?.D?.gwp).toBeCloseTo(-0.2);
    expect(steel.impacts.gwp.total).toBeCloseTo(0.61);

    const shares: MaterialQuantity[] = [
      { elementId: 1, materialName: 'Concrete', quantities: { m3: 10 } },
      { elementId: 2, materialName: 'Steel', quantities: { m3: 0.1 } }, // 785 kg via 7850 kg/m3
    ];
    const calc = calculate(
      shares,
      ds,
      new Map([['Concrete', { code: conc.code }], ['Steel', { code: steel.code }]]),
    );
    expect(calc.totals.gwp.total).toBeCloseTo(10 * 254 + 785 * 0.61);
    expect(calc.moduleTotals?.D?.total).toBeCloseTo(10 * -5 + 785 * -0.2);
    expect(calc.indicatorTotals?.ubp21).toBeUndefined();
  });

  it('handles array and { epds } bundles, duplicate ids, and gwp-total minus gwp-biogenic fallback', () => {
    const bioFallback = {
      doctype: 'openEPD',
      id: 'epd-wood-003',
      name: 'Cross-Laminated Timber',
      publisher: 'Institut Bauen und Umwelt',
      valid_until: '2028-01-01',
      declared_unit: '1 m3',
      density: '480 kg/m3',
      impacts: {
        'gwp-total': { A1A2A3: -550, C3: 755 },
        'gwp-biogenic': { A1A2A3: -740, C3: 740 },
      },
    };
    const res = parseOpenEpdFiles(
      [
        { fileName: 'bundle.json', content: JSON.stringify({ epds: [bioFallback, bioFallback] }) },
        { fileName: 'wrong.json', content: JSON.stringify({ hello: 'world' }) },
      ],
      { now: NOW },
    );
    expect(res.loadedFiles).toBe(1);
    expect(res.loadedEntries).toBe(1);
    expect(res.skippedEntries).toBe(2);
    expect(res.diagnostics.map((d) => d.code)).toEqual(['duplicate-id', 'not-openepd']);
    const wood = res.dataset!.materials[0];
    expect(wood.modules?.['A1-A3']?.method).toBe('total-biogenic');
    expect(wood.modules?.['A1-A3']?.gwp).toBeCloseTo(190);
    expect(wood.modules?.C3?.gwp).toBeCloseTo(15);
    expect(wood.biogenicCarbon).toBeCloseTo(-740);
    expect(wood.publisher).toBe('Institut Bauen und Umwelt');
    expect(wood.validUntil).toBe('2028-01-01');
  });

  it('reports clear diagnostics for invalid JSON, missing/unsupported units, missing indicators, and incomplete A1-A3', async () => {
    const files = [
      { fileName: 'broken.json', content: '{not json' },
      { fileName: 'no-unit.json', content: JSON.stringify({ doctype: 'openEPD', name: 'No Unit', impacts: { gwp: { A1A2A3: { mean: 10 } } } }) },
      { fileName: 'bad-unit.json', content: JSON.stringify({ doctype: 'openEPD', name: 'Bad Unit', declared_unit: { qty: 1, unit: 'MJ' }, impacts: { gwp: { A1A2A3: { mean: 10 } } } }) },
      { fileName: 'no-gwp.json', content: JSON.stringify({ doctype: 'openEPD', name: 'No GWP', declared_unit: { qty: 1, unit: 'kg' }, impacts: {} }) },
      { fileName: 'partial-a1a2.json', content: JSON.stringify({ doctype: 'openEPD', name: 'Partial', declared_unit: { qty: 1, unit: 'kg' }, impacts: { gwp: { A1: { mean: 1 }, A2: { mean: 2 } } } }) },
    ];
    const res = parseOpenEpdFiles(files, { now: NOW });
    expect(res.dataset).toBeNull();
    expect(res.diagnostics.map((d) => [d.fileName, d.code])).toEqual([
      ['broken.json', 'invalid-json'],
      ['no-unit.json', 'missing-unit'],
      ['bad-unit.json', 'unsupported-unit'],
      ['no-gwp.json', 'missing-indicator'],
      ['partial-a1a2.json', 'missing-modules'],
    ]);
    await expect(openEpdFilesSource(files, { now: NOW }).load()).rejects.toBeInstanceOf(DatasetError);
  });
});
