/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { parseIfcx, storedBakeDiagnostics, type IfcxFile } from '@ifc-lite/ifcx';
import { describe, expect, it } from 'vitest';
import { packaged, type Kind } from '../../test/param/package.js';
import { loadEvaluator } from '../param/evaluator.js';
import { InputError } from '../param/json-input.js';
import { runBatch as runParts, type BatchRequest } from './batch.js';
import { checkSupported, readBatchDefinition } from './definition.js';
import { loadKernel, type Bake } from './kernel.js';
import { digestOf, inputsHash } from './scene.js';
import { inputSchema, propertySchema, schemasFor } from './schemas.js';

const [evaluator, bake] = await Promise.all([loadEvaluator(), loadKernel()]);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as Record<string, unknown>;
type Attributes = Record<string, unknown>;

/** The report with every file in memory. */
function runBatch(input: BatchRequest, kernel: Bake = bake) {
  const files: IfcxFile[] = [];
  const report = runParts(input, evaluator, kernel, (file, part) => { files.push(file); return `part ${part}`; });
  return { report, files, file: files[0] ?? null };
}

/** A reference definition with one row for each product number. */
const batch = (kind: Kind, articles: string[], change: Partial<BatchRequest> = {}): BatchRequest =>
  ({ ...packaged(kind, articles), names: { definition: 'definition.json', package: 'package.json' }, timestamp: '2026-01-01T00:00:00Z', ...change });
const attributes = (file: IfcxFile, path: string): Attributes => file.data.find((node) => node.path === path)!.attributes!;
const xOf = (file: IfcxFile, path: string): number => (attributes(file, path)['usd::xformop'] as { transform: number[][] }).transform[3]![0]!;
const rowsIn = (input: BatchRequest) => (input.package as { rows: Record<string, Attributes> }).rows;

/** The wall basin of the kernel tests, with a catalogue of two rows. The second names its own material. */
const basin = (): BatchRequest => {
  const definition = read('../../../../rust/ifcx-kernel/tests/fixtures/wall-basin.json') as { id: string; inputs: Record<string, Attributes>; tables: { sizes: { catalog: string } } };
  const [width, steel] = [definition.inputs.width!.default, 'https://muster.example/materials/STEEL'];
  const columns = { width: { role: 'input' }, material: { role: 'input' } };
  const ceramic = definition.inputs.material!.default;
  return {
    definition,
    package: {
      form: 'canonical', kind: 'package', id: definition.tables.sizes.catalog, version: '1.0.0', for: definition.id, language: 'ifcx-param/1.0',
      licence: 'CC0-1.0', outputGrant: 'ifcx-param-output-1.0', columns, rows: { A: { width, material: ceramic }, B: { width, material: { uri: steel } } },
    },
    names: { definition: 'definition.json', package: 'package.json' }, timestamp: '2026-01-01T00:00:00Z',
  };
};

