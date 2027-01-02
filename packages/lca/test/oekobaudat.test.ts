/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  calculate,
  compareAssessments,
  DatasetError,
  datasetCapabilities,
  hasIndicator,
  isUnreinforcedForReinforcedConcrete,
  matchMaterials,
  oekobaudatFileSource,
  oekobaudatSource,
  parseDataset,
  parseOekobaudatCsv,
  parseOekobaudatCsvWithStats,
  parseOekobaudatIlcd,
  type MaterialQuantity,
} from '../src/index.js';
import { synthetic } from './helpers.js';

const HEADER = [
  'UUID', 'Version', 'Name (de)', 'Name (en)', 'Kategorie (original)', 'Kategorie (en)',
  'Konformitaet', 'Typ', 'Gueltig bis', 'Declaration owner', 'Registrierungsstelle',
  'Bezugsgroesse', 'Bezugseinheit', 'Schuettdichte (kg/m3)', 'Flaechengewicht (kg/m2)',
  'Rohdichte (kg/m3)', 'Schichtdicke (m)', 'Laengengewicht (kg/m)', 'Modul', 'Szenario',
  'GWP', 'GWPtotal (A2)', 'GWPbiogenic (A2)', 'GWPfossil (A2)', 'GWPluluc (A2)',
].join(';');

function row(overrides: Partial<Record<string, string>>): string {
  const defaults: Record<string, string> = {
    UUID: '11111111-1111-1111-1111-111111111111',
    Version: '00.01.000',
    'Name (de)': 'Transportbeton C25/30',
    'Name (en)': 'Ready-mix concrete C25/30',
    'Kategorie (original)': "'Mineralische Baustoffe' / 'Beton'",
    'Kategorie (en)': "'Mineral building products' / 'Concrete'",
    Konformitaet: "'EN 15804+A2 (EF 3.1)'",
    Typ: 'generic dataset',
    'Gueltig bis': '2030',
    'Declaration owner': 'Test Owner',
    Registrierungsstelle: 'Test Operator',
    Bezugsgroesse: '1',
    Bezugseinheit: 'm3',
    'Schuettdichte (kg/m3)': '',
    'Flaechengewicht (kg/m2)': '',
    'Rohdichte (kg/m3)': '2300',
    'Schichtdicke (m)': '',
    'Laengengewicht (kg/m)': '',
    Modul: 'A1-A3',
    Szenario: '',
    GWP: '',
    'GWPtotal (A2)': '',
    'GWPbiogenic (A2)': '',
    'GWPfossil (A2)': '',
    'GWPluluc (A2)': '',
  };
  const merged = { ...defaults, ...overrides };
  return HEADER.split(';').map((k) => merged[k] ?? '').join(';');
}

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n');
}

