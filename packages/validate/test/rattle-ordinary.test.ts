/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What `--verified` does with the rules that no verified program answers: the TypeScript validator checks them,
 * and everything it cannot confirm as kept stays open. These tests need no verified program, because the
 * records are located here by a small scan instead of by `ifc-parse`.
 */

import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotEvaluated } from '../src/engine/findings.js';
import { loadSchema, type SchemaRelease } from '../src/index.js';
import { runOrdinaryChecks } from '../src/rattle/ordinary.js';
import { UNCHECKED_TYPES, uncoveredFamilies, type Uncovered, type UncoveredFamily } from '../src/rattle/open-checks.js';
import type { RecordRow } from '../src/rattle/protocol.js';
import { SourceIndex, type RattleFinding } from '../src/rattle/source-index.js';
import type { RattleAttestation, RattleCheckStatus } from '../src/rattle/validate.js';

vi.mock('node:v8', async original => ({ getHeapStatistics: vi.fn((await original<typeof import('node:v8')>()).getHeapStatistics) }));
afterEach(() => { vi.restoreAllMocks(); });

const read = (file: string) => readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), 'latin1');
const CLEAN = read('apps/certify-web/public/samples/clean-ifc4.ifc');
const add = (text: string, records: string) => text.replace(/ENDSEC;\s*END-ISO/, `${records}\n$&`);
const latitude = (value: string) => CLEAN.replace('$,.ELEMENT.,$,$,$,$,$);', `$,.ELEMENT.,${value},$,$,$,$);`);

function locate(source: Buffer): RecordRow[] {
  const text = source.toString('latin1');
  return [...text.matchAll(/^#(\d+)\s*=\s*(\w+)\s*\(.*\);/gm)].map(match => {
    const start = match.index, keyword = start + match[0].indexOf(match[2]);
    return { id: Number(match[1]), record: { start, end: start + match[0].length }, keyword: { start: keyword, end: keyword + match[2].length } } as RecordRow;
  });
}

const COMPLETE: RattleAttestation['checks'] = {
  integrity: 'complete', 'field-ledger': 'complete', 'shape-wr11': 'complete', inverse: 'complete', unique: 'complete',
  'single-project': 'complete', placement: 'complete', 'entity-where': 'complete', 'attribute-type': 'complete',
};
const NO_PROGRAM = { 'shape-wr11': 'unsupported', inverse: 'unsupported', unique: 'unsupported', 'entity-where': 'unsupported', 'attribute-type': 'unsupported' } as const;
type Checks = Partial<Record<keyof RattleAttestation['checks'], RattleCheckStatus>>;