describe('one file per reference definition (LTplus-AG/ifcx-param#94)', () => {
  it.each([['charging-device', 'IfcElectricFlowStorageDevice', 1], ['duct-valve', 'IfcDamper', 2], ['expansion-vessel', 'IfcTank', 1]] as [Kind, string, number][])('%s opens and resolves without a finding', async (kind, code, ports) => {
    const { report, file } = runBatch(batch(kind, ['MT-100', 'MT-200']));
    expect(report.rows.map((r) => [r.row, r.problems])).toEqual([['MT_100', []], ['MT_200', []]]);
    expect(report).toMatchObject({ counts: { written: 2, refused: 0 }, representations: ['Body'], notes: [] });

    // Read as a reader finds it.
    const bytes = new TextEncoder().encode(JSON.stringify(file));
    const parsed = await parseIfcx(bytes.buffer);
    const { type, occurrence } = report.rows[0]!;
    expect(parsed.entities.getTypeName(parsed.pathToId.get(occurrence!)!)).toBe(code);
    expect(parsed.entities.getTypeName(parsed.pathToId.get(type!)!)).toBe(`${code}Type`);
    expect(new Set(parsed.meshes.map((m) => m.expressId))).toEqual(new Set(report.rows.map((r) => parsed.pathToId.get(r.occurrence!))));
    expect(storedBakeDiagnostics([JSON.parse(JSON.stringify(file)) as IfcxFile])).toEqual([]);

    // The type node is the evaluator's, and the record is of the occurrence.
    expect(attributes(file!, type!)).toMatchObject({ 'bsi::ifc::prop::TypeName': 'MT_100', 'ifcxparam::row': 'MT_100', 'ifcxparam::ref': { digest: report.definition.digest } });
    expect(attributes(file!, type!)).not.toHaveProperty(['ifcxparam::derived']);
    const derived = attributes(file!, occurrence!)['ifcxparam::derived'] as { ports: object; portsDigest: string; dependencies: object };
    expect(derived).toHaveProperty('bakeProfileDigest', expect.stringMatching(/^sha256-[0-9a-f]{64}$/));
    expect(Object.keys(derived.ports)).toHaveLength(ports);
    expect(derived).toMatchObject({ portsDigest: digestOf({ v: 'ifcx-param-ports/1', ports: derived.ports }), dependencies: { definition: report.definition.digest } });

    // It needs nothing from outside, and holds the documents it names.
    expect(file!.imports).toEqual([]);
    const documents = file!.data.flatMap((node) => (typeof node.attributes?.['ifcxparam::definition'] === 'string' ? [node.attributes['ifcxparam::definition']] : []));
    expect(documents.map((text) => (evaluator.digest(text) as { digest: string }).digest)).toEqual([report.definition.digest, report.package.digest]);
  });

  it('sets the objects side by side, and shares one body between rows of one shape', () => {
    const { report, file } = runBatch(batch('duct-valve', ['A', 'B']));
    const x = report.rows.map((r) => xOf(file!, r.occurrence!));
    // The rim is the widest part of the valve, so the second stands more than its duct of 180 mm and the gap away.
    expect(x[1]! - x[0]!).toBeGreaterThan(0.18 + 0.5);
    expect(file!.data.filter((node) => node.attributes?.['ifcxparam::baked'])).toHaveLength(1);
  });

  it('writes the same file again from the same input', () => {
    const again = () => JSON.stringify(runBatch(batch('duct-valve', ['A'])).file);
    expect(again()).toBe(again());
  });
});

describe('which rows are written (LTplus-AG/ifcx-param#94)', () => {
  it('writes the rows named, in the order of the package, and refuses a name it does not find', () => {
    const { report } = runBatch(batch('duct-valve', ['A', 'B', 'C'], { rows: ['C', 'A'] }));
    expect(report.rows.map((r) => r.row)).toEqual(['A', 'C']);
    expect(() => runBatch(batch('duct-valve', ['A'], { rows: ['A', 'X'] }))).toThrow(/has no row "X"/);
  });

  it('refuses a row that fails a check, with nothing of it in the file, and writes the others', () => {
    const input = batch('duct-valve', ['GOOD', 'BAD']);
    for (const id of ['length1', 'length2']) rowsIn(input).BAD![id] = { q: '99', u: 'mm' };
    const { report, file } = runBatch(input);
    expect(report.counts).toEqual({ written: 1, refused: 1 });
    // Each check that fails, where it is and in the words of the definition.
    expect(report.rows.find((r) => r.row === 'BAD')).toMatchObject({ written: false, problems: ['1', '2'].map((end) => (
      { code: 'check', path: `#/checks/end${end}`, message: `the check end${end} fails: At port ${end}, centre to end is not centre to rim plus the insertion length` })) });
    const storey = file!.data.find((node) => Object.hasOwn(node.children ?? {}, 'GOOD'))!;
    expect(Object.keys(storey.children!)).toEqual(['GOOD']);
    expect(file!.data.filter((node) => node.attributes?.['ifcxparam::row'] !== undefined)).toHaveLength(1);

    const none = runBatch({ ...input, rows: ['BAD'] });
    expect(none.file).toBeNull();
  });

  it('stops for a package with a fault, or of another definition', () => {
    const input = batch('duct-valve', ['A']);
    rowsIn(input).A!.diameter = { q: '180', u: 'kg' };
    expect(() => runBatch(input)).toThrow(InputError);
    expect(() => runBatch({ ...input, package: batch('expansion-vessel', ['A']).package })).toThrow(InputError);
    expect(() => runBatch({ ...input, package: input.definition })).toThrow(/not a data package/);
  });
});