describe('parseOekobaudatCsv & EN 15804 calculation rules', () => {
  it('computes GWP as fossil + luluc, sums A1-A3 + C3 + C4, keeps D and biogenic carbon separate, and ignores B4', () => {
    const doc = csv(
      row({
        UUID: 'aaaa0001-0000-0000-0000-000000000001',
        'Name (de)': 'Brettschichtholz (synthetisch)',
        'Name (en)': 'Glued laminated timber (synthetic)',
        'Kategorie (original)': "'Holz' / 'Vollholz'",
        'Kategorie (en)': "'Wood' / 'Solid wood'",
        'Rohdichte (kg/m3)': '500',
        Modul: 'A1-A3',
        'GWPtotal (A2)': '-560',
        'GWPbiogenic (A2)': '-750',
        'GWPfossil (A2)': '185',
        'GWPluluc (A2)': '5',
      }),
      row({
        UUID: 'aaaa0001-0000-0000-0000-000000000001',
        Modul: 'B4',
        'GWPfossil (A2)': '999',
        'GWPluluc (A2)': '1',
      }),
      row({
        UUID: 'aaaa0001-0000-0000-0000-000000000001',
        Modul: 'C3',
        'GWPtotal (A2)': '762',
        'GWPbiogenic (A2)': '750',
        'GWPfossil (A2)': '11.5',
        'GWPluluc (A2)': '0.5',
      }),
      row({
        UUID: 'aaaa0001-0000-0000-0000-000000000001',
        Modul: 'C4',
        'GWPfossil (A2)': '3',
        'GWPluluc (A2)': '0',
      }),
      row({
        UUID: 'aaaa0001-0000-0000-0000-000000000001',
        Modul: 'D',
        'GWPfossil (A2)': '-200',
        'GWPluluc (A2)': '-2',
      }),
    );

    const ds = parseOekobaudatCsv(doc, { version: 'OBD_TEST_1' });
    expect(ds.source).toBe('oekobaudat');
    expect(ds.version).toBe('OBD_TEST_1');
    expect(datasetCapabilities(ds)).toMatchObject({
      system: 'en15804',
      indicators: ['gwp'],
      modules: ['A1-A3', 'C3', 'C4', 'D'],
      biogenicCarbonUnit: 'kg CO2-eq',
    });
    expect(hasIndicator(ds, 'gwp')).toBe(true);
    expect(hasIndicator(ds, 'ubp21')).toBe(false);
    expect(hasIndicator(ds, 'pe')).toBe(false);

    const m = ds.materials[0];
    expect(m.standard).toBe('EN 15804+A2 (EF 3.1)');
    // A1-A3 = 185 + 5 = 190; C3 = 12; C4 = 3; Total = 205 (D=-202 and B4=1000 NOT included!)
    expect(m.modules?.['A1-A3']?.gwp).toBeCloseTo(190);
    expect(m.modules?.C3?.gwp).toBeCloseTo(12);
    expect(m.modules?.C4?.gwp).toBeCloseTo(3);
    expect(m.modules?.D?.gwp).toBeCloseTo(-202);
    expect(m.impacts.gwp.total).toBeCloseTo(205);
    // KBOB-only phases and unavailable indicators are NaN, never 0.
    expect(Number.isNaN(m.impacts.gwp.production)).toBe(true);
    expect(Number.isNaN(m.impacts.ubp21.total)).toBe(true);
    expect(m.biogenicCarbon).toBeCloseTo(-750);
    expect(m.biogenicCarbonDeclared).toBe(true);

    const result = calculate(
      [{ elementId: 10, materialName: 'Holz', quantities: { m3: 2 } }],
      ds,
      new Map([['Holz', { code: m.code }]]),
    );
    expect(result.datasetVersion).toBe('OBD_TEST_1');
    expect(result.system).toBe('en15804');
    expect(result.availableIndicators).toEqual(['gwp']);
    expect(result.indicatorTotals?.gwp?.total).toBeCloseTo(410);
    expect(result.indicatorTotals?.ubp21).toBeUndefined();
    expect(result.indicatorTotals?.pe).toBeUndefined();
    expect(Number.isNaN(result.totals.ubp21.total)).toBe(true);
    expect(result.moduleTotals?.['A1-A3']?.total).toBeCloseTo(380);
    expect(result.moduleTotals?.C3?.total).toBeCloseTo(24);
    expect(result.moduleTotals?.C4?.total).toBeCloseTo(6);
    expect(result.moduleTotals?.D?.total).toBeCloseTo(-404);
    expect(result.biogenicCarbon).toEqual({ total: -1500, unit: 'kg CO2-eq', declaredRows: 1, missingRows: 0 });
  });

  it('falls back to total - biogenic only when fossil is undeclared, handles A1 datasets, reference size 1000, and comma decimals', () => {
    const doc = csv(
      // A2 without GWPfossil -> total - biogenic = 120 - (-30) = 150, scaled by Bezugsgroesse 1000 -> 0.15/kg
      row({
        UUID: 'bbbb0001-0000-0000-0000-000000000001',
        'Name (de)': 'Zement (ohne fossil)',
        Konformitaet: "'EN 15804+A2 (EF 3.0)'",
        Bezugsgroesse: '1000',
        Bezugseinheit: 'kg',
        'Rohdichte (kg/m3)': '3000',
        Modul: 'A1-A3',
        'GWPtotal (A2)': '120,0',
        'GWPbiogenic (A2)': '-30,0',
        'GWPfossil (A2)': '',
        'GWPluluc (A2)': '',
      }),
      // EN 15804+A1 dataset (only GWP column)
      row({
        UUID: 'bbbb0002-0000-0000-0000-000000000002',
        'Name (de)': 'Vormauerziegel A1',
        Konformitaet: "'DIN EN 15804'",
        Bezugsgroesse: '1',
        Bezugseinheit: 'm3',
        'Rohdichte (kg/m3)': '1800',
        Modul: 'A1-A3',
        GWP: '420,5',
      }),
    );
    const ds = parseOekobaudatCsv(doc, { version: 'OBD_TEST_2' });
    const cement = ds.materials.find((m) => m.code === 'bbbb0001-0000-0000-0000-000000000001')!;
    expect(cement.standard).toBe('EN 15804+A2 (EF 3.0)');
    expect(cement.modules?.['A1-A3']?.method).toBe('total-biogenic');
    expect(cement.modules?.['A1-A3']?.gwp).toBeCloseTo(0.15);
    expect(cement.biogenicCarbon).toBeCloseTo(-0.03);

    const brick = ds.materials.find((m) => m.code === 'bbbb0002-0000-0000-0000-000000000002')!;
    expect(brick.standard).toBe('EN 15804+A1');
    expect(brick.modules?.['A1-A3']?.method).toBe('a1');
    expect(brick.impacts.gwp.total).toBeCloseTo(420.5);
    expect(brick.biogenicCarbonDeclared).toBe(false);
    expect(Number.isNaN(brick.biogenicCarbon)).toBe(true);
  });

  it('sums A1 + A2 + A3 only when all three are declared, skips partial split and unsupported units, and refuses ambiguous scenarios', () => {
    const doc = csv(
      // Complete A1 + A2 + A3
      row({ UUID: 'cccc0001-0000-0000-0000-000000000001', Modul: 'A1', 'GWPfossil (A2)': '100', 'GWPluluc (A2)': '1' }),
      row({ UUID: 'cccc0001-0000-0000-0000-000000000001', Modul: 'A2', 'GWPfossil (A2)': '10', 'GWPluluc (A2)': '0.5' }),
      row({ UUID: 'cccc0001-0000-0000-0000-000000000001', Modul: 'A3', 'GWPfossil (A2)': '25', 'GWPluluc (A2)': '0.5' }),
      // Ambiguous C3 scenarios S1 + S2 without default -> C3 omitted, never summed!
      row({ UUID: 'cccc0001-0000-0000-0000-000000000001', Modul: 'C3', Szenario: 'S1', 'GWPfossil (A2)': '15' }),
      row({ UUID: 'cccc0001-0000-0000-0000-000000000001', Modul: 'C3', Szenario: 'S2', 'GWPfossil (A2)': '40' }),
      // Partial A1 + A2 without A3 -> skipped!
      row({ UUID: 'cccc0002-0000-0000-0000-000000000002', Modul: 'A1', 'GWPfossil (A2)': '100' }),
      row({ UUID: 'cccc0002-0000-0000-0000-000000000002', Modul: 'A2', 'GWPfossil (A2)': '10' }),
      // Unsupported unit MJ -> skipped!
      row({ UUID: 'cccc0003-0000-0000-0000-000000000003', Bezugseinheit: 'MJ', Modul: 'A1-A3', 'GWPfossil (A2)': '0.2' }),
    );
    const { dataset, stats } = parseOekobaudatCsvWithStats(doc, { version: 'OBD_TEST_3' });
    expect(stats).toEqual({
      totalProcesses: 3,
      included: 1,
      skippedUnsupportedUnit: 1,
      skippedMissingA1A3: 1,
      skippedInvalidReference: 0,
    });
    const m = dataset.materials[0];
    expect(m.modules?.['A1-A3']?.derivedFromSplit).toBe(true);
    expect(m.modules?.['A1-A3']?.gwp).toBeCloseTo(137);
    expect(m.modules?.C3).toBeUndefined();
    expect(m.impacts.gwp.total).toBeCloseTo(137);
  });

  it('enforces strict unit and thickness verification for per-m2 products', () => {
    const doc = csv(
      // Verified homogeneous sheet: 1373 * 0.019 = 26.087 ≈ 26.1 kg/m2 -> referenceThicknessM kept
      row({
        UUID: 'dddd0001-0000-0000-0000-000000000001',
        Bezugseinheit: 'qm',
        'Flaechengewicht (kg/m2)': '26.1',
        'Rohdichte (kg/m3)': '1373',
        'Schichtdicke (m)': '0.019',
        Modul: 'A1-A3',
        'GWPfossil (A2)': '20',
      }),
      // Bogus thickness (1000000 m, no Rohdichte) -> referenceThicknessM rejected; m3 reports unit-mismatch
      row({
        UUID: 'dddd0002-0000-0000-0000-000000000002',
        Bezugseinheit: 'qm',
        'Flaechengewicht (kg/m2)': '89.3',
        'Rohdichte (kg/m3)': '',
        'Schichtdicke (m)': '1000000',
        Modul: 'A1-A3',
        'GWPfossil (A2)': '150',
      }),
    );
    const ds = parseOekobaudatCsv(doc, { version: 'OBD_TEST_4' });
    const [sheet, skylight] = ds.materials;
    expect(sheet.referenceThicknessM).toBeCloseTo(0.019);
    expect(skylight.referenceThicknessM).toBeUndefined();

    const shares: MaterialQuantity[] = [
      { elementId: 1, materialName: 'Sheet', quantities: { m3: 0.19 } },
      { elementId: 2, materialName: 'Skylight', quantities: { m3: 0.19 } },
      { elementId: 3, materialName: 'SkylightDirect', quantities: { m2: 4 } },
    ];
    const res = calculate(
      shares,
      ds,
      new Map([
        ['Sheet', { code: sheet.code }],
        ['Skylight', { code: skylight.code }],
        ['SkylightDirect', { code: skylight.code }],
      ]),
    );
    expect(res.rows[0].quantity).toEqual({ value: 10, unit: 'm2' });
    expect(res.rows[0].impacts?.gwp.total).toBeCloseTo(200);
    expect(res.rows[1].issue).toBe('unit-mismatch');
    expect(res.rows[2].quantity).toEqual({ value: 4, unit: 'm2' });
    expect(res.rows[2].impacts?.gwp.total).toBeCloseTo(600);
  });

  it('compares KBOB and ÖKOBAUDAT assessments separately without mixing or converting totals', () => {
    const kbob = synthetic();
    const oeko = parseOekobaudatCsv(
      csv(row({ UUID: 'eeee0001-0000-0000-0000-000000000001', Modul: 'A1-A3', 'GWPfossil (A2)': '220' })),
      { version: 'OBD_TEST_5' },
    );
    const share: MaterialQuantity[] = [{ elementId: 1, materialName: 'Beton', quantities: { m3: 2 } }];
    const rKbob = calculate(share, kbob, new Map([['Beton', { code: '01.002' }]]));
    const rOeko = calculate(share, oeko, new Map([['Beton', { code: 'eeee0001-0000-0000-0000-000000000001' }]]));
    const cmp = compareAssessments([rKbob, rOeko]);
    expect(cmp.mixedTotals).toBe(false);
    expect(cmp.assessments.map((a) => [a.source, a.system, a.datasetVersion])).toEqual([
      ['kbob', 'kbob', 'synthetic-test-1'],
      ['oekobaudat', 'en15804', 'OBD_TEST_5'],
    ]);
    // KBOB capabilities reject EN 15804 modules if someone attempts to attach them.
    expect(() => parseDataset({
      schema: 'lcadata/dataset@1',
      source: 'kbob',
      version: 'bad',
      attribution: 'test',
      capabilities: { system: 'kbob', indicators: ['gwp'], modules: ['A1-A3'], biogenicCarbonUnit: 'kg C' },
      materials: [],
    })).toThrow(DatasetError);
  });
});