/** Breaks a rule of every kind that only IFC2X3 leaves without a program. */
const BROKEN_2X3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((1.,0.,0.));
#3=IFCAXIS2PLACEMENT3D(#1,#2,$);
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#6=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#1));
#7=IFCMATERIAL(5);
#8=IFCPERSON($,'A',$,$,$,$,$,$);
#9=IFCORGANIZATION($,'B',$,$,$);
#10=IFCAPPLICATION(#9,'1','C','D');
#11=IFCAPPLICATION(#9,'1','C','D');
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));
#13=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#1));
ENDSEC;
END-ISO-10303-21;
`;

async function check(text: string, { release = 'IFC4', checks = {}, findings = [], refused = false, uncovered }: {
  release?: SchemaRelease; checks?: Checks; findings?: RattleFinding[]; refused?: boolean; uncovered?: Uncovered[];
} = {}) {
  const source = Buffer.from(text, 'latin1');
  const schema = await loadSchema(release);
  const states = { ...COMPLETE, ...checks };
  const compiled = states['entity-where'] === 'complete'
    ? new Set([...schema.entities.values()].flatMap(entity => entity.rules.map(({ declaredBy, rule }) => `${declaredBy}.${rule.label}`)).filter(name => name !== 'IfcTransformer.CorrectTypeAssigned'))
    : undefined;
  const open: NotEvaluated[] = [];
  const result = runOrdinaryChecks({
    index: new SourceIndex(source, locate(source), schema), header: text.slice(0, text.indexOf('DATA;')), findings, checks: states, compiled, refused,
    uncovered: uncovered ?? uncoveredFamilies(states, schema.name, undefined),
  }, open);
  expect(result.open).toBe(open.length);
  return { result, open, labels: open.map(({ label }) => label) };
}

describe('the ordinary checker beside the verified programs', () => {
  it('leaves nothing open for a clean file, and did evaluate rules', async () => {
    const { result, open } = await check(CLEAN);
    expect(open).toEqual([]);
    expect(result).toMatchObject({ checker: '@ifc-lite/validate', status: 'complete' });
    expect(result.evaluations).toBeGreaterThan(0);
  });

  it.each<[string, string, string]>([
    ['a defined-type rule', latitude('(47,99,10)'), 'IfcCompoundPlaneAngleMeasure.MinutesInRange'],
    ['a defined-type rule inside a SELECT value', add(CLEAN, "#901=IFCPROPERTYSINGLEVALUE('x',$,IFCPHMEASURE(99.),$);"), 'IfcPHMeasure.WR21'],
    ['a global rule', add(CLEAN, "#910=IFCCARTESIANPOINT((9.,9.,9.));\n#911=IFCAXIS2PLACEMENT3D(#910,#12,#13);\n#912=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,1.E-02,#911,$);"), 'IfcRepresentationContextSameWCS.WR1'],
    ['a header attribute', CLEAN.replace(/FILE_DESCRIPTION\(\(.*?\),/, 'FILE_DESCRIPTION((),'), 'FILE_DESCRIPTION.description'],
    ['an entity rule without a compiled program', add(CLEAN, "#920=IFCTRANSFORMERTYPE('0Test0000000000000000B',$,'T',$,$,$,$,$,$,.CURRENT.);\n#921=IFCTRANSFORMER('0Test0000000000000000A',$,'T',$,$,$,$,$,$);\n#922=IFCWALLTYPE('0Test0000000000000000C',$,'W',$,$,$,$,$,$,.STANDARD.);\n#923=IFCRELDEFINESBYTYPE('0Test0000000000000000D',$,$,$,(#921),#922);"), 'IfcTransformer.CorrectTypeAssigned'],
  ])('leaves %s open when it is broken, and never makes it a finding', async (_name, text, rule) => {
    const { open, labels } = await check(text);
    expect(labels).toEqual([rule]);
    expect(open[0]).toMatchObject({ owner: '@ifc-lite/validate', reason: expect.stringContaining('finds this rule broken') });
    expect(open[0].reason).toContain('not a confirmed error');
  });

  it('names each broken rule once, with the number of places and the first', async () => {
    const { open } = await check(add(CLEAN, "#901=IFCPROPERTYSINGLEVALUE('x',$,IFCPHMEASURE(99.),$);\n#902=IFCPROPERTYSINGLEVALUE('y',$,IFCPHMEASURE(-1.),$);"));
    expect(open).toHaveLength(1);
    expect(open[0].reason).toContain('Places: 2, the first in #901 (IfcPropertySingleValue.NominalValue).');
  });

  it('answers for the checks that no program makes in IFC2X3', async () => {
    const { labels } = await check(BROKEN_2X3, { release: 'IFC2X3', checks: NO_PROGRAM });
    expect(labels).toEqual(expect.arrayContaining([
      'IfcMaterial.Name (invalid-type)', 'IfcProductDefinitionShape.ShapeOfProduct (inverse-cardinality)', 'IfcAxis2Placement3D.WR5', 'IfcApplication.UR1', 'IfcApplication.UR2',
    ]));
    // The same file, had the verified programs answered: nothing is asked of the ordinary checker, so nothing is open twice.
    expect((await check(BROKEN_2X3, { release: 'IFC2X3', findings: [{ category: 'schema', rule: 'invalid-type', instance: 7, message: '', check: 'attribute-type' }] })).labels).toEqual([]);
  });

  it('does not repeat what the verified programs confirmed', async () => {
    const finding: RattleFinding = { category: 'simpletype_rule', rule: 'IfcCompoundPlaneAngleMeasure.MinutesInRange', instance: 22, message: '', check: 'field-ledger' };
    expect((await check(latitude('(47,99,10)'), { findings: [finding] })).labels).toEqual([]);
  });

  it('leaves a rule open whose result is UNKNOWN', async () => {
    const { typeRules } = await loadSchema('IFC4');
    vi.spyOn(typeRules.get('IFCCOMPOUNDPLANEANGLEMEASURE')![0].rule, 'check').mockReturnValue(undefined);
    const { open } = await check(latitude('(47,9,10)'));
    expect(open).toMatchObject([{ label: 'IfcCompoundPlaneAngleMeasure.MinutesInRange', reason: expect.stringContaining('cannot decide this rule') }]);
  });

  it('leaves a global rule open whose result is UNKNOWN', async () => {
    const { rules } = await loadSchema('IFC4');
    const rule = rules.global.find(({ name }) => name === 'IfcRepresentationContextSameWCS')!;
    vi.spyOn(rule, 'run').mockReturnValue([['WR1', undefined]]);
    expect((await check(CLEAN)).open).toMatchObject([{ label: 'IfcRepresentationContextSameWCS.WR1', reason: expect.stringContaining('cannot decide this rule') }]);
  });

  it('leaves a rule open that crashes, once', async () => {
    const { typeRules, rules } = await loadSchema('IFC4');
    const fail = () => { throw new Error('boom'); };
    vi.spyOn(typeRules.get('IFCCOMPOUNDPLANEANGLEMEASURE')![0].rule, 'check').mockImplementation(fail);
    vi.spyOn(rules.global.find(({ name }) => name === 'IfcRepresentationContextSameWCS')!, 'run').mockImplementation((_model, evaluate) => [evaluate!('WR1', fail)]);
    expect((await check(latitude('(47,9,10)'))).open).toMatchObject([
      { label: 'IfcCompoundPlaneAngleMeasure.MinutesInRange', reason: expect.stringContaining('failed on this rule (boom)') },
      { label: 'IfcRepresentationContextSameWCS.WR1', reason: expect.stringContaining('failed on this rule (boom)') },
    ]);
  });

  it('leaves a record open that it reads differently, because its rules were not checked', async () => {
    const { open } = await check(add(CLEAN, '#901=IFCPROPERTYSINGLEVALUE(\'x\',$,IFCREAL(1.E400),$);'));
    expect(open).toMatchObject([{ label: 'record-syntax', reason: expect.stringMatching(/does not read this as the verified programs do .*the first in #901/) }]);
  });

  it('leaves every family open when the checker itself stops', async () => {
    const schema = await loadSchema('IFC4');
    vi.spyOn(schema.rules, 'global', 'get').mockImplementation(() => { throw new Error('broken table'); });
    const { result, open } = await check(CLEAN);
    expect(result.status).toBe('failed');
    expect(open).toMatchObject([{ label: expect.stringMatching(/entity WHERE rules.*IfcCompoundPlaneAngleMeasure.*global rule.*FILE_NAME/), reason: expect.stringContaining('stopped: broken table') }]);
  });

  it('stops before it fills the memory of the process, which would lose the verified answer too', async () => {
    vi.mocked(getHeapStatistics).mockReturnValueOnce({ heap_size_limit: 1000, used_heap_size: 900 } as ReturnType<typeof getHeapStatistics>);
    const { result, open } = await check(CLEAN);
    expect(result.status).toBe('failed');
    expect(open[0].reason).toContain('--max-old-space-size');
  });

  it('does not run on a file with broken syntax, ids or references, which is an error already', async () => {
    const { result, open } = await check(latitude('(47,99,10)'), { refused: true });
    expect({ status: result.status, evaluations: result.evaluations, open }).toEqual({ status: 'not-run', evaluations: 0, open: [] });
  });

  it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('has a compiled rule for every rule of %s, so no family is out of its reach', async release => {
    expect((await loadSchema(release)).rules.unsupported).toEqual([]);
  });
});

/**
 * One file for each family that `attestation.notCovered` can name, with a broken rule of that family, and the entries
 * that must be open. The type asks for a file when a family is added to `UncoveredFamily`.
 */
const BREAKS: Record<UncoveredFamily, { text: string; release?: SchemaRelease; checks?: Checks; labels: string[] }> = {
  'attribute-types': { text: add(CLEAN, '#901=IFCMATERIAL(5,$,$);'), checks: { 'attribute-type': 'not-installed' }, labels: ['IfcMaterial.Name (invalid-type)'] },
  'entity-where': { text: add(CLEAN, '#901=IFCDIRECTION((0.,0.,0.));'), checks: { 'entity-where': 'not-installed' }, labels: ['IfcDirection.MagnitudeGreaterZero'] },
  'type-where': { text: latitude('(47,99,10)'), labels: ['IfcCompoundPlaneAngleMeasure.MinutesInRange'] },
  global: { text: add(CLEAN, "#910=IFCCARTESIANPOINT((9.,9.,9.));\n#911=IFCAXIS2PLACEMENT3D(#910,#12,#13);\n#912=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,1.E-02,#911,$);"), labels: ['IfcRepresentationContextSameWCS.WR1'] },
  header: { text: CLEAN.replace(/FILE_DESCRIPTION\(\(.*?\),/, 'FILE_DESCRIPTION((),').replace(/FILE_NAME\('[^']*'/, 'FILE_NAME(5'), labels: ['FILE_DESCRIPTION.description', 'FILE_NAME.name'] },
  'wr11-inverse-unique': { text: BROKEN_2X3, release: 'IFC2X3', checks: NO_PROGRAM, labels: ['IfcShapeModel.WR11', 'IfcProductDefinitionShape.ShapeOfProduct (inverse-cardinality)', 'IfcApplication.UR1'] },
};

describe('every rule family outside the verified programs', () => {
  const STATES: RattleCheckStatus[] = ['complete', 'timed-out', 'not-installed', 'refused', 'unsupported'];
  /** Every list that `attestation.notCovered` can be, from every state of the checks it depends on. */
  const possible = STATES.flatMap(where => STATES.flatMap(type => STATES.flatMap(inverse => [undefined, { total: 1, rules: [], missing: ['IfcA.B'] }, { total: 0, rules: [], missing: [] }].map(rules =>
    uncoveredFamilies({ ...COMPLETE, 'entity-where': where, 'attribute-type': type, inverse, unique: inverse, 'shape-wr11': inverse }, 'IFC', rules)))));

  it.each(['IFC4', 'IFC4X3'] as const)('is named one by one for %s, and the schema has no other', async release => {
    const schema = await loadSchema(release);
    const NUMBERS = ['INTEGER', 'REAL', 'NUMBER'];
    const others = Object.keys(schema.rules.type).filter(name => {
      const type = schema.underlyingType({ k: 'named', name });
      return !(type?.k === 'simple' && NUMBERS.includes(type.name.toUpperCase()));
    });
    expect(others.sort()).toEqual([...UNCHECKED_TYPES].sort());
    expect(schema.rules.global.map(({ name }) => name).sort()).toEqual(['IfcRepresentationContextSameWCS', 'IfcSingleProjectInstance']);
  });

  it('has a file here that breaks one of its rules', () => {
    expect([...new Set(possible.flat().map(({ family }) => family))].sort()).toEqual(Object.keys(BREAKS).sort());
  });

  it.each(Object.entries(BREAKS))('%s: a broken rule is open', async (family, { text, release, checks, labels }) => {
    const { result, labels: open } = await check(text, { release, checks });
    expect(result.families).toContain(family);
    expect(open).toEqual(expect.arrayContaining(labels));
  });

  it('is open by itself when nothing checks it, so that a file cannot pass', async () => {
    const forgotten = { family: 'added-later', text: 'rules that somebody added later' } as unknown as Uncovered;
    const { result, open } = await check(CLEAN, { uncovered: [forgotten] });
    expect(result.families).toEqual([]);
    expect(open).toMatchObject([{ label: 'rules that somebody added later', reason: expect.stringContaining('Neither') }]);
  });
});