describe('one file or more (LTplus-AG/ifcx-param#94)', () => {
  it('goes on in another file when one is full, each complete, with the objects still side by side', async () => {
    const input = batch('duct-valve', ['A', 'B', 'C']);
    const rows = rowsIn(input);
    for (const [row, diameter] of [['B', '200'], ['C', '224']] as const) {
      for (const id of ['diameter', 'dn1', 'dn2']) rows[row]![id] = { q: diameter, u: 'mm' };
    }
    const one = runBatch(input);
    expect(one.report.parts).toEqual([{ part: 1, rows: 3, points: expect.any(Number), file: 'part 1' }]);
    const each = one.report.parts[0]!.points / 3;

    const { report, files } = runBatch({ ...input, maxPoints: each * 2 });
    expect(report.parts).toEqual([{ part: 1, rows: 2, points: each * 2, file: 'part 1' }, { part: 2, rows: 1, points: each, file: 'part 2' }]);
    expect(report.rows.map((r) => r.part)).toEqual([1, 1, 2]);
    expect(report.rows.map((r) => xOf(files[r.part! - 1]!, r.occurrence!))).toEqual(one.report.rows.map((r) => xOf(one.file!, r.occurrence!)));
    // The second file holds the project, the documents and the bodies it needs, and nothing of the first rows.
    expect(files[1]!.data.map((node) => node.path)).toEqual(expect.arrayContaining(one.file!.data.slice(0, 4).map((node) => node.path)));
    expect(storedBakeDiagnostics([files[1]!])).toEqual([]);
    const parsed = await parseIfcx(new TextEncoder().encode(JSON.stringify(files[1])).buffer);
    expect(parsed.meshes.map((m) => m.expressId)).toEqual([parsed.pathToId.get(report.rows[2]!.occurrence!)]);
    expect(files[0]!.header.id).not.toBe(files[1]!.header.id);
    // Split part 2 holds only row C at its offset x, so its header.id must not collide with a standalone --rows C run at x=0.
    const standalone = runBatch({ ...input, rows: ['C'] });
    expect(files[1]!.header.id).not.toBe(standalone.file!.header.id);

    // Sub-millimetre differences in earlier parts that change a later part's rounded translation also produce distinct header.ids.
    const subMm = batch('charging-device', ['A', 'B', 'C']);
    const subRows = rowsIn(subMm);
    subRows.A!.width = { q: '310.1', u: 'mm' };
    subRows.B!.width = { q: '310.4', u: 'mm' };
    subRows.C!.width = { q: '310.6', u: 'mm' };
    const ac = runBatch({ ...subMm, rows: ['A', 'C'], maxPoints: 1 });
    const bc = runBatch({ ...subMm, rows: ['B', 'C'], maxPoints: 1 });
    expect(xOf(ac.files[1]!, ac.report.rows[1]!.occurrence!)).not.toBe(xOf(bc.files[1]!, bc.report.rows[1]!.occurrence!));
    expect(ac.files[1]!.header.id).not.toBe(bc.files[1]!.header.id);
  });

  it('holds a body in each file that needs it, also when an earlier file has it', () => {
    const input = batch('duct-valve', ['A', 'B', 'C']);
    const { report, files } = runBatch({ ...input, maxPoints: 1 });
    expect(report.parts.map((part) => part.points)).toEqual([report.parts[0]!.points, report.parts[0]!.points, report.parts[0]!.points]);
    for (const [i, file] of files.entries()) {
      const occurrence = file.data.find((node) => node.path === report.rows[i]!.occurrence)!;
      expect(attributes(file, occurrence.children!.Body!)).toHaveProperty(['usd::usdgeom::mesh']);
    }
  });

  it('counts UTF-8 property bytes and the final newline even when the mesh is shared', () => {
    const input = batch('duct-valve', ['A', 'B', 'C']);
    const pack = input.package as { columns: Attributes };
    pack.columns.label = { role: 'property', type: 'string', property: 'example.muster::prop::Label', uri: 'https://muster.example/prop/Label' };
    for (const row of Object.values(rowsIn(input))) row.label = 'Ä水'.repeat(64);
    const bytes = (file: IfcxFile) => Buffer.byteLength(JSON.stringify(file)) + 1;
    const full = bytes(runBatch(input).file!);
    expect(runBatch({ ...input, maxFileBytes: full }).files).toHaveLength(1);
    const { files, report } = runBatch({ ...input, maxFileBytes: full - 1 });
    expect(files.map(bytes).every(size => size < full)).toBe(true);
    expect(report.parts.map(part => part.rows)).toEqual([2, 1]);
    expect(files.flatMap(file => storedBakeDiagnostics([file]))).toEqual([]);
    expect(() => runBatch({ ...input, maxFileBytes: 1 })).toThrow(/row A cannot fit/);
  });

  it('counts a body that rows share once', () => {
    const input = batch('duct-valve', ['A', 'B', 'C']);
    const { points } = runBatch({ ...input, rows: ['A'] }).report.parts[0]!;
    expect(runBatch({ ...input, maxPoints: points }).report.parts).toEqual([{ part: 1, rows: 3, points, file: 'part 1' }]);
  });

  it('keeps the ids of the products between versions of a package, and gives another file id for a version or other rows', () => {
    const input = batch('duct-valve', ['A', 'B']);
    const next = { ...input, package: { ...(input.package as object), version: '2026.2.0' } };
    const other = { ...input, package: { ...(input.package as object), version: '2026.2.0' }, rows: ['A'] };
    const [a, b, c] = [runBatch(input), runBatch(next), runBatch(other)];
    const ids = ({ report }: typeof a) => report.rows.map((r) => [r.type, r.occurrence]);
    expect(ids(b)).toEqual(ids(a));
    expect(ids(c)).toEqual(ids(a).slice(0, 1));
    expect(new Set([a, b, c].map(({ file }) => file!.header.id)).size).toBe(3);
  });
});