describe('parseOekobaudatIlcd method priority', () => {
  const ilcdProcess = (lciaResults: unknown[]) => ({
    processInformation: {
      dataSetInformation: {
        UUID: 'ffff0001-0000-0000-0000-000000000001',
        name: { baseName: [{ lang: 'de', value: 'Testbeton' }, { lang: 'en', value: 'Test concrete' }] },
        classificationInformation: { classification: [{ name: 'OEKOBAU.DAT', class: [{ value: 'Mineralische Baustoffe' }] }] },
      },
      quantitativeReference: { referenceToReferenceFlow: [0] },
    },
    exchanges: {
      exchange: [{
        dataSetInternalID: 0,
        meanAmount: 1,
        referenceToFlowDataSet: { shortDescription: [{ lang: 'en', value: '1 m3 concrete' }] },
        other: { anies: [{ name: 'bulk density', value: 2300 }] },
      }],
    },
    LCIAResults: { LCIAResult: lciaResults },
  });

  const lcia = (uuid: string, desc: string, module: string, value: string) => ({
    referenceToLCIAMethodDataSet: { refObjectId: uuid, shortDescription: [{ lang: 'en', value: desc }] },
    other: { anies: [{ module, value }] },
  });

  it('prefers EF 3.1 over EF 3.0 over EN 15804+A1 and reports which standard was chosen', () => {
    const allThree = ilcdProcess([
      lcia('77e416eb-a363-4258-a04e-171d843a6460', 'Global warming potential (GWP)', 'A1-A3', '300'),
      lcia('5f635281-343e-44fb-83df-1971b155e6b6', 'GWP-fossil', 'A1-A3', '250'),
      lcia('a7ea19c0-9749-11ed-a8fc-0242ac120002', 'Climate change-Fossil', 'A1-A3', '210'),
      lcia('a7ea1ae2-9749-11ed-a8fc-0242ac120002', 'Climate change-Land use', 'A1-A3', '2'),
    ]);
    const ds1 = parseOekobaudatIlcd([allThree], { version: 'ILCD_1' });
    expect(ds1.materials[0].standard).toBe('EN 15804+A2 (EF 3.1)');
    expect(ds1.materials[0].impacts.gwp.total).toBeCloseTo(212);

    const ef30AndA1 = ilcdProcess([
      lcia('77e416eb-a363-4258-a04e-171d843a6460', 'Global warming potential (GWP)', 'A1-A3', '300'),
      lcia('5f635281-343e-44fb-83df-1971b155e6b6', 'GWP-fossil', 'A1-A3', '250'),
    ]);
    const ds2 = parseOekobaudatIlcd([ef30AndA1], { version: 'ILCD_2' });
    expect(ds2.materials[0].standard).toBe('EN 15804+A2 (EF 3.0)');
    expect(ds2.materials[0].impacts.gwp.total).toBeCloseTo(250);

    const onlyA1 = ilcdProcess([
      lcia('77e416eb-a363-4258-a04e-171d843a6460', 'Global warming potential (GWP)', 'A1-A3', '300'),
    ]);
    const ds3 = parseOekobaudatIlcd([onlyA1], { version: 'ILCD_3' });
    expect(ds3.materials[0].standard).toBe('EN 15804+A1');
    expect(ds3.materials[0].impacts.gwp.total).toBeCloseTo(300);
  });
});

