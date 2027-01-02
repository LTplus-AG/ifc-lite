/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spreadsheet formula-injection guard (CWE-1236) for `bim.export.csv()`.
 *
 * `docs/guide/extension-authoring.md` points extension authors here as the
 * safe way to build CSV, so the guard has to hold for the values an IFC file
 * can actually carry. Entity names and text properties are author-controlled
 * and survive round-trips, so a malicious or careless model can put anything
 * in a cell.
 *
 * The guard is driven through the public `csv()` rather than the private
 * `escapeCsv`, so these break if the escaping moves or stops being applied to
 * a column.
 */

import { describe, it, expect } from 'vitest';
import { ExportNamespace } from './export.js';
import type { BimBackend } from '../types.js';

/** Backend returning entities with custom name/quantities for CSV tests. */
function testBackend(
  nameOf: (expressId: number) => string,
  quantities: () => Array<{ name: string; quantities: Array<{ name: string; type: number; value: number }> }> = () => [],
): BimBackend {
  return {
    query: {
      entityData: (ref: { expressId: number }) => ({
        expressId: ref.expressId,
        name: nameOf(ref.expressId),
        type: 'IfcWall',
        globalId: `guid-${ref.expressId}`,
        description: '',
        objectType: '',
      }),
      properties: () => [],
      quantities,
    },
    export: { download: () => {} },
  } as unknown as BimBackend;
}

/** Backend returning one entity whose Name is whatever the test supplies. */
function backendWithName(name: string): BimBackend {
  return testBackend(() => name);
}

/** The data row of a one-entity, one-column CSV. */
function nameCell(name: string): string {
  const ns = new ExportNamespace(backendWithName(name));
  const csv = ns.csv([{ expressId: 1 } as never], { columns: ['Name'] });
  return csv.split('\n')[1];
}