describe('what a property measures (LTplus-AG/ifcx-param#94)', () => {
  let notes: string[] = [];
  /** The quantity kind of each number among the properties, by the last part of its key. */
  const kinds = (input: BatchRequest) => {
    const { report, file } = runBatch(input);
    notes = report.notes;
    const written = { ...attributes(file!, report.rows[0]!.type!), ...attributes(file!, report.rows[0]!.occurrence!) };
    return Object.fromEntries(Object.keys((input.definition as { properties: object }).properties).filter((key) => typeof written[key] === 'number')
      .map((key) => [key.split('::').at(-1), (file!.schemas[key] as { value: { quantityKind?: string } }).value.quantityKind]));
  };

  it.each([
    ['charging-device', { Width: 'Length', Height: 'Length', Depth: 'Length' }],
    ['duct-valve', { InsertLength1: 'Length', InsertLength2: 'Length', InstalledLength: 'Length', OuterDiameter: 'Length', TotalLength: 'Length' }],
    ['expansion-vessel', { BodyDiameter: 'Length', Content: 'Volume', GreatestPressure: 'Pressure' }],
  ] as [Kind, Record<string, string>][])('%s: a size has its quantity kind, also without a displayUnit', (kind, expected) => {
    const found = kinds(batch(kind, ['A']));
    expect(found).toMatchObject(expected);
    expect(Object.values(found)).not.toContain(undefined);
    expect(notes).toEqual([]);
  });

  it('goes by the expression', () => {
    const input = batch('duct-valve', ['A']);
    const definition = input.definition as Attributes;
    delete definition.flex; // its cases expect the properties replaced here
    definition.properties = {
      'org.example::prop::Section': { expr: '= diameter * diameter', when: '= diameter > plate' },
      'org.example::prop::property': '= diameter * diameter * diameter',
      'org.example::prop::Ratio': '= diameter / length1',
      'org.example::prop::Fourth': '= diameter * diameter * diameter * diameter',
      'org.example::prop::Two': '= 2',
      'org.example::prop::Wide': '= diameter > length1',
    };
    expect(kinds(input)).toEqual({ Section: 'Area', property: 'Volume', Ratio: undefined, Fourth: undefined, Two: undefined });
    expect(notes).toEqual([]);
  });

  it('checks stock counts, lengths and plain reals independently of truncated comparisons', () => {
    const input = batch('duct-valve', ['A']);
    const definition = input.definition as Attributes;
    delete definition.flex;
    const areas = Array.from({ length: 1100 }, (_, i) => [`org.example::prop::Area${i}`, '= diameter * diameter']);
    const count = 'bsi::ifc::prop::NumberOfStoreys';
    const width = 'bsi::ifc::prop::Width';
    const station = 'bsi::ifc::prop::Station';
    const properties = Object.fromEntries([...areas, [count, '= 2'], [width, '= diameter'], [station, '= diameter / length1']]);
    definition.properties = properties;
    const { file, report } = runBatch(input);
    expect(file!.schemas).toMatchObject({
      [count]: { value: { dataType: 'Integer' } }, [width]: { value: { quantityKind: 'Length' } }, [station]: { value: { dataType: 'Real' } },
    });
    expect(attributes(file!, report.rows[0]!.type!)[count]).toBe(2);
    properties[station] = '= diameter';
    expect(() => runBatch(input)).toThrow(/Station does not match a stock IFC property/);
  });

  it('guesses no kind when the evaluator does not list every property that does not fit, and says so', () => {
    const input = batch('duct-valve', ['A']);
    const definition = input.definition as Attributes;
    delete definition.flex;
    // It lists 1,000. As lengths these areas are too many, and as areas the one length is not.
    const areas = Array.from({ length: 1100 }, (_, i) => [`org.example::prop::Area${i}`, '= diameter * diameter']);
    definition.properties = Object.fromEntries([...areas, ['org.example::prop::Size', '= diameter']]);
    const { Size, ...others } = kinds(input);
    expect([Size, new Set(Object.values(others)), Object.keys(others).length]).toEqual([undefined, new Set(['Area']), 1100]);
    expect(notes).toEqual([expect.stringMatching(/may lack a quantity kind/)]);
  });
});