describe('oekobaudatSource & oekobaudatFileSource', () => {
  it('fetches from lcadata.ch by default, verifies SHA-256, and rejects mismatched digests', async () => {
    const body = csv(row({ UUID: '12340001-0000-0000-0000-000000000001', Modul: 'A1-A3', 'GWPfossil (A2)': '200' }));
    const sha = createHash('sha256').update(body, 'utf8').digest('hex');
    const seen: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      seen.push(String(input));
      return new Response(body, { status: 200, headers: { 'content-type': 'text/csv' } });
    };

    const ds = await oekobaudatSource({ release: 'OBD_2024_III', sha256: sha, fetch: mockFetch }).load();
    expect(seen).toEqual(['https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III']);
    expect(ds.release?.sha256).toBe(sha);

    await expect(
      oekobaudatSource({ release: 'OBD_2024_III', sha256: '0'.repeat(64), fetch: mockFetch }).load(),
    ).rejects.toThrow(/SHA-256 mismatch/);

    await expect(oekobaudatFileSource(body, { version: 'LOCAL_1', sha256: sha }).load()).resolves.toMatchObject({ version: 'LOCAL_1' });
    await expect(oekobaudatFileSource(body, { version: 'LOCAL_1', sha256: 'f'.repeat(64) }).load()).rejects.toThrow(/SHA-256 mismatch/);
  });

  it('supports direct soda4LCA resource URLs and rejects insecure http non-loopback hosts', async () => {
    const body = csv(row({ UUID: '12340002-0000-0000-0000-000000000002', Modul: 'A1-A3', 'GWPfossil (A2)': '180' }));
    const seen: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      seen.push(String(input));
      return new Response(body, { status: 200 });
    };
    await oekobaudatSource({
      release: 'OBD_2024_III',
      baseUrl: 'https://www.oekobaudat.de/OEKOBAU.DAT/resource',
      sha256: false,
      fetch: mockFetch,
    }).load();
    expect(seen).toEqual(['https://www.oekobaudat.de/OEKOBAU.DAT/resource/datastocks/bca3670a-8dcf-44d0-be1f-0633d9ba1a75/exportCSV']);
    expect(() => oekobaudatSource({ baseUrl: 'http://example.com' })).toThrow(DatasetError);
  });
});