describe('ExportNamespace.csv formula-injection guard', () => {
  it("prefixes a bare formula trigger so the cell reads as text", () => {
    for (const trigger of ['=', '+', '-', '@']) {
      expect(nameCell(`${trigger}HYPERLINK(http://evil)`)).toMatch(/^'/);
    }
  });

  // The regression. An anchored regex does not match a trigger sitting behind
  // an invisible character, but a spreadsheet still evaluates the cell, so
  // `\uFEFF=HYPERLINK(...)` used to be exported unguarded. Raised on PR #1944.
  it('prefixes a trigger hidden behind an invisible character (#1944)', () => {
    const hidden = [
      ['BOM', '\u{FEFF}'],
      ['zero-width space', '\u{200B}'],
      ['left-to-right mark', '\u{200E}'],
      ['right-to-left override', '\u{202E}'],
      ['non-breaking space', '\u{00A0}'],
    ] as const;

    for (const [label, prefix] of hidden) {
      const cell = nameCell(`${prefix}=HYPERLINK(http://evil)`);
      expect(cell.startsWith("'"), `${label} prefix must still be guarded`).toBe(true);
    }
  });

  // A leading tab or CR is itself a trigger. Matching "invisible characters
  // then a trigger" must not swallow them: treating tab as skippable
  // whitespace would un-guard "\thello", which the guard has always caught.
  it('still guards a leading tab or carriage return on its own', () => {
    expect(nameCell('\thello')).toMatch(/^"?'/);
    expect(nameCell('\rhello')).toMatch(/^"?'/);
  });

  it('leaves ordinary values alone, including invisible characters before text', () => {
    expect(nameCell('Wall-001')).toBe('Wall-001');
    expect(nameCell('\u{FEFF}Wall-001')).toBe('\u{FEFF}Wall-001');
    expect(nameCell(' Wall-001')).toBe(' Wall-001');
  });
});

describe('ExportNamespace.csv host-side targetUnits & onWarnings (#15257)', () => {
  it('converts quantities, preserves readable 0, converts opening fallback, separates mass units, omits unreadable with warning', () => {
    const warnings: string[] = [];
    const ns = new ExportNamespace({
      model: {
        units: (modelId?: string) => (modelId === 'm-ft'
          ? {
            length: { symbol: 'ft', siScale: 0.3048 },
            area: { symbol: 'ft²', siScale: 0.09290304 },
            volume: { symbol: 'ft³', siScale: 0.028316846592 },
          }
          : {
            length: { symbol: 'm', siScale: 1 },
            area: { symbol: 'm²', siScale: 1 },
            volume: { symbol: 'm³', siScale: 1 },
          }),
      },
      query: {
        entityData: (ref: { modelId: string; expressId: number }) => ({
          expressId: ref.expressId,
          name: ref.expressId === 1 ? 'W-metric' : ref.expressId === 2 ? 'W-zero' : ref.expressId === 3 ? 'W-bad' : 'D-attr',
          type: ref.expressId === 4 ? 'IfcDoor' : 'IfcWall',
          globalId: `guid-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [{ name: 'Pset_Custom', properties: [{ name: 'Load (kN)', type: 0, value: '=SUM(A1:A2)' }] }],
        quantities: (ref: { modelId: string; expressId: number }) => {
          if (ref.expressId === 1) {
            return [{
              name: 'Qto_WallBaseQuantities',
              quantities: [
                { name: 'GrossSideArea', type: 1, value: 12, explicitUnit: 'm²', explicitUnitSiScale: 1 },
                { name: 'GrossWeight', type: 4, value: 1, explicitUnit: 'kg', explicitUnitSiScale: 1 },
              ],
            }];
          }
          if (ref.expressId === 2) {
            return [{
              name: 'Qto_WallBaseQuantities',
              quantities: [
                { name: 'GrossSideArea', type: 1, value: 0 },
                { name: 'GrossWeight', type: 4, value: 1000, explicitUnit: 'g', explicitUnitSiScale: 0.001 },
              ],
            }];
          }
          if (ref.expressId === 3) {
            return [{
              name: 'Qto_WallBaseQuantities',
              quantities: [
                { name: 'GrossSideArea', type: 1, value: 50, explicitUnitUnresolved: true as const },
                { name: 'GrossWeight', type: 4, value: 5, explicitUnitUnresolved: true as const },
              ],
            }];
          }
          return [];
        },
        attributes: (ref: { expressId: number }) => (ref.expressId === 4 ? [{ name: 'OverallWidth', value: 0.9144 }] : []),
      },
      export: { download: () => {} },
    } as unknown as BimBackend);

    const refs = [
      { modelId: 'm-ft', expressId: 1 },
      { modelId: 'm-ft', expressId: 2 },
      { modelId: 'm-ft', expressId: 3 },
      { modelId: 'm-m', expressId: 4 },
    ];
    const csv = ns.csv(refs, {
      columns: [
        'Name',
        'Pset_Custom.Load (kN)',
        'Qto_WallBaseQuantities.GrossSideArea (ft²)',
        'Qto_WallBaseQuantities.GrossWeight (kg)',
        'Qto_WallBaseQuantities.GrossWeight (g)',
        'Qto_DoorBaseQuantities.Width (ft)',
      ],
      targetUnits: {
        length: { symbol: 'ft', siScale: 0.3048 },
        area: { symbol: 'ft²', siScale: 0.09290304 },
        volume: { symbol: 'ft³', siScale: 0.028316846592 },
      },
      onWarnings: (w) => warnings.push(...w),
    });

    const lines = csv.split('\n');
    expect(lines[0]).toBe('Name,Pset_Custom.Load (kN),Qto_WallBaseQuantities.GrossSideArea (ft²),Qto_WallBaseQuantities.GrossWeight (kg),Qto_WallBaseQuantities.GrossWeight (g),Qto_DoorBaseQuantities.Width (ft)');
    expect(lines[1]).toBe("W-metric,'=SUM(A1:A2),129.166925001,1,,");
    expect(lines[2]).toBe("W-zero,'=SUM(A1:A2),0,,1000,");
    expect(lines[3]).toBe("W-bad,'=SUM(A1:A2),,,,");
    expect(lines[4]).toBe("D-attr,'=SUM(A1:A2),,,,3");
    // W-bad's GrossWeight is inspected by both (kg) and (g) columns, but counted only once (2 total omitted: GrossSideArea + GrossWeight).
    expect(warnings).toEqual(['CSV export omitted 2 quantity values with an unreadable unit.']);
  });

  it('omits mixed units in unsuffixed weight/count columns with a warning, keeps uniform unsuffixed units, and avoids false cross-column warnings (A3 Findings 1-2)', () => {
    const targetUnits = {
      length: { symbol: 'm', siScale: 1 },
      area: { symbol: 'm²', siScale: 1 },
      volume: { symbol: 'm³', siScale: 1 },
    };
    const backend = {
      model: {
        units: (modelId?: string) => (modelId === 'm-ell'
          ? { length: { unresolved: true as const }, area: { unresolved: true as const }, volume: { unresolved: true as const } }
          : { length: { symbol: 'm', siScale: 1 }, area: { symbol: 'm²', siScale: 1 }, volume: { symbol: 'm³', siScale: 1 } }),
      },
      query: {
        entityData: (ref: { modelId: string; expressId: number }) => ({
          expressId: ref.expressId,
          name: ref.expressId === 1 ? 'W-kg' : ref.expressId === 2 ? 'W-t' : ref.expressId === 3 ? 'W-ell' : 'D-both',
          type: ref.expressId === 4 ? 'IfcDoor' : 'IfcWall',
          globalId: `guid-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [{ name: 'Pset_Custom', properties: [{ name: 'Load (kN)', type: 0, value: 12.5 }] }],
        quantities: (ref: { expressId: number }) => {
          if (ref.expressId === 1) {
            return [{
              name: 'Qto_X',
              quantities: [
                { name: 'GrossWeight', type: 4, value: 500, explicitUnit: 'kg', explicitUnitSiScale: 1 },
                { name: 'Val', type: 4, value: 50, explicitUnit: 'kg', explicitUnitSiScale: 1 },
              ],
            }];
          }
          if (ref.expressId === 2) {
            return [{
              name: 'Qto_X',
              quantities: [
                { name: 'GrossWeight', type: 4, value: 0.5, explicitUnit: 't', explicitUnitSiScale: 1000 },
              ],
            }];
          }
          if (ref.expressId === 3) {
            return [{
              name: 'Qto_X',
              quantities: [
                { name: 'Val', type: 1, value: 24 },
              ],
            }];
          }
          return [{
            name: 'Qto_DoorBaseQuantities',
            quantities: [{ name: 'Width', type: 0, value: 900 }],
          }];
        },
        attributes: (ref: { expressId: number }) => (ref.expressId === 4 ? [{ name: 'OverallWidth', value: 900 }] : []),
      },
      export: { download: () => {} },
    } as unknown as BimBackend;
    const ns = new ExportNamespace(backend);

    // Case B9: unsuffixed GrossWeight across kg (500) + t (0.5) blanks both cells and warns.
    const mixedWarnings: string[] = [];
    const mixedCsv = ns.csv(
      [{ modelId: 'm-ok', expressId: 1 }, { modelId: 'm-ok', expressId: 2 }],
      { columns: ['Name', 'Qto_X.GrossWeight'], targetUnits, onWarnings: (w) => mixedWarnings.push(...w) },
    );
    expect(mixedCsv).toBe(['Name,Qto_X.GrossWeight', 'W-kg,', 'W-t,'].join('\n'));
    expect(mixedWarnings).toEqual([
      'CSV export omitted 2 quantity values in mixed units (add a unit suffix to the column header to keep them separate).',
    ]);

    // Uniform unsuffixed GrossWeight (all kg) emits values with zero warnings.
    const uniformWarnings: string[] = [];
    const uniformCsv = ns.csv(
      [{ modelId: 'm-ok', expressId: 1 }],
      { columns: ['Name', 'Qto_X.GrossWeight'], targetUnits, onWarnings: (w) => uniformWarnings.push(...w) },
    );
    expect(uniformCsv).toBe(['Name,Qto_X.GrossWeight', 'W-kg,500'].join('\n'));
    expect(uniformWarnings).toEqual([]);

    // Case C4 (only kg column requested): Model A's unreadable Area does NOT trigger a warning on a (kg) column.
    const kgOnlyWarnings: string[] = [];
    const kgOnlyCsv = ns.csv(
      [{ modelId: 'm-ell', expressId: 3 }, { modelId: 'm-ok', expressId: 1 }],
      { columns: ['Name', 'Qto_X.Val (kg)', 'Pset_Custom.Load (kN)'], targetUnits, onWarnings: (w) => kgOnlyWarnings.push(...w) },
    );
    expect(kgOnlyCsv).toBe(['Name,Qto_X.Val (kg),Pset_Custom.Load (kN)', 'W-ell,,12.5', 'W-kg,50,12.5'].join('\n'));
    expect(kgOnlyWarnings).toEqual([]);

    // Case C4 (both kg and m² columns): unreadable Area is counted once (1, not 2).
    const bothWarnings: string[] = [];
    const bothCsv = ns.csv(
      [{ modelId: 'm-ell', expressId: 3 }, { modelId: 'm-ok', expressId: 1 }],
      { columns: ['Name', 'Qto_X.Val (kg)', 'Qto_X.Val (m²)'], targetUnits, onWarnings: (w) => bothWarnings.push(...w) },
    );
    expect(bothCsv).toBe(['Name,Qto_X.Val (kg),Qto_X.Val (m²)', 'W-ell,,', 'W-kg,50,'].join('\n'));
    expect(bothWarnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

    // Case A10: Door with BOTH unreadable Qto Width AND OverallWidth in ELL model omits once (not twice).
    const doorWarnings: string[] = [];
    const doorCsv = ns.csv(
      [{ modelId: 'm-ell', expressId: 4 }],
      { columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)'], targetUnits, onWarnings: (w) => doorWarnings.push(...w) },
    );
    expect(doorCsv).toBe(['Name,Qto_DoorBaseQuantities.Width (m)', 'D-both,'].join('\n'));
    expect(doorWarnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
  });

  it('handles dotted set names, parenthesized unit symbols, same-symbol differing scales, scaleless explicit units, text opening dimensions, and Count/Weight/Number separation (ASTRA 2 Points 3-5)', () => {
    const targetUs = {
      length: { symbol: 'ft (US)', siScale: 1200 / 3937 },
      area: { symbol: 'ft (US)²', siScale: (1200 / 3937) ** 2 },
      volume: { symbol: 'ft (US)³', siScale: (1200 / 3937) ** 3 },
    };
    const targetSi = {
      length: { symbol: 'm', siScale: 1 },
      area: { symbol: 'm²', siScale: 1 },
      volume: { symbol: 'm³', siScale: 1 },
    };

    const backend = {
      model: {
        units: (modelId?: string) => (modelId === 'm-mm'
          ? {
            length: { symbol: 'mm', siScale: 0.001 },
            area: { symbol: 'mm²', siScale: 1e-6 },
            volume: { symbol: 'mm³', siScale: 1e-9 },
          }
          : {
            length: { symbol: 'm', siScale: 1 },
            area: { symbol: 'm²', siScale: 1 },
            volume: { symbol: 'm³', siScale: 1 },
          }),
      },
      query: {
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: `E${ref.expressId}`,
          type: ref.expressId === 4 || ref.expressId === 5 ? 'IfcDoor' : 'IfcWall',
          globalId: `guid-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: (ref: { expressId: number }) => (ref.expressId === 1
          ? [{ name: 'Pset_Vendor.v1', properties: [{ name: 'Load (kN)', type: 0, value: 12.5 }] }]
          : []),
        quantities: (ref: { expressId: number }) => {
          if (ref.expressId === 1) {
            return [{
              name: 'Qto_Vendor.v1',
              quantities: [
                { name: 'GrossArea', type: 1, value: 10 },
                { name: 'GrossWeight', type: 4, value: 1, explicitUnit: 'ton', explicitUnitSiScale: 907.18474 },
              ],
            }];
          }
          if (ref.expressId === 2) {
            return [{
              name: 'Qto_Vendor.v1',
              quantities: [
                { name: 'GrossWeight', type: 4, value: 1, explicitUnit: 'ton', explicitUnitSiScale: 1000 },
              ],
            }];
          }
          if (ref.expressId === 3) {
            // explicitUnit 'mm' WITHOUT explicitUnitSiScale in a metre project must be refused (never 900 m).
            return [{
              name: 'Qto_WallBaseQuantities',
              quantities: [{ name: 'Length', type: 0, value: 900, explicitUnit: 'mm' }],
            }];
          }
          if (ref.expressId === 6) {
            return [{ name: 'Qto_X', quantities: [{ name: 'Val', type: 3, value: 5 }] }];
          }
          if (ref.expressId === 7) {
            return [{ name: 'Qto_X', quantities: [{ name: 'Val', type: 4, value: 10, explicitUnit: 'kg', explicitUnitSiScale: 1 }] }];
          }
          if (ref.expressId === 8) {
            return [{ name: 'Qto_X', quantities: [{ name: 'Val', type: 6, value: 7 }] }];
          }
          return [];
        },
        attributes: (ref: { expressId: number }) => {
          if (ref.expressId === 4) return [{ name: 'OverallWidth', value: '900' }];
          if (ref.expressId === 5) return [{ name: 'OverallWidth', value: 1200 / 3937 }];
          return [];
        },
      },
      export: { download: () => {} },
    } as unknown as BimBackend;
    const ns = new ExportNamespace(backend);

    // Point 5: dotted set name `Qto_Vendor.v1` / `Pset_Vendor.v1` and parenthesized symbol `ft (US)`.
    const usWarnings: string[] = [];
    const usCsv = ns.csv(
      [{ modelId: 'm-m', expressId: 1 }, { modelId: 'm-m', expressId: 5 }],
      {
        columns: ['Name', 'Pset_Vendor.v1.Load (kN)', 'Qto_Vendor.v1.GrossArea (ft (US)²)', 'Qto_DoorBaseQuantities.Width (ft (US))'],
        targetUnits: targetUs,
        onWarnings: (w) => usWarnings.push(...w),
      },
    );
    const usLines = usCsv.split('\n');
    expect(usLines[1].split(',')[1]).toBe('12.5');
    expect(Number(usLines[1].split(',')[2])).toBeCloseTo(10 / ((1200 / 3937) ** 2), 6);
    expect(usLines[2]).toBe('E5,,,1');
    expect(usWarnings).toEqual([]);

    // Point 3a: two units both called "ton" with different SI scales (907.18474 kg vs 1000 kg) under `(ton)` -> blanked + mixed warning.
    const tonWarnings: string[] = [];
    const tonCsv = ns.csv(
      [{ modelId: 'm-m', expressId: 1 }, { modelId: 'm-m', expressId: 2 }],
      { columns: ['Name', 'Qto_Vendor.v1.GrossWeight (ton)'], targetUnits: targetSi, onWarnings: (w) => tonWarnings.push(...w) },
    );
    expect(tonCsv).toBe(['Name,Qto_Vendor.v1.GrossWeight (ton)', 'E1,', 'E2,'].join('\n'));
    expect(tonWarnings).toEqual([
      'CSV export omitted 2 quantity values in mixed units (add a unit suffix to the column header to keep them separate).',
    ]);

    // Point 3b: explicitUnit 'mm' without explicitUnitSiScale in a metre project -> blank + unreadable warning (never 900 m).
    const scalelessWarnings: string[] = [];
    const scalelessCsv = ns.csv(
      [{ modelId: 'm-m', expressId: 3 }],
      { columns: ['Name', 'Qto_WallBaseQuantities.Length (m)'], targetUnits: targetSi, onWarnings: (w) => scalelessWarnings.push(...w) },
    );
    expect(scalelessCsv).toBe(['Name,Qto_WallBaseQuantities.Length (m)', 'E3,'].join('\n'));
    expect(scalelessWarnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

    // Point 4: text OverallWidth '900' in mm model targeting m -> refused (blank + warning, never '900').
    const textDimWarnings: string[] = [];
    const textDimCsv = ns.csv(
      [{ modelId: 'm-mm', expressId: 4 }],
      { columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)'], targetUnits: targetSi, onWarnings: (w) => textDimWarnings.push(...w) },
    );
    expect(textDimCsv).toBe(['Name,Qto_DoorBaseQuantities.Width (m)', 'E4,'].join('\n'));
    expect(textDimWarnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

    // Small point: Count (bare) + Weight (kg) when BOTH `Qto_X.Val` and `Qto_X.Val (kg)` exist do not erase each other.
    const pairWarnings: string[] = [];
    const pairCsv = ns.csv(
      [{ modelId: 'm-m', expressId: 6 }, { modelId: 'm-m', expressId: 7 }],
      { columns: ['Name', 'Qto_X.Val', 'Qto_X.Val (kg)'], targetUnits: targetSi, onWarnings: (w) => pairWarnings.push(...w) },
    );
    expect(pairCsv).toBe(['Name,Qto_X.Val,Qto_X.Val (kg)', 'E6,5,', 'E7,,10'].join('\n'));
    expect(pairWarnings).toEqual([]);

    // Small point: Count (type 3) and Number (type 6) do not share key `'|'` in a bare column -> blanked + mixed warning.
    const kindWarnings: string[] = [];
    const kindCsv = ns.csv(
      [{ modelId: 'm-m', expressId: 6 }, { modelId: 'm-m', expressId: 8 }],
      { columns: ['Name', 'Qto_X.Val'], targetUnits: targetSi, onWarnings: (w) => kindWarnings.push(...w) },
    );
    expect(kindCsv).toBe(['Name,Qto_X.Val', 'E6,', 'E8,'].join('\n'));
    expect(kindWarnings).toEqual([
      'CSV export omitted 2 quantity values in mixed units (add a unit suffix to the column header to keep them separate).',
    ]);
  });

  it('plans quantityColumns on the host: disambiguates colliding scales, keeps all-zero & opening-only columns, validates maxColumns with truncation warnings, and uses entityUnits when present (#15257)', () => {
    const targetSi = {
      length: { symbol: 'm', siScale: 1 },
      area: { symbol: 'm²', siScale: 1 },
      volume: { symbol: 'm³', siScale: 1 },
    };

    const backend = {
      model: {
        units: () => ({
          length: { unresolved: true as const },
          area: { unresolved: true as const },
          volume: { unresolved: true as const },
        }),
      },
      query: {
        entityUnits: (ref: { expressId: number }) => (ref.expressId === 3
          ? {
            length: { symbol: 'mm', siScale: 0.001 },
            area: { symbol: 'mm²', siScale: 1e-6 },
            volume: { symbol: 'mm³', siScale: 1e-9 },
          }
          : {
            length: { symbol: 'm', siScale: 1 },
            area: { symbol: 'm²', siScale: 1 },
            volume: { symbol: 'm³', siScale: 1 },
          }),
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: `E${ref.expressId}`,
          type: ref.expressId === 3 ? 'IfcDoor' : ref.expressId === 4 ? 'IfcWindow' : 'IfcWall',
          globalId: `guid-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [],
        quantities: (ref: { expressId: number }) => {
          if (ref.expressId === 1) {
            return [{
              name: 'Qto_Vendor.v1',
              quantities: [
                { name: 'GrossWeight', type: 4, value: 1, explicitUnit: 'ton', explicitUnitSiScale: 907.18474 },
                { name: 'NetVolume', type: 2, value: 0 },
                { name: 'Val', type: 3, value: 5 },
              ],
            }];
          }
          if (ref.expressId === 2) {
            return [{
              name: 'Qto_Vendor.v1',
              quantities: [
                { name: 'GrossWeight', type: 4, value: 1, explicitUnit: 'ton', explicitUnitSiScale: 1000 },
                { name: 'NetVolume', type: 2, value: 0 },
                { name: 'Val', type: 6, value: 7 },
              ],
            }];
          }
          return [];
        },
        attributes: (ref: { expressId: number }) => {
          if (ref.expressId === 3) return [{ name: 'OverallWidth', value: 900 }, { name: 'OverallHeight', value: 2100 }];
          if (ref.expressId === 4) return [{ name: 'OverallWidth', value: 1.2 }, { name: 'OverallHeight', value: 1.4 }];
          return [];
        },
      },
      export: { download: () => {} },
    } as unknown as BimBackend;
    const ns = new ExportNamespace(backend);

    // Validation checks: quantityColumns requires targetUnits; maxColumns must be a finite non-negative integer.
    expect(() => ns.csv([], { columns: ['Name'], quantityColumns: {} })).toThrow(/requires targetUnits/);
    for (const badMax of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => ns.csv([], { columns: ['Name'], targetUnits: targetSi, quantityColumns: { maxColumns: badMax } })).toThrow(RangeError);
    }

    // Full host plan: disambiguated ton scales, all-zero NetVolume kept, Count/Number disambiguated, opening-only Door/Window kept via entityUnits.
    const warnings: string[] = [];
    const csv = ns.csv(
      [1, 2, 3, 4].map((expressId) => ({ modelId: 'm1', expressId })),
      {
        columns: ['Name'],
        targetUnits: targetSi,
        quantityColumns: { includeOpeningDimensions: true },
        onWarnings: (w) => warnings.push(...w),
      },
    );
    expect(warnings).toEqual([]);
    const lines = csv.split('\n');
    expect(lines[0]).toBe([
      'Name',
      'Qto_DoorBaseQuantities.Height (m)',
      'Qto_DoorBaseQuantities.Width (m)',
      '"Qto_Vendor.v1.GrossWeight (ton, 1000 kg)"',
      '"Qto_Vendor.v1.GrossWeight (ton, 907.18474 kg)"',
      'Qto_Vendor.v1.NetVolume (m³)',
      'Qto_Vendor.v1.Val (count)',
      'Qto_Vendor.v1.Val (number)',
      'Qto_WindowBaseQuantities.Height (m)',
      'Qto_WindowBaseQuantities.Width (m)',
    ].join(','));
    expect(lines[1]).toBe('E1,,,,1,0,5,,,');
    expect(lines[2]).toBe('E2,,,1,,0,,7,,');
    expect(lines[3]).toBe('E3,2.1,0.9,,,,,,,');
    expect(lines[4]).toBe('E4,,,,,,,,1.4,1.2');

    // maxColumns truncation warns and names every cut-off column.
    const truncWarnings: string[] = [];
    const truncCsv = ns.csv(
      [1, 2].map((expressId) => ({ modelId: 'm1', expressId })),
      {
        columns: ['Name'],
        targetUnits: targetSi,
        quantityColumns: { maxColumns: 2 },
        onWarnings: (w) => truncWarnings.push(...w),
      },
    );
    expect(truncCsv.split('\n')[0]).toBe('Name,"Qto_Vendor.v1.GrossWeight (ton, 1000 kg)","Qto_Vendor.v1.GrossWeight (ton, 907.18474 kg)"');
    expect(truncWarnings).toEqual([
      'CSV export truncated 3 quantity columns due to maxColumns (2): Qto_Vendor.v1.NetVolume (m³), Qto_Vendor.v1.Val (count), Qto_Vendor.v1.Val (number).',
    ]);

    // ASTRA 2 Finding 3: explicitly requesting a disambiguated planned header alongside quantityColumns binds that slot to the structured plan.
    const boundWarnings: string[] = [];
    const boundCsv = ns.csv(
      [1, 2].map((expressId) => ({ modelId: 'm1', expressId })),
      {
        columns: ['Name', 'Qto_Vendor.v1.GrossWeight (ton, 1000 kg)'],
        targetUnits: targetSi,
        quantityColumns: {},
        onWarnings: (w) => boundWarnings.push(...w),
      },
    );
    expect(boundWarnings).toEqual([]);
    const boundLines = boundCsv.split('\n');
    expect(boundLines[0]).toBe([
      'Name',
      '"Qto_Vendor.v1.GrossWeight (ton, 1000 kg)"',
      '"Qto_Vendor.v1.GrossWeight (ton, 907.18474 kg)"',
      'Qto_Vendor.v1.NetVolume (m³)',
      'Qto_Vendor.v1.Val (count)',
      'Qto_Vendor.v1.Val (number)',
    ].join(','));
    expect(boundLines[1]).toBe('E1,,1,0,5,');
    expect(boundLines[2]).toBe('E2,1,,0,,7');

    // ASTRA 2 Finding 2: dotted `(Qto_A.B, Width)` vs `(Qto_A, B.Width)` preserve distinct headers through final assignment.
    const dotNs = new ExportNamespace({
      model: { units: () => targetSi },
      query: {
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: `D${ref.expressId}`,
          type: 'IfcWall',
          globalId: `g-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [],
        quantities: (ref: { expressId: number }) => (ref.expressId === 1
          ? [{ name: 'Qto_A.B', quantities: [{ name: 'Width', type: 0, value: 2 }] }]
          : [{ name: 'Qto_A', quantities: [{ name: 'B.Width', type: 0, value: 3 }] }]),
        attributes: () => [],
      },
      export: { download: () => {} },
    } as unknown as BimBackend);
    const dotCsv = dotNs.csv(
      [{ modelId: 'm1', expressId: 1 }, { modelId: 'm1', expressId: 2 }],
      { columns: ['Name'], targetUnits: targetSi, quantityColumns: {} },
    );
    expect(dotCsv).toBe([
      'Name,[Qto_A.B].Width (m),[Qto_A].B.Width (m)',
      'D1,2,',
      'D2,,3',
    ].join('\n'));

    // ASTRA 2 R3: explicit opening column bound to a planned slot preserves its OverallWidth fallback & warning even when includeOpeningDimensions is false.
    const openBoundWarnings: string[] = [];
    const openBoundNs = new ExportNamespace({
      model: {
        units: (id?: string) => (id === 'm-ell'
          ? { length: { unresolved: true as const }, area: { unresolved: true as const }, volume: { unresolved: true as const } }
          : { length: { symbol: 'mm', siScale: 0.001 }, area: { symbol: 'mm²', siScale: 1e-6 }, volume: { symbol: 'mm³', siScale: 1e-9 } }),
      },
      query: {
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: `Door${ref.expressId}`,
          type: 'IfcDoor',
          globalId: `g-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [],
        quantities: (ref: { expressId: number }) => (ref.expressId === 2
          ? [{ name: 'Qto_DoorBaseQuantities', quantities: [{ name: 'Width', type: 0, value: 1000 }] }]
          : []),
        attributes: (ref: { expressId: number }) => (ref.expressId === 1 || ref.expressId === 3
          ? [{ name: 'OverallWidth', value: 900 }]
          : []),
      },
      export: { download: () => {} },
    } as unknown as BimBackend);
    const openBoundCsv = openBoundNs.csv(
      [{ modelId: 'm-mm', expressId: 1 }, { modelId: 'm-mm', expressId: 2 }, { modelId: 'm-ell', expressId: 3 }],
      {
        columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)'],
        targetUnits: targetSi,
        quantityColumns: {},
        onWarnings: (w) => openBoundWarnings.push(...w),
      },
    );
    expect(openBoundCsv).toBe([
      'Name,Qto_DoorBaseQuantities.Width (m)',
      'Door1,0.9',
      'Door2,1',
      'Door3,',
    ].join('\n'));
    expect(openBoundWarnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

    // READER D Finding 2: explicit opening column + includeOpeningDimensions: true counts unreadable OverallWidth ONCE (not twice).
    const dedupOpenWarnings: string[] = [];
    const dedupOpenCsv = openBoundNs.csv(
      [{ modelId: 'm-ell', expressId: 3 }],
      {
        columns: ['Name', 'Qto_DoorBaseQuantities.Width'],
        targetUnits: targetSi,
        quantityColumns: { includeOpeningDimensions: true },
        onWarnings: (w) => dedupOpenWarnings.push(...w),
      },
    );
    expect(dedupOpenCsv).toBe(['Name,Qto_DoorBaseQuantities.Width', 'Door3,'].join('\n'));
    expect(dedupOpenWarnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

    // READER D Finding 1: IFC2X3 BaseQuantities fallback for explicit Qto_*BaseQuantities, exact Qto_ precedence, and no duplicate opening column under includeOpeningDimensions.
    const ifc2x3Ns = new ExportNamespace({
      model: {
        units: () => ({ length: { symbol: 'mm', siScale: 0.001 }, area: { symbol: 'mm²', siScale: 1e-6 }, volume: { symbol: 'mm³', siScale: 1e-9 } }),
      },
      query: {
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: ref.expressId === 1 ? 'D2x3' : ref.expressId === 2 ? 'W2x3' : 'DBoth',
          type: ref.expressId === 2 ? 'IfcWall' : 'IfcDoor',
          globalId: `g-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [],
        quantities: (ref: { expressId: number }) => {
          if (ref.expressId === 1) {
            return [{
              name: 'BaseQuantities',
              quantities: [
                { name: 'Width', type: 0, value: 900 },
                { name: 'GrossWeight', type: 4, value: 10, explicitUnit: 'kg', explicitUnitSiScale: 1 },
              ],
            }];
          }
          if (ref.expressId === 2) {
            return [{ name: 'BaseQuantities', quantities: [{ name: 'Length', type: 0, value: 5000 }] }];
          }
          return [
            { name: 'BaseQuantities', quantities: [{ name: 'Width', type: 0, value: 900 }] },
            { name: 'Qto_DoorBaseQuantities', quantities: [{ name: 'Width', type: 0, value: 800 }] },
          ];
        },
        attributes: (ref: { expressId: number }) => (ref.expressId === 1 ? [{ name: 'OverallWidth', value: 1000 }] : []),
      },
      export: { download: () => {} },
    } as unknown as BimBackend);

    const explicit2x3Warnings: string[] = [];
    const explicit2x3Csv = ifc2x3Ns.csv(
      [{ modelId: 'm1', expressId: 1 }, { modelId: 'm1', expressId: 2 }, { modelId: 'm1', expressId: 3 }],
      {
        columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)', 'Qto_DoorBaseQuantities.GrossWeight (kg)', 'Qto_WallBaseQuantities.Length (m)'],
        targetUnits: targetSi,
        onWarnings: (w) => explicit2x3Warnings.push(...w),
      },
    );
    expect(explicit2x3Warnings).toEqual([]);
    expect(explicit2x3Csv).toBe([
      'Name,Qto_DoorBaseQuantities.Width (m),Qto_DoorBaseQuantities.GrossWeight (kg),Qto_WallBaseQuantities.Length (m)',
      'D2x3,0.9,10,',
      'W2x3,,,5',
      'DBoth,0.8,,',
    ].join('\n'));

    // Planned columns with includeOpeningDimensions: true must NOT synthesize a second Qto_DoorBaseQuantities.Width (1 m) beside BaseQuantities.Width (0.9 m).
    const planned2x3Csv = ifc2x3Ns.csv(
      [{ modelId: 'm1', expressId: 1 }],
      {
        columns: ['Name'],
        targetUnits: targetSi,
        quantityColumns: { includeOpeningDimensions: true },
      },
    );
    expect(planned2x3Csv).toBe([
      'Name,BaseQuantities.GrossWeight (kg),BaseQuantities.Width (m)',
      'D2x3,10,0.9',
    ].join('\n'));

    // ASTRA 1 Finding 1: IFC2X3 BaseQuantities fallback is gated by entity class (including StandardCase) for both explicit and bound planned slots.
    const classGateNs = new ExportNamespace({
      model: {
        units: () => ({ length: { symbol: 'mm', siScale: 0.001 }, area: { symbol: 'mm²', siScale: 1e-6 }, volume: { symbol: 'mm³', siScale: 1e-9 } }),
      },
      query: {
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: ref.expressId === 1 ? 'D-std' : ref.expressId === 2 ? 'Win-qto' : 'W-both',
          type: ref.expressId === 1 ? 'IfcDoorStandardCase' : ref.expressId === 2 ? 'IfcWindow' : 'IfcWallStandardCase',
          globalId: `g-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [],
        quantities: (ref: { expressId: number }) => {
          if (ref.expressId === 1) return [{ name: 'BaseQuantities', quantities: [{ name: 'Width', type: 0, value: 900 }] }];
          if (ref.expressId === 2) return [{ name: 'Qto_WindowBaseQuantities', quantities: [{ name: 'Width', type: 0, value: 1200 }] }];
          return [
            { name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossWeight', type: 4, value: 1, explicitUnit: 't', explicitUnitSiScale: 1000 }] },
            { name: 'BaseQuantities', quantities: [{ name: 'GrossWeight', type: 4, value: 800, explicitUnit: 'kg', explicitUnitSiScale: 1 }] },
          ];
        },
        attributes: (ref: { expressId: number }) => (ref.expressId === 1 ? [{ name: 'OverallWidth', value: 1000 }] : []),
      },
      export: { download: () => {} },
    } as unknown as BimBackend);

    // Door (IfcDoorStandardCase) with BaseQuantities.Width=900 fills ONLY Qto_DoorBaseQuantities.Width (m), NOT Qto_WindowBaseQuantities.Width (m) (both standalone & when bound by Win-qto).
    for (const qtyOpts of [undefined, {}] as const) {
      const csv = classGateNs.csv(
        [{ modelId: 'm1', expressId: 1 }, { modelId: 'm1', expressId: 2 }],
        {
          columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)', 'Qto_WindowBaseQuantities.Width (m)'],
          targetUnits: targetSi,
          ...(qtyOpts ? { quantityColumns: qtyOpts } : {}),
        },
      );
      const lines = csv.split('\n');
      expect(lines[1].split(',').slice(0, 3)).toEqual(['D-std', '0.9', '']);
      expect(lines[2].split(',').slice(0, 3)).toEqual(['Win-qto', '', '1.2']);
    }

    // ASTRA 1 Finding 2a (both column orders): bare + (m) Qto_DoorBaseQuantities.Width on 900 mm door with OverallWidth=1000 must NOT emit 1 from OverallWidth in the bare slot.
    expect(classGateNs.csv(
      [{ modelId: 'm1', expressId: 1 }],
      { columns: ['Name', 'Qto_DoorBaseQuantities.Width', 'Qto_DoorBaseQuantities.Width (m)'], targetUnits: targetSi },
    )).toBe([
      'Name,Qto_DoorBaseQuantities.Width,Qto_DoorBaseQuantities.Width (m)',
      'D-std,,0.9',
    ].join('\n'));
    expect(classGateNs.csv(
      [{ modelId: 'm1', expressId: 1 }],
      { columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)', 'Qto_DoorBaseQuantities.Width'], targetUnits: targetSi },
    )).toBe([
      'Name,Qto_DoorBaseQuantities.Width (m),Qto_DoorBaseQuantities.Width',
      'D-std,0.9,',
    ].join('\n'));

    // ASTRA 1 Finding 2b (both column orders): exact Qto_WallBaseQuantities.GrossWeight=1 t blocks fallback to legacy BaseQuantities.GrossWeight=800 kg in (kg) column.
    expect(classGateNs.csv(
      [{ modelId: 'm1', expressId: 3 }],
      { columns: ['Name', 'Qto_WallBaseQuantities.GrossWeight (t)', 'Qto_WallBaseQuantities.GrossWeight (kg)'], targetUnits: targetSi },
    )).toBe([
      'Name,Qto_WallBaseQuantities.GrossWeight (t),Qto_WallBaseQuantities.GrossWeight (kg)',
      'W-both,1,',
    ].join('\n'));
    expect(classGateNs.csv(
      [{ modelId: 'm1', expressId: 3 }],
      { columns: ['Name', 'Qto_WallBaseQuantities.GrossWeight (kg)', 'Qto_WallBaseQuantities.GrossWeight (t)'], targetUnits: targetSi },
    )).toBe([
      'Name,Qto_WallBaseQuantities.GrossWeight (kg),Qto_WallBaseQuantities.GrossWeight (t)',
      'W-both,,1',
    ].join('\n'));

    // READER D follow-up: IFC2X3 BaseQuantities fallback accepts parent/subtype Qto sets, Type/Style suffixes, and IFC2X3 MEP superclasses while still blocking cross-class Door->Window.
    const hierarchyCases = [
      ['IfcReinforcingBar', 'Qto_ReinforcingElementBaseQuantities.Length (m)', '0.9'],
      ['IfcReinforcingMesh', 'Qto_ReinforcingElementBaseQuantities.Length (m)', '0.9'],
      ['IfcWallType', 'Qto_WallBaseQuantities.Length (m)', '0.9'],
      ['IfcDoorStyle', 'Qto_DoorBaseQuantities.Length (m)', '0.9'],
      ['IfcFlowSegment', 'Qto_PipeSegmentBaseQuantities.Length (m)', '0.9'],
      ['IfcDoor', 'Qto_WindowBaseQuantities.Length (m)', ''],
    ] as const;
    for (const [ifcType, col, expected] of hierarchyCases) {
      const hNs = new ExportNamespace({
        model: { units: () => ({ length: { symbol: 'mm', siScale: 0.001 }, area: { symbol: 'mm²', siScale: 1e-6 }, volume: { symbol: 'mm³', siScale: 1e-9 } }) },
        query: {
          entityData: () => ({ expressId: 1, name: ifcType, type: ifcType, globalId: 'g-1', description: '', objectType: '' }),
          properties: () => [],
          quantities: () => [{ name: 'BaseQuantities', quantities: [{ name: 'Length', type: 0, value: 900 }] }],
          attributes: () => [],
        },
        export: { download: () => {} },
      } as unknown as BimBackend);
      expect(hNs.csv([{ modelId: 'm1', expressId: 1 }], { columns: ['Name', col], targetUnits: targetSi }), `${ifcType} -> ${col}`)
        .toBe(`Name,${col}\n${ifcType},${expected}`);
    }
  });

  it('without unit-conversion options produces byte-identical output to main (raw quantities, unreadable values, opening fallback)', () => {
    const backend = {
      model: {
        units: () => ({
          length: { symbol: 'ft', siScale: 0.3048 },
          area: { symbol: 'ft²', siScale: 0.09290304 },
          volume: { symbol: 'ft³', siScale: 0.028316846592 },
        }),
      },
      query: {
        entityData: (ref: { expressId: number }) => ({
          expressId: ref.expressId,
          name: ref.expressId === 1 ? 'W-metric' : ref.expressId === 2 ? 'W-bad' : 'D-attr',
          type: ref.expressId === 3 ? 'IfcDoor' : 'IfcWall',
          globalId: `guid-${ref.expressId}`,
          description: '',
          objectType: '',
        }),
        properties: () => [{ name: 'Pset_WallCommon', properties: [{ name: 'Reference', type: 0, value: 'R1' }] }],
        quantities: (ref: { expressId: number }) => (ref.expressId === 1
          ? [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossSideArea', type: 1, value: 12, explicitUnit: 'm²', explicitUnitSiScale: 1 }] }]
          : ref.expressId === 2
            ? [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossSideArea', type: 1, value: 50, explicitUnitUnresolved: true as const }] }]
            : []),
        attributes: (ref: { expressId: number }) => (ref.expressId === 3 ? [{ name: 'OverallWidth', value: 0.8 }] : []),
      },
      export: { download: () => {} },
    };
    const ns = new ExportNamespace(backend as unknown as BimBackend);
    const csv = ns.csv(
      [{ modelId: 'm1', expressId: 1 }, { modelId: 'm1', expressId: 2 }, { modelId: 'm1', expressId: 3 }],
      { columns: ['Name', 'Pset_WallCommon.Reference', 'Qto_WallBaseQuantities.GrossSideArea', 'Qto_DoorBaseQuantities.Width'] },
    );
    expect(csv).toBe([
      'Name,Pset_WallCommon.Reference,Qto_WallBaseQuantities.GrossSideArea,Qto_DoorBaseQuantities.Width',
      'W-metric,R1,12,',
      'W-bad,R1,50,',
      'D-attr,R1,,0.8',
    ].join('\n'));
  });
});