describe('what ifcx-param refuses to read (LTplus-AG/ifcx-param#94)', () => {
  const columns = (input: BatchRequest) => (input.package as { columns: Record<string, Attributes> }).columns;
  const definition = (input: BatchRequest) => input.definition as { inputs: Record<string, Attributes>; properties: Record<string, unknown> };
  const weight = { role: 'property', type: 'mass', property: 'example.muster::prop::Weight', uri: 'https://muster.example/prop/Weight' };

  // ifcx-param 0.6 checks the display unit while loading the definition or package.
  const wrongDimension = 'a unit of another dimension than the value';
  const count = 'an integer is a count and has no unit';
  const fault = (path: string, reason: string) => `#/${path}/displayUnit load at /${path}/displayUnit: ${reason} (load)`;
  const invalidDefinition = (reason: string, ...paths: string[]) =>
    `definition.json does not load:\n  ${paths.map(path => fault(path, reason)).join('\n  ')}`;
  const invalidColumn = (reason: string, key: string) =>
    `the package is refused as a whole: ${fault(`columns/${key}`, reason)}`;

  it.each([
    ['an input', (input) => { definition(input).inputs.diameter!.displayUnit = 'kg'; }, invalidDefinition(wrongDimension, 'inputs/diameter')],
    ['an integer', (input) => { definition(input).inputs.count = { type: 'integer', default: 1, displayUnit: 'mm' }; }, invalidDefinition(count, 'inputs/count')],
    ['an integer, also the 1', (input) => { definition(input).inputs.count = { type: 'integer', default: 1, displayUnit: '1' }; }, invalidDefinition(count, 'inputs/count')],
    ['an integer in a column, also the 1', (input) => { columns(input).count = { ...weight, type: 'integer', displayUnit: '1' }; }, invalidColumn(count, 'count')],
    ['an integer among the properties, also the 1', (input) => { Object.assign(definition(input).properties, {
      'org.example::prop::Ends': { expr: '= 2', displayUnit: '1' }, 'org.example::prop::Ratio': { expr: '= diameter / length1', displayUnit: '1' }, 'org.example::prop::Whole': { expr: '= round(diameter / length1)', displayUnit: '1' },
    }); }, invalidDefinition(count, 'properties/org.example::prop::Ends', 'properties/org.example::prop::Whole')],
    ['a property', (input) => { definition(input).properties['org.example::prop::Speed'] = { expr: '= diameter / 1 s', displayUnit: 'm3/h' }; }, invalidDefinition(wrongDimension, 'properties/org.example::prop::Speed')],
    ['a column of a table in the definition', (input) => { (input.definition as { tables: Attributes }).tables.extra = {
      mustMatchRow: false, columns: { plate: { role: 'input' }, size: { role: 'property', type: 'length', property: 'org.example::prop::Extra', uri: 'https://muster.example/prop/Extra', displayUnit: 'kg' } },
      rows: { a: { plate: { q: '1', u: 'mm' }, size: { q: '2', u: 'mm' } } },
    }; }, invalidDefinition(wrongDimension, 'tables/extra/columns/size')],
    ['a column', (input) => { columns(input).weight = { ...weight, displayUnit: 'l' }; }, invalidColumn(wrongDimension, 'weight')],
  ] as [string, (input: BatchRequest) => void, string][])('a displayUnit of something else on %s', (_, change, message) => {
    const input = batch('duct-valve', ['A']);
    delete (input.definition as Attributes).flex;
    change(input);
    expect(() => runBatch(input)).toThrow(new InputError(message));
  });

  it('but writes every displayUnit that fits, a compound one and the 1 too', () => {
    const input = batch('duct-valve', ['A']);
    delete (input.definition as Attributes).flex;
    definition(input).inputs.diameter!.displayUnit = 'in';
    definition(input).inputs.share = { type: 'dimensionless', default: { q: '0.5', u: '1' }, displayUnit: '1' };
    Object.assign(definition(input).properties, {
      'org.example::prop::Speed': { expr: '= diameter / 1 s', displayUnit: 'm/s' }, 'org.example::prop::Ratio': { expr: '= diameter / length1', displayUnit: '1' },
    });
    columns(input).weight = { ...weight, displayUnit: 'g' };
    expect(runBatch(input).report.counts).toEqual({ written: 1, refused: 0 });
  });

  it('a text that is not in Unicode form NFC: everything is stored in that form', () => {
    const name = 'Mu\u0308ller';
    const input = basin();
    const material = `https://muster.example/materials/${name}`;
    columns(input).articleNumber = { role: 'article' };
    columns(input).colour = { role: 'property', type: 'string', property: `example.muster::prop::${name}`, uri: 'https://muster.example/prop/Colour' };
    Object.assign(rowsIn(input).A!, { articleNumber: name, colour: name, material: { uri: material } });
    const { report, file } = runBatch(input);
    expect(report.rows.map((r) => r.problems)).toEqual([[], []]);
    const text = JSON.stringify(file);
    expect(text).toContain(material.normalize('NFC'));
    expect(text).toBe(text.normalize('NFC'));

    const source = batch('duct-valve', ['A']);
    (source.definition as Attributes).label = { en: name };
    const labelled = JSON.stringify(runBatch(source).file);
    expect(labelled).toContain(name.normalize('NFC'));
    expect(labelled).toBe(labelled.normalize('NFC'));
  });

  it('an object that is resized while its type names a row: no object has a value of its own', () => {
    const { report, file } = runBatch(batch('duct-valve', ['A', 'B']));
    for (const { type, occurrence } of report.rows) {
      expect(Object.keys(attributes(file!, type!))).toContain('ifcxparam::row');
      expect(Object.keys(attributes(file!, occurrence!)).filter((key) => key.startsWith('ifcxparam::value::'))).toEqual([]);
    }
  });
});

