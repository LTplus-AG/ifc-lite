/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { loadEvaluator, type Evaluator } from '../param/evaluator.js';
import { ANSWERS_FORMAT, importEtim, mergeAnswers, readAnswers, readRowIds, type ImportRequest, type ImportResult } from './import.js';
import { InputError } from '../param/json-input.js';
import { at, catalogue, fixture, MAKER, point, product, request, type TestProduct } from '../../test/param-etim/catalogue.js';
import { catalogueRows, gtin, type Kind } from '../../test/param/package.js';

const evaluator = await loadEvaluator();
const run = (r: ImportRequest): ImportResult => importEtim(r, evaluator);
const rowsOf = (result: ImportResult): Record<string, Record<string, unknown>> => (JSON.parse(result.files!.package) as { rows: Record<string, Record<string, unknown>> }).rows;
const mm = (q: string) => ({ q, u: 'mm' });
const codes = (result: ImportResult, i = 0) => result.report.rows[i]!.problems.map((p) => p.code);
const notes = (result: ImportResult, i = 0) => result.report.rows[i]!.notes.map((n) => n.code);

/** The evaluator with some answers of its document replaced. */
function withDocument(change: (packages: readonly string[]) => Record<string, unknown>): Evaluator {
  return {
    ...evaluator,
    load: (definition, packages = [], options) => {
      const result = evaluator.load(definition, packages, options);
      if (!result.ok) return result;
      const answers = change(packages);
      return {
        ...result,
        document: new Proxy(result.document, {
          get: (target, name) => {
            if (typeof name === 'string' && Object.hasOwn(answers, name)) return answers[name];
            const value: unknown = Reflect.get(target, name, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      };
    },
  };
}

describe('one import per reference definition (LTplus-AG/ifcx-param#94)', () => {
  it.each(['charging-device', 'duct-valve', 'expansion-vessel'] as Kind[])('%s: writes the package that the tests of param batch read', (kind) => {
    const result = run(request(kind, [product(kind, 'MT-100', 1), product(kind, 'MT-200', 2)]));
    const { columns, rows } = JSON.parse(result.files!.package) as Record<string, unknown>;
    expect({ columns, rows }).toEqual(catalogueRows(kind, ['MT-100', 'MT-200']));
  });

  const kinds: [Kind, Record<string, unknown>][] = [
    ['charging-device', {
      width: mm('310'), height: mm('455.5'), depth: mm('150'),
      // The sign of y turns: positive is towards the front in the file and away from the viewer in the definition.
      cableX: mm('-60'), cableY: mm('37.5'), cableZ: mm('0'),
      voltageMin: { q: '380', u: 'V' }, voltageMax: { q: '415', u: 'V' }, voltageNominal: null,
      conductorMin: { q: '2.5', u: 'mm2' }, power: { q: '11', u: 'kW' },
      supply: { enum: 'Supply', member: 'ac' }, phases: { enum: 'Phases', member: 'three' },
    }],
    ['duct-valve', { diameter: mm('180'), plate: mm('0.6'), dn1: mm('180'), working1: mm('50'), length2: mm('95'), rim2: mm('3') }],
    ['expansion-vessel', {
      height: mm('960'), withLegs: true, legRadius: null, volume: { q: '90', u: 'l' }, maxPressure: { q: '6', u: 'bar' },
      connection: { enum: 'Connection', member: 'outerR' }, tradeSize: { enum: 'TradeSize', member: 'in1' }, boltCount: null,
    }],
  ];

  it.each(kinds)('%s: the copy passes its cases, and the row evaluates and expands to a type node', (kind, cells) => {
    const result = run(request(kind, [product(kind, 'MT-100', 1)]));
    expect(result.report.rows[0]).toMatchObject({ package: `muster.example/test/${kind}-catalog`, problems: [] });
    expect(rowsOf(result).MT_100).toMatchObject({
      ...cells, articleNumber: 'MT-100', gtin: gtin(1), status: 'active', successor: null, name: { 'en-GB': 'Test product 1' },
    });

    // The two files, read again as a reader finds them.
    const { definition, package: text } = result.files!;
    const digest = evaluator.digest(text);
    expect(result.report.packages).toEqual([{ id: `muster.example/test/${kind}-catalog`, version: '2026.1.0', digest: digest.ok && digest.digest, rows: 1, bytes: Buffer.byteLength(text) }]);
    const loaded = evaluator.load(definition!, [text]);
    if (!loaded.ok || !digest.ok) throw new Error(JSON.stringify(loaded));
    expect(loaded.document.checkPackage(text)).toEqual({ ok: true, catalog: true });
    const node = loaded.document.typeNode('MT_100', {}, { catalog: { package: `muster.example/test/${kind}-catalog@2026.1.0`, digest: digest.digest } });
    if (!node.ok) throw new Error(JSON.stringify(node));
    expect(node.attributes['ifcxparam::catalog']).toMatchObject({ manufacturer: MAKER, articleNumber: 'MT-100', gtin: gtin(1) });
    const flex = loaded.document.flex(node.values, { representations: ['Body'] });
    expect([flex.diagnostics, flex.unsupported]).toEqual([[], []]);
    expect(Object.keys(flex.ports ?? {}).length).toBeGreaterThan(0);

    const copy = JSON.parse(definition!) as { description: { en: string }; licence: string; outputGrant: string };
    expect(copy).toMatchObject({ id: `muster.example/test/${kind}`, manufacturer: MAKER, licence: 'Apache-2.0', outputGrant: 'ifcx-param-output-1.0' });
    expect(definition).not.toContain('org.example::');
    expect(copy.description.en).toMatch(/^Made from the reference definition example\.org\//);
    expect(result.report.notice).toContain('not tested on real manufacturer data');
  });
});

const ONLY_PRODUCT_CLASS = { EtimReleaseVersion: '9.0', EtimClassCode: 'EC000001', EtimClassVersion: 7, EtimFeatures: [{ EtimFeatureCode: 'EF000001', EtimValueLogical: true }] };

/** Changes a product and names the finding that has to refuse it. */
const refusals: [string, Kind, (p: TestProduct) => void, string, RegExp][] = [
  ['a number that is a JSON number', 'charging-device', (p) => { (at(p, 'EF000008', 0) as Record<string, unknown>).EtimValueNumeric = 310; }, 'schema', /310/],
  ['a number with an exponent', 'charging-device', (p) => { at(p, 'EF000008', 0).EtimValueNumeric = '3e2'; }, 'schema', /3e2/],
  ['a misspelt member of a feature', 'charging-device', (p) => { at(p, 'EF002136').EtimValueNumerc = '11'; }, 'schema', /EtimValueNumerc/],
  ['an unknown status', 'charging-device', (p) => { p.ProductDetails.ProductStatus = 'GONE'; }, 'schema', /GONE/],
  ['a date that does not exist', 'charging-device', (p) => { p.ProductIdentification.ProductValidityDate = '2026-02-30'; }, 'schema', /2026-02-30/],
  ['another class beside the right one', 'charging-device', (p) => { p.EtimClassification[0]!.EtimClassCode = 'EC000001'; }, 'class', /EC002883 and MC000481/],
  ['another version of the modelling class', 'charging-device', (p) => { p.EtimClassification[0]!.EtimModellingClassVersion = 2; }, 'classVersion', /version 1.*file has EC002883 version 4 with MC000481 version 2/],
  ['a class without a version', 'charging-device', (p) => { delete (p.EtimClassification[0] as Partial<TestProduct['EtimClassification'][0]>).EtimClassVersion; }, 'classVersion', /version none with MC000481 version 1/],
  ['two classifications that both fit', 'charging-device', (p) => { p.EtimClassification.push({ ...p.EtimClassification[0]!, EtimClassVersion: 5 }); }, 'classTwice', /more than one/],
  ['two classifications in one version that say the same', 'charging-device', (p) => { p.EtimClassification.push(structuredClone(p.EtimClassification[0]!)); }, 'classTwice', /EtimClassification\/0; .*EtimClassification\/1$/],
  ['a second classification that completes the first', 'charging-device', (p) => { p.EtimClassification.push({ ...ONLY_PRODUCT_CLASS, EtimClassCode: 'EC002883', EtimClassVersion: 4 } as never); }, 'classTwice', /more than one/],
  ['a product class in a version the profile does not know', 'charging-device', (p) => { p.EtimClassification[0]!.EtimClassVersion = 3; }, 'classVersion', /file has EC002883 version 3/],
  ['an unknown member of a product', 'charging-device', (p) => { Object.assign(p, { ProductRelation: [] }); }, 'schema', /"ProductRelation"/],
  ['an unknown member of a classification', 'charging-device', (p) => { Object.assign(p.EtimClassification[0]!, { EtimFeature: [] }); }, 'schema', /"EtimFeature"/],
  ['an unknown member of the identification', 'charging-device', (p) => { p.ProductIdentification.ProductGtins = [gtin(1)]; }, 'schema', /"ProductGtins"/],
  ['an unknown member of the details', 'charging-device', (p) => { p.ProductDetails.Status = 'OBSOLETE'; }, 'schema', /"Status"/],
  ['an unknown member of a relation', 'charging-device', (p) => { p.ProductRelations = [{ RelationType: 'SUCCESSOR', RelatedProducts: [], RelatedProduct: [] }]; }, 'schema', /"RelatedProduct"/],
  ['a misspelt type of a relation', 'charging-device', (p) => { p.ProductRelations = [{ RelationType: 'SUCESSOR', RelatedProducts: [{ RelatedManufacturerProductNumber: 'X' }] }]; }, 'schema', /SUCESSOR/],
  ['a classification without an ETIM release', 'charging-device', (p) => { delete (p.EtimClassification[0] as Partial<TestProduct['EtimClassification'][0]>).EtimReleaseVersion; }, 'schema', /EtimReleaseVersion is missing/],
  ['half of a character in a text', 'charging-device', (p) => { (p.ProductDetails.ProductDescriptions as Record<string, unknown>[])[0]!.MinimalProductDescription = 'x\ud800'; }, 'schema', /ud800/],
  ['a GTIN of zeros only', 'charging-device', (p) => { p.ProductIdentification.ProductGtin = ['0000000000000']; }, 'gtin', /no GTIN/],
  ['one feature with values of two types', 'charging-device', (p) => { at(p, 'EF002136').EtimValueLogical = true; }, 'valueType', /EtimValueNumeric, EtimValueLogical|EtimValueLogical, EtimValueNumeric/],
  ['an unknown feature of the modelling class', 'charging-device', (p) => { p.EtimClassification[0]!.EtimModellingPorts[0]!.EtimModellingFeatures.push({ EtimFeatureCode: 'EF999999', EtimValueNumeric: '1' }); }, 'featureUnknown', /EF999999 at port 0/],
  ['a feature at another port', 'duct-valve', (p) => { p.EtimClassification[0]!.EtimModellingPorts[1]!.EtimModellingFeatures.push({ EtimFeatureCode: 'EF000015', EtimValueNumeric: '180' }); }, 'featureUnknown', /EF000015 at port 1/],
  ['a feature twice', 'charging-device', (p) => { p.EtimClassification[0]!.EtimFeatures.push(at(p, 'EF002136')); }, 'featureTwice', /EF002136/],
  ['a port twice', 'duct-valve', (p) => { p.EtimClassification[0]!.EtimModellingPorts.push({ EtimModellingPortcode: 1, EtimModellingFeatures: [] }); }, 'portTwice', /port 1/],
  ['a value of another type', 'charging-device', (p) => { const f = at(p, 'EF002136'); delete f.EtimValueNumeric; f.EtimValueCode = 'EV000460'; }, 'valueType', /EF002136 is a number/],
  ['a range with one end', 'charging-device', (p) => { delete at(p, 'EF003840').EtimValueRangeUpper; }, 'valueType', /EtimValueRangeUpper/],
  ['a point with two parts', 'charging-device', (p) => { delete at(p, 'EF010979', 0).EtimValueCoordinateZ; }, 'valueType', /EtimValueCoordinateZ/],
  ['a value beside the reason for none', 'charging-device', (p) => { at(p, 'EF002136').ReasonNoValue = 'NA'; }, 'valueType', /ReasonNoValue/],
  ['an unknown value code', 'charging-device', (p) => { at(p, 'EF002991').EtimValueCode = 'EV999999'; }, 'valueCode', /EV999999/],
  ['a value code that fills no input and is not supported', 'duct-valve', (p) => { at(p, 'EF000443', 1).EtimValueCode = 'EV999999'; }, 'valueCode', /EV999999/],
  ['a needed size that is missing', 'charging-device', (p) => { p.EtimClassification[0]!.EtimModellingPorts[0]!.EtimModellingFeatures.splice(0, 1); }, 'required', /EF000008 at port 0/],
  ['a needed size that is zero', 'charging-device', (p) => { at(p, 'EF000008', 0).EtimValueNumeric = '0.0'; }, 'required', /EF000008 at port 0/],
  ['a count that is not whole', 'expansion-vessel', (p) => { p.EtimClassification[0]!.EtimModellingPorts[1]!.EtimModellingFeatures.push({ EtimFeatureCode: 'EF021779', EtimValueNumeric: '4.5' }); }, 'notWhole', /4\.5/],
  ['a GTIN with a wrong check digit', 'charging-device', (p) => { p.ProductIdentification.ProductGtin = [gtin(1).replace(/.$/, (d) => String((Number(d) + 1) % 10))]; }, 'gtin', /no GTIN/],
  ['a GLN with a wrong check digit', 'charging-device', (p) => { p.ProductIdentification.ManufacturerIdGln = '1234567890123'; }, 'gln', /no GLN/],
  ['a size outside the range of its input', 'charging-device', (p) => { at(p, 'EF000008', 0).EtimValueNumeric = '99999'; }, 'evaluation', /./],
  ['a point outside the body', 'charging-device', (p) => { Object.assign(at(p, 'EF010979', 0), point('9000', '0', '0')); }, 'check', /cablePointInside/],
  ['lengths that do not add up', 'duct-valve', (p) => { at(p, 'EF020151', 1).EtimValueNumeric = '99'; }, 'check', /end1/],
];

describe('a refused row (LTplus-AG/ifcx-param#94)', () => {
  it.each(refusals)('%s', (_, kind, change, code, message) => {
    const result = run(request(kind, [product(kind, 'BAD', 1, change), product(kind, 'GOOD', 2)]));
    const [bad, good] = result.report.rows;
    expect(bad!.problems.map((p) => p.code)).toContain(code);
    expect(bad!.problems.find((p) => p.code === code)!.message).toMatch(message);
    expect(bad!.written).toBe(false);
    // Nothing of the row is written, and the row beside it is not touched.
    expect(Object.keys(rowsOf(result))).toEqual(['GOOD']);
    expect(result.files!.package).not.toContain('BAD');
    expect(good).toMatchObject({ written: true, problems: [] });
    expect(result.report.counts).toMatchObject({ written: 1, refused: 1 });
  });

  it('requires a value even when the code fills no input (#15851)', () => {
    const kind = 'duct-valve';
    const profile = fixture('profiles/duct-valve') as { features: { feature: string; portCode?: string; required: boolean }[] };
    profile.features.find((f) => f.feature === 'EF000443' && f.portCode === '1')!.required = true;
    const result = run(request(kind, [
      product(kind, 'Missing', 1, (p) => {
        const port = p.EtimClassification[0]!.EtimModellingPorts[1]!;
        port.EtimModellingFeatures = port.EtimModellingFeatures.filter((f) => f.EtimFeatureCode !== 'EF000443');
      }),
      product(kind, 'Empty', 2, (p) => { delete at(p, 'EF000443', 1).EtimValueCode; }),
      product(kind, 'Unsupported', 3, (p) => { at(p, 'EF000443', 1).EtimValueCode = 'EV999999'; }),
      product(kind, 'Good', 4, (p) => { delete at(p, 'EF000443', 2).EtimValueCode; }),
    ], { profile }));
    expect(Object.keys(rowsOf(result))).toEqual(['Good']);
    expect([codes(result, 0), codes(result, 1), codes(result, 2)]).toEqual([['required'], ['required'], ['valueCode']]);
    expect(notes(result, 1)).toContain('noValue');
  });

  it('keeps a product whose class cannot be read among the refused ones', () => {
    const misspelt = product('charging-device', 'BAD', 1, (p) => { Object.assign(p, { EtimClassifications: p.EtimClassification }); delete (p as Partial<TestProduct>).EtimClassification; });
    const noCode = product('charging-device', 'BAD2', 2, (p) => { p.EtimClassification = [{ EtimReleaseVersion: '10.0', EtimClasCode: 'EC002883' } as never]; });
    const result = run(request('charging-device', [misspelt, noCode, product('charging-device', 'GOOD', 3)]));
    expect(result.report.counts).toMatchObject({ written: 1, refused: 2, otherClasses: 0 });
    expect([codes(result, 0), codes(result, 1)]).toEqual([expect.arrayContaining(['schema', 'class']), expect.arrayContaining(['schema', 'class'])]);
  });

  it('lists the first 1,000 findings of a product and says how many more there were', () => {
    const many = product('charging-device', 'BAD', 1, (p) => {
      for (let i = 0; i < 1_500; i++) p.EtimClassification[0]!.EtimModellingPorts[0]!.EtimModellingFeatures.push({ EtimFeatureCode: `EF9${String(i).padStart(5, '0')}`, EtimValueNumeric: '1' });
    });
    const { problems } = run(request('charging-device', [many])).report.rows[0]!;
    expect(problems).toHaveLength(1_001);
    expect(problems.at(-1)).toEqual({ code: 'more', message: 'and 500 more' });
  });

  it('refuses the rows the evaluator refuses as a package, and builds it again without them', () => {
    const entry = { diagnostic: { path: '#/rows/BAD/width' }, message: 'refused as a test' };
    const result = importEtim(request('charging-device', [product('charging-device', 'BAD', 1), product('charging-device', 'GOOD', 2)]), withDocument((packages) => (packages[0]?.includes('"BAD"')
      ? { checkPackage: () => ({ ok: false, diagnostics: [entry], unsupported: [] }) } : {})));
    expect(result.report.rows[0]).toMatchObject({ written: false, problems: [{ code: 'package', message: 'refused as a test' }] });
    expect(Object.keys(rowsOf(result))).toEqual(['GOOD']);
  });

  it('refuses a row whose type node cannot be written', () => {
    const result = importEtim(request('charging-device', [product('charging-device', 'A', 1)]), withDocument((packages) => (packages.length > 0
      ? { typeNode: () => ({ ok: false, diagnostics: [{ diagnostic: { path: '#/catalog' }, message: 'no node' }], unsupported: [] }) } : {})));
    expect([codes(result), result.files]).toEqual([['package'], null]);
  });

  it('stops when the package is refused as a whole, or a case of the copy fails', () => {
    const one = request('charging-device', [product('charging-device', 'A', 1)]);
    const whole = { diagnostic: { path: '#/columns' }, message: 'wrong' };
    expect(() => importEtim(one, withDocument(() => ({ checkPackage: () => ({ ok: false, diagnostics: [whole], unsupported: [] }) })))).toThrow(/refused as a whole/);
    expect(() => importEtim(one, withDocument(() => ({ runCase: (i: number) => ({ pass: i !== 1 }) })))).toThrow(/flex case 2$/);
  });

  it('reports a check that only warns, and writes the row', () => {
    const definition = fixture('charging-device') as { checks: Record<string, object> };
    Object.assign(definition.checks.cablePointInside!, { severity: 'warning', message: { de: 'Außerhalb', en: 'It is \u001b[31moutside' } });
    // The case that shows the check failing expects an error, so the cases are not run here.
    const outside = product('charging-device', 'A', 1, (p) => { Object.assign(at(p, 'EF010979', 0), point('9000', '0', '0')); });
    const result = importEtim(request('charging-device', [outside], { definition }), withDocument(() => ({ runCase: () => ({ pass: true }) })));
    expect(result.report.rows[0]).toMatchObject({ written: true, problems: [] });
    expect(result.report.rows[0]!.notes.find((n) => n.code === 'check')!.message).toBe('the check cablePointInside fails: It is \\u001b[31moutside');
  });

  it('refuses a row whose warning cannot be computed, and says which', () => {
    const definition = fixture('charging-device') as { checks: Record<string, object> };
    definition.checks.x = { severity: 'warning', message: { en: 'unused' }, expr: '= 1 / (depth / 1mm - depth / 1mm) > 0' };
    const result = importEtim(request('charging-device', [product('charging-device', 'A', 1)], { definition }), withDocument(() => ({ runCase: () => ({ pass: true }) })));
    expect(result.report.rows[0]).toMatchObject({ written: false, problems: [{ code: 'check', path: '#/checks/x', message: 'the check x only warns, but it cannot be computed' }] });
  });

  it('writes no package when every row is refused', () => {
    const result = run(request('charging-device', [product('charging-device', 'BAD', 1, refusals[0]![2])]));
    expect([result.files, result.report.packages, result.report.rows[0]!.package]).toEqual([null, [], null]);
  });
});

describe('numbers that have to be unique (LTplus-AG/ifcx-param#94)', () => {
  const kind = 'charging-device';
  it('refuses both products with one article number, and a map cannot help', () => {
    const products = [product(kind, 'A-1', 1), product(kind, 'A-1', 2), product(kind, 'B', 3)];
    const result = run(request(kind, products, { rowIds: new Map([['A-1', 'x']]) }));
    expect([codes(result, 0), codes(result, 1), codes(result, 2)]).toEqual([['articleTwice'], ['articleTwice'], []]);
    expect(Object.keys(rowsOf(result))).toEqual(['B']);
  });

  it('refuses both products whose numbers give one row id, until the user names one', () => {
    const products = [product(kind, 'A-1', 1), product(kind, 'A.1', 2)];
    const result = run(request(kind, products));
    expect([codes(result, 0), codes(result, 1)]).toEqual([['rowIdTwice'], ['rowIdTwice']]);
    expect(Object.keys(rowsOf(run(request(kind, products, { rowIds: readRowIds({ 'A.1': 'A1b' }, 'ids') }))))).toEqual(['A1b', 'A_1']);
  });

  it('refuses both products with one GTIN, also when one has a leading zero', () => {
    const other = product(kind, 'B', 2, (p) => { p.ProductIdentification.ProductGtin = [`0${gtin(1)}`]; });
    const result = run(request(kind, [product(kind, 'A', 1), other]));
    expect([codes(result, 0), codes(result, 1)]).toEqual([['gtinTwice'], ['gtinTwice']]);
  });

  it('compares every GTIN a product lists, and one listed twice by one product is not shared', () => {
    const many = product(kind, 'B', 2, (p) => { p.ProductIdentification.ProductGtin = [gtin(2), gtin(2), gtin(1)]; });
    const result = run(request(kind, [product(kind, 'A', 1), many, product(kind, 'C', 3, (p) => { p.ProductIdentification.ProductGtin = [gtin(3), gtin(3)]; })]));
    expect([codes(result, 0), codes(result, 1), codes(result, 2)]).toEqual([['gtinTwice'], ['gtinTwice'], []]);
  });

  it('names the numbers of the row ids that no product has, and refuses two spellings of one', () => {
    const result = run(request(kind, [product(kind, 'A', 1)], { rowIds: readRowIds({ 'A-l': 'A1' }, 'ids') }));
    expect(result.report.notes).toEqual([expect.stringContaining('"A-l"')]);
    expect(() => readRowIds({ 'K\u00e4': 'a', 'Ka\u0308': 'b' }, 'ids')).toThrow(/two spellings/);
  });

  it('makes a row id of a number with digits first, and refuses one it cannot use', () => {
    const products = [product(kind, '4005176', 1), product(kind, 'true', 2)];
    const result = run(request(kind, products));
    expect(Object.keys(rowsOf(result))).toEqual(['r4005176']);
    expect(codes(result, 1)).toEqual(['rowId']);
  });
});

describe('what a row changes or leaves out is in the report (LTplus-AG/ifcx-param#94)', () => {
  const kind = 'charging-device';
  it('keeps decimals exact, past what a double holds', () => {
    const result = run(request(kind, [product(kind, 'A', 1, (p) => { at(p, 'EF000049', 0).EtimValueNumeric = '0150.1000'; at(p, 'EF002136').EtimValueNumeric = '7.4001'; at(p, 'EF008200').EtimValueRangeLower = '2.5001'; })]));
    expect(rowsOf(result).A).toMatchObject({ depth: mm('150.1'), power: { q: '7.4001', u: 'kW' }, conductorMin: { q: '2.5001', u: 'mm2' } });

  });

  it('keeps 16 digits, which a double would change, and turns their sign', () => {
    const digits = '927720283178.4173';
    expect(String(Number(digits))).not.toBe(digits);
    const definition = fixture('charging-device') as { inputs: Record<string, { range?: unknown }>; checks: Record<string, { severity?: string }> };
    for (const id of ['power', 'cableY']) delete definition.inputs[id]!.range;
    definition.checks.cablePointInside!.severity = 'warning';
    const far = product(kind, 'A', 1, (p) => { at(p, 'EF002136').EtimValueNumeric = digits; Object.assign(at(p, 'EF010979', 0), point('0', digits, '0')); });
    const result = importEtim(request(kind, [far], { definition }), withDocument(() => ({ runCase: () => ({ pass: true }) })));
    expect(result.report.rows[0]!.problems).toEqual([]);
    expect(rowsOf(result).A).toMatchObject({ power: { q: digits, u: 'kW' }, cableY: mm(`-${digits}`) });
  });

  it('reads zero as not stated only where the profile says so', () => {
    const result = run(request(kind, [product(kind, 'A', 1, (p) => {
      at(p, 'EF002136').EtimValueNumeric = '0';
      at(p, 'EF003840').EtimValueRangeLower = '0';
      Object.assign(at(p, 'EF010979', 0), point('0', '0.0', '0'));
    })]));
    expect(rowsOf(result).A).toMatchObject({ power: null, voltageMin: null, voltageMax: { q: '415', u: 'V' }, cableX: null, cableY: null, cableZ: null });
    expect(notes(result).filter((c) => c === 'zero')).toHaveLength(3);
    // One part that is not zero makes the others real zeros.
    const some = run(request(kind, [product(kind, 'A', 1, (p) => { Object.assign(at(p, 'EF010979', 0), point('0', '0', '20')); })]));
    expect(rowsOf(some).A).toMatchObject({ cableX: mm('0'), cableY: mm('0'), cableZ: mm('20') });
  });

  it('takes the sizes of a flange, with a zero angle, only from a product with a flange', () => {
    const flange = (connection: string) => (p: TestProduct) => {
      const port = p.EtimClassification[0]!.EtimModellingPorts[1]!.EtimModellingFeatures;
      at(p, 'EF000443', 1).EtimValueCode = connection;
      const sizes = { EF021531: '115', EF010525: '16', EF021643: '85', EF021780: '14', EF021779: '4.0', EF010524: '0' };
      port.push(...Object.entries(sizes).map(([EtimFeatureCode, EtimValueNumeric]) => ({ EtimFeatureCode, EtimValueNumeric })));
    };
    const result = run(request('expansion-vessel', [product('expansion-vessel', 'F', 1, flange('EV000106')), product('expansion-vessel', 'T', 2, flange('EV020238'))]));
    expect(rowsOf(result).F).toMatchObject({ flangeDiameter: mm('115'), boltCount: 4, boltAngle: { q: '0', u: 'deg' } });
    expect(notes(result, 0)).toContain('zeroKept');
    expect(rowsOf(result).T).toMatchObject({ flangeDiameter: null, boltCount: null, boltAngle: null });
    // Each of the six is reported, the zero angle too.
    expect(notes(result, 1).filter((c) => c === 'condition')).toHaveLength(6);
    expect(notes(result, 1)).not.toContain('zeroKept');
  });

  it('counts a conditional zero only once against the shared note limit (#15851)', () => {
    const kind = 'expansion-vessel';
    const input = request(kind, [
      product(kind, 'Thread', 1, (p) => {
        p.EtimClassification[0]!.EtimModellingPorts[1]!.EtimModellingFeatures.push({ EtimFeatureCode: 'EF010524', EtimValueNumeric: '0' });
      }),
      product(kind, 'Next', 2, (p) => {
        // More than the ten notes kept for each product even when the shared budget runs out.
        p.ProductDetails.ProductDescriptions = Array.from({ length: 13 }, () => ({ DescriptionLanguage: 'en-GB', MinimalProductDescription: 'again' }));
      }),
    ]);
    const { report } = run(input);
    expect(report.counts.written).toBe(2);
    expect(report.rows[0]!.notes.map((n) => n.code)).toContain('condition');
    const limits = { problems: 1_000, notes: report.counts.notes };
    expect(importEtim(input, evaluator, limits).report.rows).toEqual(report.rows);
    expect(() => importEtim(input, evaluator, { ...limits, notes: limits.notes - 1 })).toThrow(/no room for/);
  });

  it('counts one omitted note when even the zero would be past the limit (#15851)', () => {
    const kind = 'expansion-vessel';
    const thread = product(kind, 'Thread', 1, (p) => {
      p.EtimClassification[0]!.EtimModellingPorts[1]!.EtimModellingFeatures.push({ EtimFeatureCode: 'EF010524', EtimValueNumeric: '0' });
      for (let i = 0; i < 10; i++) p.EtimClassification.push({ ...p.EtimClassification[0]!, EtimClassCode: `EC90000${i}`, EtimModellingClassCode: `MC90000${i}` });
    });
    // A refused product may have a truncated report.
    const input = request(kind, [thread], { rowIds: new Map([['Thread', 'bad id']]) });
    const { report } = importEtim(input, evaluator, { problems: 1_000, notes: 10 });
    expect(report.rows[0]!.written).toBe(false);
    expect(report.counts.notes).toBe(11);
    expect(report.rows[0]!.notes.at(-1)).toEqual({ code: 'more', message: 'and 1 more' });
  });

  it('maps the five statuses to two', () => {
    const all = ['ACTIVE', 'OBSOLETE', 'PRE-LAUNCH', 'ON HOLD', 'PLANNED WITHDRAWAL'];
    const result = run(request(kind, all.map((status, i) => product(kind, `S${i}`, i + 1, (p) => { p.ProductDetails.ProductStatus = status; }))));
    expect(all.map((_, i) => rowsOf(result)[`S${i}`]!.status)).toEqual(['active', 'discontinued', 'active', 'active', 'active']);
    expect(all.map((_, i) => notes(result, i).includes('status'))).toEqual([false, false, true, true, true]);
  });

  it('writes a successor that has a row, and reports one that has none', () => {
    const to = (...numbers: string[]) => (p: TestProduct) => { p.ProductRelations = [{ RelationType: 'SUCCESSOR', RelatedProducts: numbers.map((n) => ({ RelatedManufacturerProductNumber: n })) }]; };
    const products = [
      product(kind, 'OLD', 1, to('NEW')), product(kind, 'NEW', 2), product(kind, 'LOST', 3, to('REFUSED')), product(kind, 'SELF', 4, to('SELF')),
      product(kind, 'MANY', 5, to('NEW', 'OLD')), product(kind, 'ELSEWHERE', 6, to('X-1')), product(kind, 'REFUSED', 7, refusals[0]![2]),
    ];
    const result = run(request(kind, products, { rowIds: readRowIds({ 'X-1': 'muster.example/test/other-catalog#X1' }, 'ids') }));
    const successor = Object.fromEntries(Object.entries(rowsOf(result)).map(([id, row]) => [id, row.successor]));
    expect(successor).toEqual({ OLD: 'NEW', NEW: null, LOST: null, SELF: null, MANY: null, ELSEWHERE: 'muster.example/test/other-catalog#X1' });
    expect(result.report.rows.filter((r) => r.notes.some((n) => n.code === 'successor')).map((r) => r.article)).toEqual(['LOST', 'SELF', 'MANY']);
  });

  it('lists features it does not import, values without one, and texts it cannot place', () => {
    const result = run(request(kind, [product(kind, 'A', 1, (p) => {
      p.EtimClassification[0]!.EtimFeatures.push({ EtimFeatureCode: 'EF999999', EtimValueLogical: true });
      const power = at(p, 'EF002136');
      delete power.EtimValueNumeric;
      power.ReasonNoValue = 'UN';
      p.ProductIdentification.ProductGtin = [gtin(1), gtin(2)];
      (p.ProductDetails.ProductDescriptions as unknown[]).push({ MinimalProductDescription: 'again' });
    })]));
    expect(notes(result)).toEqual(expect.arrayContaining(['notImported', 'noValue', 'gtinMany', 'text', 'unconfirmed']));
    expect(rowsOf(result).A).toMatchObject({ power: null, gtin: null, name: { 'en-GB': 'Test product 1' } });
  });
});

describe('what a product says beside the class (LTplus-AG/ifcx-param#94)', () => {
  const kind = 'charging-device';
  const messages = (result: ImportResult, code: string) => result.report.rows[0]!.notes.filter((n) => n.code === code).map((n) => n.message);
  it('reports another classification by class and version, and does not read it', () => {
    const result = run(request(kind, [product(kind, 'A', 1, (p) => { p.EtimClassification.unshift(ONLY_PRODUCT_CLASS as never, { ...ONLY_PRODUCT_CLASS, EtimClassCode: 'EC002883', EtimClassVersion: 2 } as never); })]));
    expect(result.report.rows[0]!.problems).toEqual([]);
    expect(messages(result, 'classNotRead')).toEqual([expect.stringContaining('EC000001 version 7'), expect.stringContaining('EC002883 version 2')]);
  });

  it('lists the features it does not read in one note, so that every change stays in the report', () => {
    const products = Array.from({ length: 2 }, (_, i) => product(kind, `P${i}`, i + 1, (p) => {
      for (let f = 0; f < 100; f++) p.EtimClassification[0]!.EtimFeatures.push({ EtimFeatureCode: `EF9${String(f).padStart(5, '0')}`, EtimValueLogical: true });
      p.ProductDetails.ProductStatus = 'PLANNED WITHDRAWAL';
    }));
    const { rows } = run(request(kind, products)).report;
    expect(messages({ report: { rows: [rows.at(-1)!] } } as ImportResult, 'notImported')).toEqual([expect.stringMatching(/^100 features are not imported: EF900000, .* and 50 more$/)]);
    expect(rows.filter((r) => !r.notes.some((n) => n.code === 'status') || r.notes.some((n) => n.code === 'more'))).toEqual([]);
  });

  it('stops when a row would be written with changes that the report cannot list', () => {
    const texts = (n: number) => (p: TestProduct) => { p.ProductDetails.ProductDescriptions = Array.from({ length: n }, () => ({ DescriptionLanguage: 'en-GB', MinimalProductDescription: 'again' })); };
    expect(run(request(kind, [product(kind, 'A', 1, texts(900))])).report.rows[0]!.notes.length).toBeGreaterThan(898);
    expect(() => run(request(kind, [product(kind, 'A', 1, texts(1_100))]))).toThrow(/no room for [0-9]+ notes about the product "A"\. It lists up to 1000 notes for one product, .* Take this product out of the file$/);
    expect(() => importEtim(request(kind, [product(kind, 'B', 2, texts(20))]), evaluator, { problems: 1_000, notes: 5 })).toThrow(/no room for [0-9]+ notes about the product "B"\. It lists up to 5 notes for all products, .* Split the file$/);
    // Past both limits, a split of the file would not help.
    expect(() => importEtim(request(kind, [product(kind, 'B', 2, texts(1_100))]), evaluator, { problems: 1_000, notes: 5 })).toThrow(/ Take this product out of the file$/);
    // A refused row writes no change, so its report may be cut.
    const refused = run(request(kind, [product(kind, 'A', 1, (p) => { texts(1_100)(p); delete at(p, 'EF000008', 0).EtimValueNumeric; }), product(kind, 'B', 2)])).report;
    expect(refused.rows.map((r) => [r.written, r.notes.at(-1)!.code])).toEqual([[false, 'more'], [true, expect.not.stringMatching('more')]]);
  });

  it('says that a product was read in another version the profile accepts', () => {
    const result = run(request(kind, [product(kind, 'A', 1, (p) => { p.EtimClassification[0]!.EtimClassVersion = 5; })]));
    expect(messages(result, 'classVersion')).toEqual([expect.stringMatching(/version 5.*version 4/)]);
  });

  it('reports a product that ends before it starts', () => {
    const result = run(request(kind, [product(kind, 'A', 1, (p) => { Object.assign(p.ProductIdentification, { ProductValidityDate: '2026-02-01', ProductObsolescenceDate: '2025-02-01' }); })]));
    expect(messages(result, 'dates')).toHaveLength(1);
    expect(rowsOf(result).A).toMatchObject({ validFrom: '2026-02-01', validTo: '2025-02-01' });
  });
});

describe('readings that the user has to accept (LTplus-AG/ifcx-param#94)', () => {
  it.each([['charging-device', 'axes'], ['duct-valve', 'inlet'], ['expansion-vessel', 'height']] as [Kind, string][])('%s asks for %s and writes nothing before', (kind, id) => {
    const result = run(request(kind, [product(kind, 'A', 1)], { accept: [] }));
    expect(codes(result)).toEqual(['reading']);
    expect(result.report.questions).toMatchObject([{ id, rows: 1, answer: `--accept ${id}` }]);
    expect(result.report.readings.find((r) => r.id === id)!.state).toBe('open');
    expect(result.files).toBeNull();
  });

  it('asks about the axes only for a point that a wrong sign would move', () => {
    const upright = product('charging-device', 'A', 1, (p) => { Object.assign(at(p, 'EF010979', 0), point('0', '0', '20')); });
    const result = run(request('charging-device', [upright, product('charging-device', 'B', 2)], { accept: [] }));
    expect([codes(result, 0), codes(result, 1)]).toEqual([[], ['reading']]);
    expect(notes(result, 0)).toContain('unconfirmed');
  });

  it('remembers an answer for one maker, one class and one text', () => {
    const valve = (change: Partial<ImportRequest>) => request('duct-valve', [product('duct-valve', 'A', 1)], change);
    const { answers } = run(valve({}));
    expect(answers).toMatchObject([{ manufacturer: MAKER, class: 'MC000092', version: '3', id: 'inlet' }]);
    expect(run(valve({ accept: [], answers })).report.counts.written).toBe(1);
    for (const other of [{ manufacturer: 'Another' }, { class: 'MC000481' }, { reading: 'Port 2 is the inlet.' }, { version: '2' }, { id: 'outlet' }]) {
      expect(run(valve({ accept: [], answers: answers.map((a) => ({ ...a, ...other })) })).report.counts.written).toBe(0);
    }
    expect(mergeAnswers(answers, answers)).toEqual(answers);
  });

  it('refuses an answer to a question the profile does not ask', () => {
    expect(() => run(request('duct-valve', [product('duct-valve', 'A', 1)], { accept: ['axes'] }))).toThrow(/asks for inlet/);
  });
});

const inCentimetres = () => {
  const definition = fixture('charging-device') as { inputs: Record<string, { displayUnit?: string }> };
  definition.inputs.width!.displayUnit = 'cm';
  return definition;
};
/** The width in kilograms, in the profile too, and the power in volts. */
const inOtherUnits = (change: { input?: string; property?: string }) => {
  const [definition, profile] = [fixture('charging-device'), fixture('profiles/charging-device')] as [
    { inputs: Record<string, { displayUnit?: string }>; properties: Record<string, { displayUnit?: string }> }, { features: { to?: unknown; unit?: string }[] }];
  if (change.input) {
    definition.inputs.width!.displayUnit = change.input;
    profile.features.find((f) => f.to === 'width')!.unit = change.input;
  }
  if (change.property) definition.properties['org.example::prop::ConnectedPower']!.displayUnit = change.property;
  return { definition, profile };
};
const acceptsMore = () => {
  const profile = fixture('profiles/charging-device') as { classes: { modelling: { alsoAccepted?: string[] } } };
  profile.classes.modelling.alsoAccepted = ['2'];
  return profile;
};
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** 8,000 texts of 80 characters that take four bytes each. */
const longTexts = (p: TestProduct) => {
  p.ProductDetails.ProductDescriptions = Array.from({ length: 8_000 }, (_, i) => ({
    DescriptionLanguage: `${letters[Math.floor(i / 676)]!.toLowerCase()}a-${letters[Math.floor(i / 26) % 26]}${letters[i % 26]}`, MinimalProductDescription: '\u{1f529}'.repeat(80),
  }));
};

describe('an import that cannot start (LTplus-AG/ifcx-param#94)', () => {
  const kind = 'charging-device';
  const one = [product(kind, 'A', 1)];
  it.each([
    ['another version of the format', { catalogue: catalogue(one, { SchemaVersion: '1.1' }) }, /SchemaVersion/],
    ['a file of changes', { catalogue: catalogue(one, { CatalogueType: 'CHANGE' }) }, /FULL/],
    ['no product of the class', { catalogue: catalogue([product('duct-valve', 'A', 1)]) }, /no product of EC002883/],
    ['a profile for another definition', { definition: fixture('duct-valve') }, /does not fit/],
    ['a profile of another format', { profile: { ...fixture(`profiles/${kind}`), format: 'ifcx-param-etim-profile/1' } }, /format/],
    ['a member of the profile that this version does not know', { profile: { ...fixture(`profiles/${kind}`), extra: 1 } }, /extra/],
    ['a reference definition used as the definition of the maker', { copy: undefined }, /--id/],
    ['a maker who is not in the file', { maker: 'Another' }, /Another/],
  ] as [string, Partial<ImportRequest>, RegExp][])('%s', (_, change, message) => {
    const attempt = () => run(request(kind, one, change));
    expect(attempt).toThrow(InputError);
    expect(attempt).toThrow(message);
  });

  it.each([
    ['a member outside the products that the schema does not know', { catalogue: catalogue(one, { Suplier: [] }) }, /"Suplier" is not in the schema/],
    ['a member of the supplier that the schema does not know', { catalogue: catalogue([], { Supplier: [{ SupplierName: MAKER, Product: one, Products: [] }] }) }, /\/Supplier\/0\/"Products"/],
    ['no id of the catalogue', { catalogue: catalogue(one, { CatalogueId: undefined }) }, /CatalogueId/],
    ['an input in another unit than the profile', { definition: inCentimetres() }, /another unit/],
    ['an input shown in a unit of something else', inOtherUnits({ input: 'kg' }), /displayUnit that does not fit the value: the input width \("kg"\)$/],
    ['a property shown in a unit of something else', inOtherUnits({ property: 'V' }), /displayUnit that does not fit the value: the property example\.muster::prop::ConnectedPower \("V"\)$/],
    ['a profile that accepts other versions of the modelling class', { profile: acceptsMore() }, /alsoAccepted/],
    ['more products of the class than one import takes', { catalogue: { ...catalogue([]), Supplier: [{ SupplierName: MAKER, Product: Array.from({ length: 50_001 }, () => ({ EtimClassification: null })) }] } }, /more than 50000 products/],
    ['more rows than a package holds', { catalogue: catalogue(Array.from({ length: 10_001 }, (_, i) => product(kind, `A${i}`, i + 1))) }, /10001 rows are more than the 10000/],
    ['more bytes than a package holds', { catalogue: catalogue([product(kind, 'A', 1, longTexts), product(kind, 'B', 2, longTexts)]) }, /package of 2 rows .* larger than 4194304 bytes, which hold about 1 of them/],
  ] as [string, Partial<ImportRequest>, RegExp][])('%s', (_, change, message) => {
    const attempt = () => run(request(kind, one, change));
    expect(attempt).toThrow(InputError);
    expect(attempt).toThrow(message);
  });

  it('takes two spellings of one maker for one, in the file, the option and the answers', () => {
    const spelt = (article: string, serial: number, name: string) => product(kind, article, serial, (p) => { p.ProductIdentification.ManufacturerName = name; });
    const two = [spelt('A', 1, 'M\u00fcller'), spelt('B', 2, 'Mu\u0308ller')];
    const result = run(request(kind, two, { maker: 'Mu\u0308ller' }));
    expect(result.report).toMatchObject({ manufacturer: 'M\u00fcller', counts: { written: 2, refused: 0 } });
    expect(result.files!.definition).toContain('"M\u00fcller"');
    expect(readAnswers({ format: ANSWERS_FORMAT, answers: result.answers.map((a) => ({ ...a, manufacturer: 'Mu\u0308ller' })) }, 'answers')).toEqual(result.answers);
  });

  it('asks which maker to import when a file has two, and leaves the other out', () => {
    const two = [...one, product(kind, 'B', 2, (p) => { p.ProductIdentification.ManufacturerName = 'Beispiel Zweitwerke'; })];
    expect(() => run(request(kind, two))).toThrow(/--maker/);
    const result = run(request(kind, two, { maker: 'Beispiel Zweitwerke' }));
    expect(Object.keys(rowsOf(result))).toEqual(['B']);
    expect(result.report.counts).toMatchObject({ otherMakers: 1 });
  });

  it('fills the definition of the maker in a second import, with the same rows', () => {
    const first = run(request(kind, one));
    const second = run(request(kind, one, { copy: undefined, definition: JSON.parse(first.files!.definition!) }));
    expect(second.files).toEqual({ definition: null, package: first.files!.package });
    expect(second.report.definition).toMatchObject({ digest: first.report.definition.digest });
  });
});