describe('source-scoped ÖKOBAUDAT lexical matching', () => {
  it('matches multilingual names with ÖKOBAUDAT vocabulary and holds ambiguous multi-material names for review', async () => {
    const ds = parseOekobaudatCsv(
      csv(
        row({
          UUID: '55550001-0000-0000-0000-000000000001',
          'Name (de)': 'Transportbeton C25/30',
          'Name (en)': 'Ready-mix concrete C25/30',
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '220',
        }),
        row({
          UUID: '55550002-0000-0000-0000-000000000002',
          'Name (de)': 'Transportbeton C30/37',
          'Name (en)': 'Ready-mix concrete C30/37',
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '260',
        }),
        row({
          UUID: '55550003-0000-0000-0000-000000000003',
          'Name (de)': 'Brettschichtholz Nadelholz (generisch)',
          'Name (en)': 'Glued laminated timber softwood',
          'Kategorie (original)': "'Holz'",
          'Kategorie (en)': "'Wood'",
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '240',
        }),
        row({
          UUID: '55550004-0000-0000-0000-000000000004',
          'Name (de)': 'Bewehrungsstahl',
          'Name (en)': 'Reinforcement steel wire',
          'Kategorie (original)': "'Metalle'",
          'Kategorie (en)': "'Metals'",
          Bezugseinheit: 'kg',
          'Rohdichte (kg/m3)': '7850',
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '0.64',
        }),
        row({
          UUID: '55550005-0000-0000-0000-000000000005',
          'Name (de)': 'Schnittholz Fichte (generisch)',
          'Name (en)': 'Sawn timber spruce (generic)',
          'Kategorie (original)': "'Holz'",
          'Kategorie (en)': "'Wood'",
          Bezugseinheit: 'm3',
          'Rohdichte (kg/m3)': '481',
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '121',
        }),
        row({
          UUID: '55550006-0000-0000-0000-000000000006',
          'Name (de)': 'Holz-Blendrahmen',
          'Name (en)': 'Window frame (spruce)',
          'Kategorie (original)': "'Komponenten von Fenstern und Vorhangfassaden'",
          'Kategorie (en)': "'Components of windows and curtain walls'",
          Bezugseinheit: 'm',
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '12',
        }),
        row({
          UUID: '55550007-0000-0000-0000-000000000007',
          'Name (de)': 'Leichtbetonstein aus 100% Naturbims',
          'Name (en)': 'Lightweight concrete block (pumice)',
          'Kategorie (original)': "'Mineralische Baustoffe'",
          'Kategorie (en)': "'Mineral building products'",
          Bezugseinheit: 'm3',
          'Rohdichte (kg/m3)': '500',
          Typ: 'generic dataset',
          Modul: 'A1-A3',
          'GWPfossil (A2)': '46',
        }),
      ),
      { version: 'OBD_MATCH_TEST' },
    );
    const shares: MaterialQuantity[] = [
      { elementId: 1, ifcType: 'IfcSlab', materialName: 'Concrete - Cast In Situ', quantities: { m3: 5 } },
      { elementId: 2, ifcType: 'IfcColumn', materialName: 'Béton armé C30/37', quantities: { m3: 3 } },
      { elementId: 3, ifcType: 'IfcBeam', materialName: 'Glulam beam', quantities: { m3: 2 } },
      { elementId: 4, ifcType: 'IfcReinforcingBar', materialName: 'Reinforcing steel rebar', quantities: { kg: 100 } },
      { elementId: 5, ifcType: 'IfcSlab', materialName: 'Beton Holz Verbund', quantities: { m3: 2 } },
      { elementId: 6, ifcType: 'IfcCovering', materialName: 'Granitoptik Fliese', quantities: { m2: 10 } },
      { elementId: 7, ifcType: 'IfcWall', materialName: 'Solid 397409098', quantities: { m3: 10 } },
      { elementId: 8, ifcType: 'IfcWindow', materialName: 'Holz', quantities: { m3: 1 } },
      { elementId: 9, ifcType: 'IfcSlab', materialName: 'Stahlbeton 65690', quantities: { m3: 24 } },
      { elementId: 10, ifcType: 'IfcWall', materialName: 'Leichtbeton 102890359', quantities: { m3: 54 } },
      { elementId: 11, ifcType: 'IfcWall', materialName: 'Dämmung', quantities: { m3: 5 } },
      { elementId: 12, ifcType: 'IfcWall', materialName: 'Mauerwerk', quantities: { m3: 5 } },
      { elementId: 13, ifcType: 'IfcWindow', materialName: 'Glas', quantities: { m2: 5 } },
    ];
    const { assignments } = await matchMaterials(shares, ds);
    expect(assignments.get('Concrete - Cast In Situ')?.code).toBe('55550001-0000-0000-0000-000000000001');
    expect(assignments.get('Glulam beam')?.code).toBe('55550003-0000-0000-0000-000000000003');
    expect(assignments.get('Reinforcing steel rebar')?.code).toBe('55550004-0000-0000-0000-000000000004');
    // Bare "Holz" on IfcWindow must resolve to generic bulk timber, never a finished window frame.
    expect(assignments.get('Holz')?.code).toBe('55550005-0000-0000-0000-000000000005');
    // Reinforced concrete stays unassigned when only unreinforced concrete exists (no invented steel share).
    expect(assignments.get('Béton armé C30/37')).toBeUndefined();
    expect(assignments.get('Stahlbeton 65690')).toBeUndefined();
    const unreinforced = ds.materials.find((m) => m.code === '55550001-0000-0000-0000-000000000001')!;
    expect(isUnreinforcedForReinforcedConcrete('Stahlbeton 65690', unreinforced)).toBe(true);
    expect(isUnreinforcedForReinforcedConcrete('Beton', unreinforced)).toBe(false);
    // Multi-material, stone-look, CAD placeholder, bare Leichtbeton/Dämmung/Mauerwerk/Glas stay unassigned for review.
    expect(assignments.get('Beton Holz Verbund')).toBeUndefined();
    expect(assignments.get('Granitoptik Fliese')).toBeUndefined();
    expect(assignments.get('Solid 397409098')).toBeUndefined();
    expect(assignments.get('Leichtbeton 102890359')).toBeUndefined();
    expect(assignments.get('Dämmung')).toBeUndefined();
    expect(assignments.get('Mauerwerk')).toBeUndefined();
    expect(assignments.get('Glas')).toBeUndefined();
  });
});