describe('what a row holds beside its sizes (LTplus-AG/ifcx-param#94)', () => {
  it('refuses to redefine a stock length with a mass column or a boolean expression', () => {
    const input = batch('duct-valve', ['A']);
    const pack = input.package as { columns: Attributes };
    const key = 'bsi::ifc::prop::Width';
    pack.columns.weight = { role: 'property', type: 'mass', property: key };
    rowsIn(input).A!.weight = { q: '2500', u: 'g' };
    expect(() => runBatch(input)).toThrow(/Width does not match a stock IFC property/);
    const computed = batch('duct-valve', ['A']);
    const definition = computed.definition as { properties: Attributes };
    definition.properties[key] = '= diameter > diameter';
    expect(() => runBatch(computed)).toThrow(/Width does not match a stock IFC property/);
  });

  it('writes a property column of the package on the type, with its schema', async () => {
    const input = batch('duct-valve', ['A', 'B']);
    const pack = input.package as { columns: Record<string, unknown> };
    pack.columns.colour = { role: 'property', type: 'string', property: 'example.muster::prop::Colour', uri: 'https://muster.example/prop/Colour' };
    pack.columns.weight = { role: 'property', type: 'mass', property: 'example.muster::prop::Weight', uri: 'https://muster.example/prop/Weight' };
    Object.assign(rowsIn(input).A!, { colour: 'red', weight: { q: '2500', u: 'g' } });
    const { report, file } = runBatch(input);
    expect(attributes(file!, report.rows[0]!.type!)).toMatchObject({ 'example.muster::prop::Colour': 'red', 'example.muster::prop::Weight': 2.5 });
    expect(attributes(file!, report.rows[1]!.type!)).not.toHaveProperty(['example.muster::prop::Colour']);
    expect(file!.schemas).toMatchObject({ 'example.muster::prop::Colour': { value: { dataType: 'String' } }, 'example.muster::prop::Weight': { value: { dataType: 'Real', quantityKind: 'Mass' } } });
    pack.columns.colour = { role: 'property', type: 'path', property: 'example.muster::prop::Colour' };
    expect(() => runBatch(input)).toThrow(/the column colour has the type "path"/);
  });

  it('writes a property that reads handedness on the occurrence, and the others on the type', () => {
    const input = batch('duct-valve', ['A']);
    const definition = input.definition as { properties?: Attributes; derived: Attributes };
    definition.derived.side = { type: 'string', expr: '= if(handedness == "normal", "left", "right")' };
    definition.properties = { ...definition.properties, 'example.muster::prop::Side': '= side', 'example.muster::prop::Across': '= diameter' };
    const { report, file } = runBatch(input);
    const [type, occurrence] = [attributes(file!, report.rows[0]!.type!), attributes(file!, report.rows[0]!.occurrence!)];
    expect(occurrence['example.muster::prop::Side']).toBe('left');
    expect(occurrence['ifcxparam::derived']).toMatchObject({ context: { handedness: 'normal' } });
    expect(type).not.toHaveProperty(['example.muster::prop::Side']);
    expect(type['example.muster::prop::Across']).toBe(0.18);
    expect(occurrence).not.toHaveProperty(['example.muster::prop::Across']);
  });

  it('reports a check that only warns, and writes the row', () => {
    const input = batch('duct-valve', ['A', 'B']);
    rowsIn(input).A!.dn1 = { q: '250', u: 'mm' };
    const { report } = runBatch(input);
    expect(report.rows.map((r) => [r.written, r.problems, r.notes.map((n) => [n.path, n.message])])).toEqual([
      [true, [], [['#/checks/connectionsInside', 'the check connectionsInside fails: A connection is wider than the outer diameter']]], [true, [], []],
    ]);
  });

  it('refuses a row whose warning cannot be computed, and says which', () => {
    const input = batch('duct-valve', ['A', 'B']);
    (input.definition as { checks: Attributes }).checks.x = { severity: 'warning', message: { en: 'unused' }, expr: '= 1 / (diameter / 1mm - 180) > 0' };
    rowsIn(input).B!.diameter = { q: '200', u: 'mm' };
    const [a, b] = runBatch(input).report.rows;
    expect(a).toMatchObject({ written: false, problems: [{ code: 'check', path: '#/checks/x', message: 'the check x only warns, but it cannot be computed' }] });
    expect(b!.problems.map((p) => p.path)).not.toContain('#/checks/x');
  });

  it.each([['of its cell', true], ['of the default of the definition', false]])('writes the material %s, once for each file, and joins the body to it', async (_, column) => {
    const input = basin();
    const pack = input.package as { columns: Attributes; rows: Record<string, Attributes> };
    if (!column) {
      delete pack.columns.material;
      for (const row of Object.values(pack.rows)) delete row.material;
    }
    const { report, file } = runBatch(input);
    expect(report.rows.map((r) => r.problems)).toEqual([[], []]);
    const [first, second] = report.rows.map((r) => Object.entries(attributes(file!, r.type!)).find(([key]) => key.endsWith('::material'))![1] as { ref: string });
    const nodes = file!.data.filter((node) => node.attributes?.['bsi::ifc::material'] !== undefined);
    expect(attributes(file!, first!.ref)['bsi::ifc::material']).toMatchObject({ code: 'CERAMIC' });
    expect(attributes(file!, second!.ref)['bsi::ifc::material']).toMatchObject({ code: column ? 'STEEL' : 'CERAMIC' });
    expect(nodes).toHaveLength(column ? 2 : 1);
    const occurrence = file!.data.find((node) => node.path === report.rows[1]!.occurrence)!;
    const body = file!.data.find((node) => node.path === occurrence.children!.Body)!;
    expect(body.inherits).toEqual({ material: second!.ref });
    const clearance = Object.entries(occurrence.children!).find(([name]) => name.startsWith('Clearance.'))![1]!;
    expect(file!.data.find((node) => node.path === clearance)!.inherits).toBeUndefined();
    expect(storedBakeDiagnostics([file!])).toEqual([]);
  });
});

describe('what the kernel says (LTplus-AG/ifcx-param#94)', () => {
  const one = () => batch('duct-valve', ['A', 'B']);
  it('refuses a row that the kernel does not finish or cannot build', () => {
    const answers = [{ status: 'pending', message: 'over the limit', path: '#' }, { status: 'evaluation-error', message: 'no solid', code: 'kernel' }] as const;
    let i = 0;
    const { report, file } = runBatch(one(), () => answers[i++]!);
    expect(report.rows.map((r) => [r.written, r.problems.map((p) => p.code)])).toEqual([[false, ['pending']], [false, ['kernel']]]);
    expect([file, report.parts]).toEqual([null, []]);
  });

  it('stops as wrong input when evaluator and kernel read different values, or a digest does not fit', () => {
    const changed = (change: (result: Extract<ReturnType<Bake>, { status: 'ok' }>) => object): Bake => (...args) => {
      const result = bake(...args);
      return result.status === 'ok' ? { ...result, ...change(result) } : result;
    };
    const other = 'sha256-0';
    expect(() => runBatch(one(), changed(() => ({ bakeProfileDigest: other })))).toThrow(/different bake profile/);
    expect(() => runBatch(one(), changed(() => ({ sourceHash: other })))).toThrow(InputError);
    expect(() => runBatch(one(), changed(({ children }) => ({ children: children.map((c) => ({ ...c, outputDigest: other })) })))).toThrow(/does not match its own digests/);
    expect(() => runBatch(basin(), changed(({ children }) => ({ children: children.map((c) => ({ ...c, outputDigest: other })) })))).toThrow(/fits no material/);
  });
});

describe('a definition this version cannot write (LTplus-AG/ifcx-param#94)', () => {
  const base = { id: 'muster.example/x', version: '1.0.0', language: 'ifcx-param/1.0', class: 'IfcTank' };
  it.each([
    ['a later language', { language: 'ifcx-param/1.1' }, /1\.1/],
    ['a slot', { inputs: { handle: { type: { slot: 'x' } } } }, /handle.*slot/],
    ['an input of the occurrence', { inputs: { angle: { type: 'angle', scope: 'instance' } } }, /angle.*occurrence/],
    ['a context', { context: { host: {} } }, /context/],
    ['a package it looks up', { tables: { dims: { package: 'x@1.0.0' } } }, /"x@1\.0\.0".*table dims/],
    ['a nested product', { representations: [{ ops: [{ id: 'g', op: 'group', body: { ops: [{ id: 'handle', op: 'use', ref: { definition: 'x.example/y@1.0.0' } }] } }] }] }, /nested product .*x\.example\/y@1\.0\.0.*"handle"/],
    ['a supplied mesh', { representations: [{ ops: [{ id: 'cast', op: 'mesh', digest: 'sha256-0' }] }] }, /supplied mesh.*"cast"/],
    ['a computed type attribute', { ifc: { type: { PredefinedType: { op: 'if', args: [] } } } }, /computes ifc\.type\.PredefinedType/],
  ])('%s', (_, change, message) => {
    expect(() => readBatchDefinition(JSON.stringify({ ...base, ...change }), 'sha256-0', 'definition.json')).toThrow(message);
  });

  it('says so before the definition is loaded, which would not find the nested product', () => {
    const input = batch('duct-valve', ['A']);
    const definition = input.definition as { representations: { ops: unknown[] }[] };
    definition.representations[0]!.ops.push({ id: 'handle', op: 'use', ref: { definition: 'x.example/y@1.0.0', digest: `sha256-${'0'.repeat(64)}` } });
    const early = { ...evaluator, load: () => { throw new Error('loaded first'); } };
    expect(() => runParts(input, early, bake, () => undefined)).toThrow(/nested product/);
    expect(() => checkSupported(base, 'definition.json')).not.toThrow();
  });
});

describe('what others compute as well (LTplus-AG/ifcx-param#94)', () => {
  const vectors = read('../../../../tests/vectors/ifcx-param/inputs-hash.json').inputsHash as { name: string; type?: Attributes; occurrence: Attributes; digest: string }[];
  it.each(vectors.map((v) => [v.name, v] as const))('inputsHash: %s', (_, { type, occurrence, digest }) => {
    expect(inputsHash({ ...type, ...occurrence })).toBe(digest);
  });

  it('has the published schema of every key it writes', () => {
    const stock = Object.assign({}, ...['ifc@v5a', 'prop@v5a', 'usd@v1'].map((name) => read(`../../../export/src/__fixtures__/schemas/${name}.ifcx`).schemas)) as Record<string, unknown>;
    const properties = Object.fromEntries(Object.entries(stock).filter(([key]) => key.startsWith('bsi::ifc::prop::')));
    expect(schemasFor(Object.keys(properties), {})).toEqual(properties);
    const stockKeys = ['bsi::ifc::class', 'bsi::ifc::material', 'bsi::ifc::prop::TypeName', 'usd::xformop', 'usd::usdgeom::mesh', 'usd::usdgeom::visibility'];
    expect(schemasFor(stockKeys, {})).toEqual(Object.fromEntries(stockKeys.map((key) => [key, stock[key]])));
    // The `schemas` of spec/schemas/core-1.ifcx of ifcx-param 0.6.0, without `mesh` and `stale`, which are never written here.
    const core = ['ref', 'row', 'catalog', 'classification', 'ifc', 'derived', 'baked', 'bakeProfile', 'definition'].map((name) => `ifcxparam::${name}`);
    expect(digestOf(schemasFor(core, {}))).toBe('sha256-66a74034c2bc8ddec8c1f59cbde2e25737f3fbff909c199e4e5203f08246a799');
    expect(propertySchema(1.2, 'length')).toEqual(stock['bsi::ifc::prop::Width']);
    expect(() => schemasFor(['muster::unknown'], {})).toThrow(/no schema/);
    expect([inputSchema({ slot: {} }), inputSchema({ enum: 'X' }), inputSchema('toString')]).toEqual([undefined, { value: { dataType: 'String' } }, undefined]);
  });
});
