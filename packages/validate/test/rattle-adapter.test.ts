/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Rattle adapter. Live tests run the real verified programs and skip when
 * IFC_LITE_RATTLE_BIN (or the platform package) does not provide them. The
 * stand-in tests script a program's answer to check how the adapter reads it.
 */

import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  compareWithJsValidator, locateRattleBinaries, RattleExecutionError, RattleUnavailableError, validateWithRattle,
  type RattleCheck, type RattleFinding, type RattleValidationReport,
} from '../src/rattle/index.js';
import { openChecks } from '../src/rattle/open-checks.js';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const corpus = (file: string) => readFileSync(path(`../parity/corpus/${file}`));
const AC20 = path('../../../apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc');
const IFC2X3 = path('../../georef-check/fixtures/clean-ifc2x3-epset.ifc');
const IFC2X3_EXP = path('../../codegen/schemas/IFC2X3_TC1.exp');

const installed = locateRattleBinaries();
const live = describe.skipIf(!installed.available);
const temporary: string[] = [];
afterAll(() => temporary.forEach(dir => rmSync(dir, { recursive: true, force: true })));

const tally = (findings: RattleFinding[], check: RattleFinding['check']) => findings.filter(f => f.check === check).length;
const at = (source: Buffer, finding: RattleFinding) => source.toString('latin1', finding.span!.start, finding.span!.end);
const brief = (report: RattleValidationReport) => report.findings.map(f => `${f.rule} #${f.instance}${f.attribute ? ` ${f.attribute}` : ''}`);

live('verified engine on AC20-FZK-Haus', () => {
  it('reports all 170 failures, each once, and every placement', async () => {
    const source = readFileSync(AC20);
    const comparison = await compareWithJsValidator(source);
    const report = comparison.rattle;
    const { attestation } = report;
    expect(attestation).toMatchObject({
      engine: 'rattle', schemaFamily: 'IFC4', sourceBytes: source.length,
      sourceSha256: 'ea6f04eaf92fac4d7ad0038bc3d2dfea4c094dd3f516ecc33c50bf1835ca108d',
      counts: {
        records: 44249, fields: 90166, failedFields: 22, findings: 170, shapes: { checked: 253, violations: 140 },
        inverse: { rules: 153, checked: 119769, violations: 0 }, unique: { rules: 4, checked: 1306, violations: 0 },
      },
      placements: { total: 127, rational: 126, irrational: 1, errors: 0, irrationalIds: [502] },
      whereRulesCompiled: 651, whereApplications: 39799, whereFailures: 157, whereUnknown: 0, typeSlotsChecked: 90166, typeFailures: 8,
      checks: { 'entity-where': 'complete', 'attribute-type': 'complete' },
    });
    const byRule: Record<string, number> = {};
    for (const { rule } of report.findings) byRule[rule] = (byRule[rule] ?? 0) + 1;
    expect(byRule).toEqual({
      'not-optional': 5, 'IfcPositiveRatioMeasure.WR1': 8, 'IfcQuantityLength.WR22': 9, 'IfcShapeModel.WR11': 140,
      'IfcRelSpaceBoundary.CorrectPhysOrVirt': 5, 'IfcTypeObject.NameRequired': 2, 'IfcOwnerHistory.CorrectChangeAction': 1,
    });
    expect(new Set(brief(report)).size).toBe(170);
    // 149 of the 157 WHERE failures are WR11 and WR22, which other checks report with more detail.
    expect(tally(report.findings, 'entity-where')).toBe(8);
    expect(tally(report.findings, 'field-ledger')).toBe(22);
    expect(tally(report.findings, 'shape-wr11')).toBe(140);
    expect(report.valid).toBe(false);
    expect(report.notEvaluated).toEqual([]);
    for (const finding of report.findings.filter(f => f.check === 'shape-wr11')) expect(at(source, finding)).toMatch(new RegExp(`^#${finding.instance}\\s*=`));
    const unifiedBinary = installed.binaries['ifc-schema-check'] ? 'ifc-schema-check' : installed.binaries['ifc-certify'] ? 'ifc-certify' : undefined;
    expect(attestation.binariesUsed.map(b => b.name).sort()).toEqual(unifiedBinary
      ? ['ifc-check', 'ifc-parse', unifiedBinary, 'ifc-type', 'ifc-where'].sort()
      : ['ifc-bind', 'ifc-check', 'ifc-parse', 'ifc-place', 'ifc-project', 'ifc-rel', 'ifc-type', 'ifc-where']);
    expect(attestation.bundlesUsed.map(b => b.name).sort()).toEqual(['ifc4.typebin', 'ifc4.where.json', 'ifc4.wherebin']);
    for (const { name, sha256 } of attestation.bundlesUsed) {
      expect(sha256).toBe(createHash('sha256').update(readFileSync(installed.bundles[name]!)).digest('hex'));
    }
    for (const { name, sha256 } of attestation.binariesUsed) {
      expect(sha256).toBe(createHash('sha256').update(readFileSync(installed.binaries[name]!)).digest('hex'));
    }
    expect({ onlyJs: comparison.onlyJs, onlyRattle: comparison.onlyRattle }).toEqual({ onlyJs: [], onlyRattle: [] });
    expect(comparison).toMatchObject({ agrees: true, matched: 170, outOfScope: [] });
  }, 120_000);
});

/** The installed programs and bundles without `without`, as links in a new directory. */
function installedWithout(...without: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'rattle-subset-'));
  temporary.push(dir);
  for (const [name, file] of Object.entries({ ...installed.binaries, ...installed.bundles })) if (!without.includes(name)) symlinkSync(file, join(dir, name));
  return dir;
}

const installedUnified = installed.binaries['ifc-schema-check'] ? 'ifc-schema-check' : installed.binaries['ifc-certify'] ? 'ifc-certify' : undefined;

describe.skipIf(!installedUnified || !installed.binaries['ifc-bind'])('ifc-schema-check / ifc-certify and the single-check programs', () => {
  const singleChecks = ['ifc-bind', 'ifc-rel', 'ifc-project', 'ifc-place'];
  const strip = ({ attestation: { binariesUsed: _used, ...attestation }, stats: { milliseconds: _ms, ...stats }, ordinary, ...report }: RattleValidationReport) =>
    ({ ...report, attestation, stats, ordinary: { ...ordinary, milliseconds: 0 } });

  it.each([
    ['AC20', AC20], ['two projects', path('../parity/corpus/broken/two-projects.ifc')],
    ['a wrong attribute count', path('../parity/corpus/ifc4x3/broken/wall-attribute-count.ifc')],
    ['refused placements', path('../parity/corpus/broken/axis-without-refdirection.ifc')],
  ])('give the same report on %s', async (_name, file) => {
    const source = readFileSync(file);
    const [unified, single] = await Promise.all([
      validateWithRattle(source, { binDir: installedWithout(...singleChecks) }),
      validateWithRattle(source, { binDir: installedWithout('ifc-schema-check', 'ifc-certify') }),
    ]);
    expect(unified.attestation.binariesUsed.map(b => b.name)).toContain(installedUnified);
    expect(single.attestation.binariesUsed.map(b => b.name)).not.toContain(installedUnified);
    // Only ifc-schema-check / ifc-certify checks the strings, so without it they stay open.
    const strings = single.notEvaluated.filter(({ label }) => label === 'STEP strings');
    expect(strings).toMatchObject([{ reason: expect.stringContaining('not installed') }]);
    expect(strip(unified)).toEqual({ ...strip(single), notEvaluated: single.notEvaluated.filter(entry => !strings.includes(entry)) });
  }, 60_000);

  it('keep a sound file open without the unified binary, and still agree with the generated validator', async () => {
    const { agrees, rattle } = await compareWithJsValidator(corpus('base-ifc4.ifc'), { binDir: installedWithout('ifc-schema-check', 'ifc-certify') });
    expect({ agrees, valid: rattle.valid, open: rattle.notEvaluated.map(({ label }) => label) }).toEqual({ agrees: true, valid: false, open: ['STEP strings'] });
  }, 60_000);

  it('keeps every other verdict when WR11 refuses a map', async () => {
    // ifc-certify answers with a WERR row. Older versions refuse the whole file, and the single-check programs then decide.
    const source = corpus('broken/duplicate-globalid.ifc').toString('utf8')
      .replace(/ENDSEC;\s*END-ISO/, '#9000=IFCREPRESENTATIONMAP(#14,$);\nENDSEC;\nEND-ISO');
    const report = await validateWithRattle(source);
    expect(report.attestation.checks).toMatchObject({ 'shape-wr11': 'refused', 'field-ledger': 'complete', unique: 'complete', placement: 'complete' });
    expect(brief(report)).toEqual(expect.arrayContaining(['IfcRoot.UR1 #60 IfcRoot.GlobalId', 'not-optional #9000 IfcRepresentationMap.MappedRepresentation']));
    expect(report.notEvaluated).toMatchObject([{ label: 'IfcShapeModel.WR11' }]);
    const alone = await validateWithRattle(source, { binDir: installedWithout(...singleChecks) });
    expect(alone).toMatchObject({ valid: false, attestation: { checks: { 'shape-wr11': 'refused' } } });
    if (alone.attestation.checks['field-ledger'] === 'complete') {
      expect(strip(alone)).toEqual(strip(report));
      return;
    }
    expect(alone.attestation.checks).toMatchObject({ 'field-ledger': 'refused', placement: 'refused' });
    // ifc-where does not depend on ifc-certify and still decides.
    expect(brief(alone)).toEqual(installed.binaries['ifc-where'] && installed.bundles['ifc4.wherebin'] ? ['IfcRepresentationMap.ApplicableMappedRepr #9000'] : []);
    // The five refused checks, and the strings that only ifc-certify reads.
    expect(alone.notEvaluated).toHaveLength(6);
  }, 60_000);
});

live('verified engine on the crafted corpus', () => {
  const manifest: Array<{ file: string }> = JSON.parse(corpus('manifest.json').toString('utf8'));

  it.each(['', 'ifc4x3/'])('finds each covered defect with its exact place (%s)', async (prefix) => {
    const cases: Array<[file: string, finding: string, text: RegExp]> = [
      ['abstract-entity-instance', 'abstract #138', /^#138=/],
      ['wall-attribute-count', 'attribute-count #42', /^#42=/],
      ['wall-missing-globalid', 'not-optional #42 IfcWall.GlobalId', /^\$$/],
      ['globalid-invalid-characters', 'guid-format #42 IfcWall.GlobalId', /^'.*'$/],
      ['subcontext-explicit-derived', 'derived-in-subtype #17 IfcGeometricRepresentationSubContext.CoordinateSpaceDimension', /^\d+$/],
      ['quantity-negative-length', 'IfcQuantityLength.WR22 #134', /^-/],
      ['rectangle-zero-width', 'IfcPositiveLengthMeasure.WR1 #34 IfcRectangleProfileDef.YDim', /^0\.$/],
      ['duplicate-globalid', 'IfcRoot.UR1 #60 IfcRoot.GlobalId', /^#60=/],
      ['opening-voids-nothing', 'inverse-cardinality #70 IfcOpeningElement.VoidsElements', /^#70=/],
      ['wall-contained-twice', 'inverse-cardinality #42 IfcWall.ContainedInStructure', /^#42=/],
      ['placement-parallel-axes', 'IfcAxis2Placement3D.AxisToRefDirPosition', /IFCAXIS2PLACEMENT3D/],
      ['axis-without-refdirection', 'IfcAxis2Placement3D.AxisAndRefDirProvision', /IFCAXIS2PLACEMENT3D/],
      ['local-placement-3d-under-2d', 'IfcLocalPlacement.WR21 #63', /^#63=/],
    ];
    for (const [file, expected, text] of cases) {
      const source = corpus(`${prefix}broken/${file}.ifc`);
      const report = await validateWithRattle(source);
      expect(brief(report), file).toHaveLength(1);
      expect(brief(report)[0], file).toContain(expected);
      expect(at(source, report.findings[0]), file).toMatch(text);
      expect(report.attestation.schemaFamily).toBe(prefix ? 'IFC4X3' : 'IFC4');
    }
    // The 2D location breaks the axis itself and the dimension of the placement below it.
    const location = corpus(`${prefix}broken/placement-location-2d.ifc`);
    const dimensional = await validateWithRattle(location);
    expect(brief(dimensional)).toEqual(['IfcAxis2Placement3D.LocationIs3D #92', 'IfcLocalPlacement.WR21 #71']);
    expect(at(location, dimensional.findings[0])).toMatch(/^#92=IFCAXIS2PLACEMENT3D/);
    expect(at(location, dimensional.findings[1])).toMatch(/^#71=IFCLOCALPLACEMENT/);
    const shared = await validateWithRattle(corpus(`${prefix}broken/shape-shared-by-two-products.ifc`));
    expect(brief(shared)).toEqual(['IfcShapeModel.WR11 #36', 'IfcShapeModel.WR11 #95']);
    const projects = await validateWithRattle(corpus(`${prefix}broken/two-projects.ifc`));
    expect(projects.findings).toMatchObject([{ category: 'global_rule', rule: 'IfcSingleProjectInstance.WR1', entity: 'IfcProject' }]);
  }, 120_000);

  it.each(manifest)('$file: agrees with the generated validator wherever both decide', async ({ file }) => {
    const { onlyJs, onlyRattle, rattle } = await compareWithJsValidator(corpus(file));
    // Without a representation type, one rule cannot be decided. No verified program checks the header author. Every other file has all its answers.
    const open = file.endsWith('header-author-not-list.ifc') ? ['FILE_NAME.author'] : file.endsWith('shape-without-type.ifc') && Object.keys(installed.bundles).length === 6 ? ['IfcShapeRepresentation.CorrectItemsForType'] : [];
    expect({ onlyJs, onlyRattle, open: rattle.notEvaluated.map(({ label }) => label) }).toEqual({ onlyJs: [], onlyRattle: [], open });
  }, 60_000);

  it('explains refused files instead of passing them', async () => {
    const base = corpus('base-ifc4.ifc').toString('utf8');
    const add = (record: string) => validateWithRattle(base.replace(/ENDSEC;\s*END-ISO/, `${record}\nENDSEC;\nEND-ISO`));
    const duplicate = await add('#42=IFCDIRECTION((1.,0.,0.));');
    expect(brief(duplicate)).toEqual(['duplicate-id #42']);
    expect(duplicate.attestation.checks).toMatchObject({ integrity: 'complete', 'field-ledger': 'refused', placement: 'refused' });
    expect(brief(await add('#9000=IFCLOCALPLACEMENT($,#9999);'))).toEqual(['reference-integrity #9000']);
    expect(brief(await add('#9000=IFCNOTANENTITY();'))).toEqual(['unknown-entity #9000']);
    const cycle = await add('#9000=IFCLOCALPLACEMENT(#9001,#14);#9001=IFCLOCALPLACEMENT(#9000,#14);');
    expect(cycle.findings).toContainEqual(expect.objectContaining({ rule: 'placement-cycle', instance: 9000 }));
    const syntax = await add('#9000=IFCWALL(;');
    expect(syntax.findings).toMatchObject([{ rule: 'record-syntax' }]);
  }, 60_000);

  it('does not blame a file for a grid parent, which the engine cannot compose', async () => {
    const base = corpus('base-ifc4.ifc').toString('utf8');
    const records = '#9000=IFCGRIDPLACEMENT(#9002,$);#9001=IFCLOCALPLACEMENT(#9000,#14);#9002=IFCVIRTUALGRIDINTERSECTION((),(0.,0.));';
    const report = await validateWithRattle(base.replace(/ENDSEC;\s*END-ISO/, `${records}\nENDSEC;\nEND-ISO`));
    expect(report.findings.filter(f => f.check === 'placement')).toEqual([]);
    expect(report.notEvaluated[0]).toMatchObject({ owner: 'IfcLocalPlacement', label: '#9001' });
    expect(report.valid).toBe(false);
  });

  it('reads FILE_SCHEMA past comments and strings, and offsets in UTF-8 bytes', async () => {
    const source = corpus('broken/wall-missing-globalid.ifc').toString('utf8')
      .replace('HEADER;', "HEADER;/* é FILE_SCHEMA(('IFC2X3')); */");
    const report = await validateWithRattle(source);
    expect(report).toMatchObject({ schemaIdentifiers: ['IFC4'], attestation: { sourceSha256: createHash('sha256').update(source).digest('hex') } });
    expect(at(Buffer.from(source), report.findings[0])).toBe('$');
    const unknown = await validateWithRattle(source.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC99'))"));
    expect(unknown).toMatchObject({ schema: 'unsupported', valid: false, attestation: { schemaFamily: null, binariesUsed: [] } });
  });
});

const rules = describe.skipIf(!installed.binaries['ifc-where'] || !installed.binaries['ifc-type'] || Object.keys(installed.bundles).length < 6);

rules('entity WHERE rules and attribute types', () => {
  it.each(['', 'ifc4x3/'])('finds each defect with its exact place (%s)', async (prefix) => {
    const styled = prefix ? 'CorrectTypeAssigned' : 'CorrectStyleAssigned';
    const cases: Array<[file: string, check: RattleFinding['check'], findings: string[], text: RegExp]> = [
      ['wall-userdefined-without-objecttype', 'entity-where', ['IfcWall.CorrectPredefinedType #42'], /^#42=/],
      ['wall-typed-by-slab-type', 'entity-where', ['IfcWall.CorrectTypeAssigned #42', 'IfcWall.CorrectTypeAssigned #60'], /^#42=/],
      ['door-typed-by-wall-type', 'entity-where', [`IfcDoor.${styled} #62`], /^#62=/],
      ['person-without-name', 'entity-where', ['IfcPerson.IdentifiablePerson #1'], /^#1=/],
      ['wall-placement-wrong-entity', 'attribute-type', ['invalid-type #42 IfcWall.ObjectPlacement'], /^#11$/],
      ['select-untyped-value', 'attribute-type', ['invalid-type #130 IfcPropertySingleValue.NominalValue'], /^'REI90'$/],
      ['wall-enum-unknown-item', 'attribute-type', ['invalid-type #42 IfcWall.PredefinedType'], /^\.CURVED\.$/],
      ['wall-name-integer', 'attribute-type', ['invalid-type #42 IfcWall.Name'], /^42$/],
      ['typed-value-in-plain-slot', 'attribute-type', ['invalid-type #42 IfcWall.Name'], /^IFCLABEL\('Wall A'\)$/],
      ['point-integer-coordinates', 'attribute-type', ['invalid-type #52 IfcCartesianPoint.Coordinates'], /^\(1,0,0\)$/],
    ];
    for (const [file, check, expected, text] of cases) {
      const source = corpus(`${prefix}broken/${file}.ifc`);
      const report = await validateWithRattle(source);
      expect(brief(report), file).toEqual(expected);
      expect(report.findings.map(f => f.check), file).toEqual(expected.map(() => check));
      expect(at(source, report.findings[0]), file).toMatch(text);
      expect(report.attestation, file).toMatchObject(check === 'entity-where'
        ? { whereFailures: expected.length, typeFailures: 0 } : { whereFailures: 0, typeFailures: expected.length });
    }
  }, 60_000);

  it('finds an integer in a plain REAL slot and too few aggregate members', async () => {
    const base = corpus('base-ifc4.ifc').toString('utf8');
    const report = await validateWithRattle(base.replace(/ENDSEC;\s*END-ISO/, '#9000=IFCVECTOR(#9001,1);#9001=IFCDIRECTION((1.));\nENDSEC;\nEND-ISO'));
    expect(brief(report)).toEqual(expect.arrayContaining(['invalid-type #9000 IfcVector.Magnitude', 'invalid-type #9001 IfcDirection.DirectionRatios']));
  });

  it('reports a rule that two checks decide once', async () => {
    for (const file of ['quantity-negative-length', 'axis-without-refdirection', 'shape-shared-by-two-products']) {
      const report = await validateWithRattle(corpus(`broken/${file}.ifc`));
      expect(report.attestation.whereFailures, file).toBe(report.findings.length);
      expect(tally(report.findings, 'entity-where'), file).toBe(0);
    }
  });

  it('says that a wrong attribute count kept the WHERE rules from running', async () => {
    const report = await validateWithRattle(corpus('broken/wall-attribute-count.ifc'));
    expect(brief(report)).toEqual(['attribute-count #42']);
    expect(report.attestation).toMatchObject({ checks: { 'entity-where': 'refused', 'attribute-type': 'complete' }, whereRulesCompiled: 0 });
    expect(report.attestation.notCovered[0]).toContain('entity-where: refused');
  });

  it('names what a valid file can still break, and the entity WHERE rule without a compiled program', async () => {
    const { attestation, valid } = await validateWithRattle(corpus('ifc4x3/base.ifc'));
    expect(valid).toBe(true);
    expect(attestation.whereRulesCompiled).toBe(752);
    const everywhere = [
      'the limit of 255 characters for IfcLabel and IfcIdentifier',
      'the rules of IfcBoxAlignment, IfcFontStyle, IfcFontVariant, IfcFontWeight, IfcTextAlignment, IfcTextDecoration, IfcTextTransformation and IfcCompoundPlaneAngleMeasure',
      'equal texts with different spelling in a list that allows no repeats',
      'the global rule IfcRepresentationContextSameWCS',
      'the presence and contents of FILE_DESCRIPTION and FILE_NAME',
      'two rules of the STEP format: capital letters in keywords, enumeration items and binary values, and at most 32,769 bytes for one text',
    ];
    expect(attestation.notCovered).toEqual(everywhere);
    const ifc4 = await validateWithRattle(corpus('base-ifc4.ifc'));
    expect(ifc4.valid).toBe(true);
    expect(ifc4.attestation.whereRulesCompiled).toBe(651);
    expect(ifc4.attestation.notCovered).toEqual([...everywhere.slice(0, 4), 'the rule IfcTransformer.CorrectTypeAssigned', ...everywhere.slice(4)]);
  });

  it.each([
    ['programs', ['ifc-where', 'ifc-type']], ['bundles', ['ifc4.wherebin', 'ifc4.typebin']], ['rule names', ['ifc4.where.json', 'ifc4.typebin']],
  ])('still runs every other check without the %s', async (_name, missing) => {
    const binDir = installedWithout(...missing);
    const base = await validateWithRattle(corpus('base-ifc4.ifc'), { binDir });
    expect(base).toMatchObject({
      valid: false, findings: [],
      notEvaluated: ['entity WHERE rules', 'attribute value types'].map(label => ({ label, reason: expect.stringContaining(`missing in ${binDir}`) })),
      attestation: { checks: { 'field-ledger': 'complete', 'entity-where': 'not-installed', 'attribute-type': 'not-installed' }, bundlesUsed: [], whereRulesCompiled: 0, typeSlotsChecked: 0 },
    });
    expect(base.attestation.notCovered.slice(0, 2).join()).toMatch(/attribute-type: not-installed.*entity-where: not-installed/);
    const { attestation, findings } = await validateWithRattle(readFileSync(AC20), { binDir });
    expect(findings).toHaveLength(162);
    expect(attestation.binariesUsed.map(b => b.name)).not.toContain('ifc-where');
    const { agrees } = await compareWithJsValidator(corpus('broken/wall-name-integer.ifc'), { binDir });
    expect(agrees).toBe(true);
  }, 60_000);

  it.each<[string, string, string, RegExp]>([
    ['a WHERE report that skips verdicts', 'ifc-where', '#!/bin/sh\n/bin/cat > /dev/null\n', /gave 0 verdicts/],
    ['a WHERE rule on a record it does not constrain', 'ifc-where', '#!/bin/sh\n/bin/cat > /dev/null\necho "V 0 42 0"\n', /does not constrain/],
    ['a type report that skips records', 'ifc-type', '#!/bin/sh\n/bin/cat > /dev/null\n', /covers 0 of/],
    ['a broken type table', 'ifc-type', '#!/bin/sh\n/bin/cat > /dev/null\nexit 2\n', /exit status 2/],
    ['the rule names of another schema', 'ifc4.where.json', '{"schema":"IFC4X3_DEV_923b0514","compiled":0,"total":0,"rules":[]}', /does not match IFC4_ADD2_TC1/],
    ['a renamed rule', 'ifc4.where.json', '{"schema":"IFC4_ADD2_TC1","compiled":1,"total":1,"rules":[{"id":0,"name":"IFCWALL.WR1","ownerClass":3}]}', /rule 0 is IFCWALL.WR1/],
  ])('rejects %s', async (_name, file, content, message) => {
    const binDir = installedWithout(file);
    writeFileSync(join(binDir, file), content);
    chmodSync(join(binDir, file), 0o755);
    const run = validateWithRattle(corpus('base-ifc4.ifc'), { binDir });
    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.toBeInstanceOf(RattleExecutionError);
  });

  it('keeps a file from passing when an IFC4 rule without a compiled program applies to it', async () => {
    const transformer = "#9000=IFCTRANSFORMER('0Test0000000000000000A',$,'T',$,$,$,$,$,$);";
    const report = await validateWithRattle(corpus('base-ifc4.ifc').toString('utf8').replace(/ENDSEC;\s*END-ISO/, `${transformer}\n$&`));
    expect(report).toMatchObject({ valid: false, findings: [] });
    expect(report.notEvaluated).toMatchObject([{ label: 'IfcTransformer.CorrectTypeAssigned', reason: 'The rule has no compiled program. Records it applies to: 1, the first in #9000.' }]);
  });

  it('leaves a WHERE check undecided when the program refuses a sound file', async () => {
    const binDir = installedWithout('ifc-where');
    writeFileSync(join(binDir, 'ifc-where'), '#!/bin/sh\n/bin/cat > /dev/null\nexit 1\n');
    chmodSync(join(binDir, 'ifc-where'), 0o755);
    const report = await validateWithRattle(corpus('base-ifc4.ifc'), { binDir });
    expect(report).toMatchObject({ valid: false, findings: [], notEvaluated: [{ label: 'entity WHERE rules' }] });
  });
});

live('verified engine on IFC2X3', () => {
  it('compiles the field ledger from IFC2X3_TC1.exp and agrees with the generated validator', async () => {
    const source = readFileSync(IFC2X3);
    const { rattle: report, onlyJs, onlyRattle } = await compareWithJsValidator(source, { expressSchema: IFC2X3_EXP });
    expect(report.schema).toBe('IFC2X3');
    expect(report.attestation).toMatchObject({
      schemaFamily: 'IFC2X3', expressSchemaSha256: createHash('sha256').update(readFileSync(IFC2X3_EXP)).digest('hex'),
      checks: { 'field-ledger': 'complete', placement: 'complete', inverse: 'unsupported', unique: 'unsupported', 'shape-wr11': 'unsupported' },
      placements: { total: 2, rational: 2 },
    });
    expect(report.attestation.binariesUsed.map(b => b.name)).toContain('ifc-exp');
    expect(report.attestation.notCovered.at(-1)).toContain('INVERSE');
    // IFC2X3 makes OwnerHistory mandatory, and this file leaves it unset.
    expect(new Set(report.findings.map(f => f.rule))).toEqual(new Set(['not-optional']));
    expect(report.findings[0]).toMatchObject({ instance: 8, attribute: 'IfcProject.OwnerHistory' });
    expect(at(source, report.findings[0])).toBe('$');
    expect({ onlyJs, onlyRattle }).toEqual({ onlyJs: [], onlyRattle: [] });
  }, 60_000);

  it.each([['IFC2X3', IFC2X3], ['IFC4', path('../parity/corpus/base-ifc4.ifc')], ['IFC4X3', path('../parity/corpus/ifc4x3/base.ifc')]])('has an ordinary check for every family that %s lists as not covered', async (schema, file) => {
    const { attestation, ordinary } = await validateWithRattle(readFileSync(file));
    // The three limits that no rule holds have no family.
    expect(ordinary?.families).toHaveLength(attestation.notCovered.length - (schema === 'IFC2X3' ? 0 : 3));
  }, 60_000);

  it('names each check that no program makes there, so that no file can pass', async () => {
    const { valid, notEvaluated } = await validateWithRattle(readFileSync(IFC2X3), { expressSchema: IFC2X3_EXP });
    // The ordinary checker adds what it finds broken there, but does not close these checks.
    expect(notEvaluated.filter(({ owner }) => owner !== 'rattle')).toMatchObject([{ label: 'IfcShapeRepresentation.WR24' }]);
    expect({ valid, open: notEvaluated.filter(({ owner }) => owner === 'rattle').map(({ label, reason }) => `${label}: ${reason}`) }).toEqual({
      valid: false, open: ['IfcShapeModel.WR11', 'INVERSE and UNIQUE rules', 'entity WHERE rules', 'attribute value types'].map(label => `${label}: No verified program checks this for IFC2X3`),
    });
  }, 60_000);
});

describe('openChecks', () => {
  const checks = {
    integrity: 'complete', 'field-ledger': 'complete', 'shape-wr11': 'complete', inverse: 'complete', unique: 'complete',
    'single-project': 'complete', placement: 'complete', 'entity-where': 'complete', 'attribute-type': 'complete',
  } as const;

  it('lists every check that is not complete and not accounted for, whatever its state', () => {
    expect(openChecks(checks, new Set(), 'IFC4')).toEqual([]);
    for (const check of Object.keys(checks) as RattleCheck[]) {
      for (const status of ['timed-out', 'not-installed', 'refused', 'unsupported'] as const) {
        expect(openChecks({ ...checks, [check]: status }, new Set(), 'IFC4'), `${check} ${status}`).toHaveLength(1);
      }
    }
    expect(openChecks({ ...checks, placement: 'refused' }, new Set(['placement']), 'IFC4')).toEqual([]);
  });
});

// The programs of ifc-rattle v0.1.0 to v0.3.0 accept these numbers. When a later release refuses them, this expectation changes to a finding.
describe.skipIf(!installedUnified)('malformed numbers with the real programs', () => {
  const file = (value: string) => Buffer.from(readFileSync(path('../../../apps/certify-web/public/samples/clean-ifc4.ifc'), 'latin1').replace(/ENDSEC;\s*END-ISO/, `#9001=IFCCARTESIANPOINT((${value},0.,0.));\n$&`), 'latin1');
  it.each([['5E-05', 'no decimal point'], ['5e-05', 'no decimal point'], ['.5', 'no digit before the decimal point'], ['1.e2', 'a lower-case e']])('keep a file with %s from passing', async (value, fault) => {
    const source = file(value), start = source.indexOf(`((${value},`) + 2;
    const report = await validateWithRattle(source);
    expect(report).toMatchObject({ valid: false, findings: [] });
    // The ordinary checker does not read such a number either, and says so in an entry of its own.
    expect(report.notEvaluated.filter(({ owner }) => owner === 'rattle')).toEqual([{ scope: 'schema', owner: 'rattle', label: 'STEP numbers', reason: `1 malformed number, the first in #9001 at bytes ${start} to ${start + value.length}: ${value} has ${fault.startsWith('no decimal') ? 'an exponent but no decimal point' : fault}` }]);
  }, 60_000);
  it.each(['5.E-05', '-0.5', '+1.'])('let a file with %s pass', async value => {
    expect(await validateWithRattle(file(value))).toMatchObject({ valid: true, findings: [], notEvaluated: [] });
  }, 60_000);
  it('keep a file with 1.E400 open, which STEP allows but the ordinary checker cannot hold', async () => {
    const report = await validateWithRattle(file('1.E400'));
    expect(report).toMatchObject({ valid: false, findings: [], notEvaluated: [{ owner: '@ifc-lite/validate', reason: expect.stringContaining('1.E400') }] });
    expect(await validateWithRattle(file('1.E400'), { ordinaryChecks: false })).toMatchObject({ valid: true, notEvaluated: [] });
  }, 60_000);
});

describe.skipIf(!installedUnified || !installed.binaries['ifc-exp'])('malformed strings and numbers with the real programs', () => {
  const schemas = path('../../codegen/schemas/');
  it.each([
    ['IFC2X3', 'IFC2X3_TC1.exp', ''], ['IFC4', 'IFC4_ADD2_TC1.exp', ',$,$'], ['IFC4X3', 'IFC4X3.exp', ',$,$'],
  ])('are findings in %s on every path', async (name, exp, rest) => {
    const file = (value: string) => Buffer.from(`ISO-10303-21;HEADER;FILE_SCHEMA(('${name}'));ENDSEC;DATA;#1=IFCMATERIAL('${value}'${rest});ENDSEC;END-ISO-10303-21;`, 'latin1');
    const strings = async (value: string, options: { expressSchema?: string }) => {
      const source = file(value), report = await validateWithRattle(source, options);
      expect(report.notEvaluated.map(({ label }) => label)).not.toContain('STEP strings');
      return report.findings.map(finding => `${finding.rule} #${finding.instance} ${at(source, finding)}`);
    };
    for (const options of [{ expressSchema: join(schemas, exp) }, ...(name === 'IFC2X3' ? [] : [{}])]) {
      for (const value of ['a\\b', '\\X\\e9', '\\X2\\00E9', '\\Q\\', '\xe9']) {
        expect(await strings(value, options), value).toEqual([`string-syntax #1 '${value}'`]);
      }
      expect(await strings('caf\\X2\\00E9\\X0\\', options)).toEqual([]);
    }
  }, 60_000);

  it.each<[string, string, { expressSchema?: string }]>([
    ['IFC2X3', '', { expressSchema: join(schemas, 'IFC2X3_TC1.exp') }],
    ['IFC4', ',$,$', {}],
    ['IFC4X3', ',$,$', {}],
  ])('are no finding in %s when characters written directly in UTF-8 are the only fault', async (name, rest, options) => {
    const check = (...names: string[]) => validateWithRattle(Buffer.from(`ISO-10303-21;HEADER;FILE_SCHEMA(('${name}'));ENDSEC;DATA;${
      names.map((value, i) => `#${i + 1}=IFCMATERIAL(${value}${rest});`).join('')}ENDSEC;END-ISO-10303-21;`, 'latin1'), options);
    const open = ({ notEvaluated }: RattleValidationReport) => notEvaluated.filter(({ label }) => label === 'STEP strings').map(({ reason }) => reason);

    const alone = await check("'B\xc3\xbcro'", "'\xc3\xa9'");
    expect(alone).toMatchObject({ valid: false, findings: [] });
    expect(open(alone)).toEqual([expect.stringContaining('such as "ü" in #1. ')]);

    const beside = await check('$', "'B\xc3\xbcro'", "'a\\b'", "'\xc3\xbc\xfc'", "'\xc3\xbc\\b'", "'\xfc'");
    expect(brief(beside).sort()).toEqual(['not-optional #1 IfcMaterial.Name', 'string-syntax #3', 'string-syntax #4', 'string-syntax #5', 'string-syntax #6']);
    expect(open(beside)).toEqual([expect.stringContaining('such as "ü" in #2. ')]);
  }, 60_000);

  it.each<[string, string, { expressSchema?: string }]>([
    ['IFC2X3 with its schema file', '', { expressSchema: join(schemas, 'IFC2X3_TC1.exp') }],
    ['IFC4 with its schema file', ',$,$', { expressSchema: join(schemas, 'IFC4_ADD2_TC1.exp') }],
    ['IFC4X3 with its schema file', ',$,$', { expressSchema: join(schemas, 'IFC4X3.exp') }],
    ['IFC4X3', ',$,$', {}],
  ])('are named beside another finding, and a malformed number stays open, in %s', async (name, rest, options) => {
    const check = (records: string) => validateWithRattle(Buffer.from(`ISO-10303-21;HEADER;FILE_SCHEMA(('${name.split(' ')[0]}'));ENDSEC;DATA;${records}ENDSEC;END-ISO-10303-21;`, 'latin1'), options);
    const text = await check(`#1=IFCMATERIAL($${rest});#2=IFCMATERIAL('a\\b'${rest});`);
    expect(brief(text).sort()).toEqual(['not-optional #1 IfcMaterial.Name', 'string-syntax #2']);
    expect(text.valid).toBe(false);
    const direct = await check(`#1=IFCMATERIAL($${rest});#2=IFCMATERIAL('B\xc3\xbcro'${rest});#3=IFCMATERIAL('a\\b'${rest});#4=IFCMATERIAL('\xc3\xbc\xfc'${rest});`);
    expect(brief(direct).sort()).toEqual(['not-optional #1 IfcMaterial.Name', 'string-syntax #3', 'string-syntax #4']);
    expect(direct.findings.find(({ instance }) => instance === 4)?.message).toMatch(/^The text in #4 contains the byte FC \(at byte \d+ of the file\)/);
    expect(direct.notEvaluated).toContainEqual(expect.objectContaining({ label: 'STEP strings', reason: expect.stringContaining('such as "ü" in #2. ') }));
    const number = await check('#1=IFCCARTESIANPOINT((5e-05,0.,0.));');
    expect(number).toMatchObject({ valid: false, findings: [] });
    expect(number.notEvaluated).toContainEqual(expect.objectContaining({ label: 'STEP numbers', reason: expect.stringMatching(/^1 malformed number, the first in #1 .*5e-05/) }));
  }, 60_000);

  it('are named beside another finding of ifc-certify', async () => {
    const source = corpus('broken/wall-missing-globalid.ifc').toString('latin1').replace(/ENDSEC;\s*END-ISO/, "#9000=IFCMATERIAL('a\\b',$,$);\n$&");
    expect(brief(await validateWithRattle(Buffer.from(source, 'latin1')))).toEqual(['not-optional #42 IfcWall.GlobalId', 'string-syntax #9000']);
  });

  it('stay open for IFC2X3 without its schema', async () => {
    // No release holds the schema, but someone can put it beside the programs, so use a folder without it.
    expect((await validateWithRattle(readFileSync(IFC2X3), { binDir: installedWithout() })).notEvaluated).toContainEqual(expect.objectContaining({ label: 'STEP strings', reason: expect.stringContaining('IFC2X3_TC1.exp') }));
  });
});

describe('locating the verified programs', () => {
  const linux = { platform: 'linux', arch: 'x64', env: {} };

  it('reports other platforms, missing directories and incomplete ones', async () => {
    expect(locateRattleBinaries('/x', { ...linux, platform: 'darwin' })).toMatchObject({ available: false, binaries: {}, reason: expect.stringContaining('Linux on x86-64') });
    expect(locateRattleBinaries('/does-not-exist', linux)).toMatchObject({ available: false, reason: expect.stringContaining('ifc-bind') });
    const empty = mkdtempSync(join(tmpdir(), 'rattle-empty-'));
    temporary.push(empty);
    writeFileSync(join(empty, 'ifc-bind'), 'not executable', { mode: 0o644 });
    expect(locateRattleBinaries(empty, linux).binaries).toEqual({});
    await expect(validateWithRattle('', { binDir: empty })).rejects.toBeInstanceOf(RattleUnavailableError);
  });

  it('prefers an explicit directory over IFC_LITE_RATTLE_BIN and never falls through a wrong one', () => {
    const host = { ...linux, env: { IFC_LITE_RATTLE_BIN: '/from-env' } };
    expect(locateRattleBinaries(undefined, host).binDir).toBe('/from-env');
    expect(locateRattleBinaries('/explicit', host).binDir).toBe('/explicit');
  });
});

const PROGRAMS = ['ifc-parse', 'ifc-check', 'ifc-bind', 'ifc-rel', 'ifc-project', 'ifc-place'] as const;
const OPTIONAL_PROGRAMS = ['ifc-schema-check', 'ifc-certify', 'ifc-exp', 'ifc-where', 'ifc-type'] as const;

/** A directory of stand-ins that drain stdin and give a fixed answer. */
function standIns(answers: Partial<Record<(typeof PROGRAMS)[number] | (typeof OPTIONAL_PROGRAMS)[number], string>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rattle-stand-in-'));
  temporary.push(dir);
  for (const name of [...PROGRAMS, ...OPTIONAL_PROGRAMS.filter(name => answers[name])]) {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\nread -r mode; /bin/cat > /dev/null\n${answers[name] ?? 'exit 0'}\n`);
    chmodSync(file, 0o755);
  }
  return dir;
}

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('answers the adapter must not accept', () => {
  const source = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((1.,0.));ENDSEC;END-ISO-10303-21;";
  const record = source.indexOf('#1');
  const ledger = 'case $mode in W4) exit 0;; esac; echo "R 1 174 1 0 5 6 48 0"';
  const parse = `echo "R 1 ${record + 3} ${record + 15} ${record} ${source.indexOf('ENDSEC;END')}"`;

  it.each<[string, Parameters<typeof standIns>[0], RegExp]>([
    ['a crash', { 'ifc-rel': 'kill -SEGV $$' }, /SIGSEGV/],
    ['an undocumented status', { 'ifc-bind': 'exit 4' }, /exit status 4/],
    ['text that is not a report', { 'ifc-bind': ledger, 'ifc-place': 'echo oops' }, /unexpected line/],
    ['a truncated report', { 'ifc-bind': ledger, 'ifc-place': 'printf "P 1 1"' }, /unexpected line/],
    ['a ledger that skips records', {}, /covers 0 of 1 records/],
    ['a certificate whose summary disagrees with its rows',
      { 'ifc-certify': 'echo "CERTIFY 1"; echo "S 1 1 0 0 0 0 0 0 0 0 0 0 0 0"; echo "R 1 174 1 0 5 6 48 0"' }, /its summary says 1 1/],
    ['another certificate version', { 'ifc-certify': 'echo "CERTIFY 2"' }, /unexpected line: CERTIFY 2/],
    ['an empty certificate', { 'ifc-certify': 'exit 0' }, /no summary/],
    ['a different entity table', { 'ifc-bind': 'echo "R 1 0 1 0 5 6 48 0"' }, /does not match IFC4_ADD2_TC1/],
  ])('%s', async (_name, answers, message) => {
    const run = validateWithRattle(source, { binDir: standIns({ 'ifc-parse': parse, ...answers }) });
    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.toBeInstanceOf(RattleExecutionError);
  });

  describe('a certificate with a WR11 refusal', () => {
    const project = "IFCPROJECT('0000000000000000000001',$,$,$,$,$,$,$,$);";
    const file = `ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCREPRESENTATIONMAP($,$);#2=${project}#3=${project}ENDSEC;END-ISO-10303-21;`;
    const rows = 'R 1 57 77 54 83\nR 2 86 96 83 139\nR 3 142 152 139 195';
    // The complete answer of ifc-certify to this file.
    const unset = (from: number) => Array.from({ length: 8 }, (_, i) => ` ${from + 2 * i} ${from + 2 * i + 1} 49 0`).join('');
    const certificate = [
      'CERTIFY 1', 'S 3 2 0 0 20 0 2 1 0 1 2 0 0 0', 'R 1 568 2 0 78 79 48 1 80 81 48 1',
      `R 2 458 9 0 97 121 55 0${unset(122)}`, `R 3 458 9 0 153 177 55 0${unset(178)}`,
      ...[18, 19, 77, 78, 79, 80, 81, 82, 83].flatMap(rule => [`I ${rule} 2 0 1`, `I ${rule} 3 0 1`]),
      'I 127 1 0 1', 'I 128 1 0 1', 'U 3 2 2 1', 'U 3 3 2 0', 'WERR', 'J 2',
    ];
    const validate = (lines: string[]) => validateWithRattle(file, {
      binDir: standIns({ 'ifc-parse': `/bin/cat <<'END'\n${rows}\nEND`, 'ifc-certify': `/bin/cat <<'END'\n${lines.join('\n')}\nEND\nexit 1` }), ordinaryChecks: false,
    });

    it('has an ordinary check for every family it lists as not covered', async () => {
      const { attestation, ordinary } = await validateWithRattle(file, { binDir: standIns({ 'ifc-parse': `/bin/cat <<'END'\n${rows}\nEND`, 'ifc-certify': `/bin/cat <<'END'\n${certificate.join('\n')}\nEND\nexit 1` }) });
      expect(attestation.notCovered).toHaveLength(8);
      expect(ordinary?.families).toHaveLength(5);
    });

    it('leaves WR11 undecided and keeps every other finding', async () => {
      const report = await validate(certificate);
      expect(brief(report)).toEqual([
        'not-optional #1 IfcRepresentationMap.MappingOrigin', 'not-optional #1 IfcRepresentationMap.MappedRepresentation',
        'IfcRoot.UR1 #3 IfcRoot.GlobalId', 'IfcSingleProjectInstance.WR1 #3',
      ]);
      expect(report.valid).toBe(false);
      expect(report.notEvaluated).toMatchObject([
        { label: 'IfcShapeModel.WR11', reason: expect.stringContaining('does not hold plain references') }, { label: 'entity WHERE rules' }, { label: 'attribute value types' },
      ]);
      expect(report.attestation).toMatchObject({
        checks: { 'shape-wr11': 'refused', 'field-ledger': 'complete', inverse: 'complete', unique: 'complete', 'single-project': 'complete', placement: 'complete' },
        counts: { records: 3, failedFields: 2, shapes: { checked: 0, violations: 0 }, inverse: { checked: 20 }, unique: { checked: 2, violations: 1 } },
      });
      // The single-check programs would answer the same, so they are not asked.
      expect(report.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-certify', 'ifc-check', 'ifc-parse']);
    });

    const change = (from: string, ...to: string[]) => certificate.flatMap(line => (line === from ? to : [line]));
    it.each<[string, string[], RegExp]>([
      ['a repeated refusal', change('WERR', 'WERR', 'WERR'), /unexpected line: WERR/],
      ['a refusal beside a verdict', change('WERR', 'WERR', 'W 1 0 0 0 0'), /unexpected line: WERR/],
      ['a refusal that the summary does not count', change(certificate[1], 'S 3 2 0 0 20 0 2 1 0 0 2 0 0 0'), /unexpected line: WERR/],
      ['a counted refusal without its row', change('WERR'), /its summary says 3 2/],
      ['another word with the same tag', change('WERR', 'WARN'), /unexpected line: WARN/],
    ])('rejects %s', async (_name, lines, message) => {
      const run = validate(lines);
      await expect(run).rejects.toThrow(message);
      await expect(run).rejects.toBeInstanceOf(RattleExecutionError);
    });
  });

  describe('a certificate that refuses a malformed string without naming it', () => {
    const file = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCMATERIAL('a\\b',$,$);ENDSEC;END-ISO-10303-21;";
    // The complete answer of ifc-certify v0.1.0 to this file. Only the exit status tells it from a clean one.
    const certificate = ['CERTIFY 1', 'S 1 0 0 0 6 0 0 0 0 0 0 0 0 0', 'R 1 355 3 0 69 74 48 0 75 76 49 0 77 78 49 0',
      ...[63, 64, 65, 67, 68, 69].map(rule => `I ${rule} 1 0 1`)];
    const validate = (status: number) => validateWithRattle(file, {
      binDir: standIns({ 'ifc-parse': 'echo "R 1 57 68 54 80"', 'ifc-certify': `/bin/cat <<'END'\n${certificate.join('\n')}\nEND\nexit ${status}` }),
    });

    it('leaves the file undecided', async () => {
      const report = await validate(1);
      expect(report.findings).toEqual([]);
      expect(report.notEvaluated).toContainEqual(expect.objectContaining({ label: 'STEP strings', reason: expect.stringContaining('malformed string') }));
    });

    it('reports nothing of the kind when the program accepts the file', async () => {
      expect((await validate(0)).notEvaluated.map(({ label }) => label)).not.toContain('STEP strings');
    });
  });

  // The programs accept all of these numbers, so the stand-ins answer every file alike.
  describe('programs that accept a malformed number', () => {
    const validate = (value: string) => {
      const record = `#1=IFCDIRECTION((${value},0.));`, start = source.indexOf('#1');
      const file = source.replace(/#1=.*?;/, record), number = file.indexOf(value, start);
      const report = validateWithRattle(file, { binDir: standIns({ 'ifc-parse': `echo "R 1 ${start + 3} ${start + 15} ${start} ${start + record.length}"`, 'ifc-bind': ledger }) });
      return { report, bytes: `bytes ${number} to ${number + value.length}` };
    };

    it.each([
      ['5e-05', 'has an exponent but no decimal point'], ['.5', 'has no digit before the decimal point'], ['1.e2', 'has a lower-case e'],
    ])('leaves a file with %s undecided', async (value, fault) => {
      const { report, bytes } = validate(value);
      expect(await report).toMatchObject({ valid: false, findings: [] });
      expect((await report).notEvaluated).toContainEqual({ scope: 'schema', owner: 'rattle', label: 'STEP numbers', reason: `1 malformed number, the first in #1 at ${bytes}: ${value} ${fault}` });
    });

    it.each(['5.E-05', '-0.5', '+1.', '1.E2'])('accepts the numbers of a file with %s', async value => {
      // The stand-ins leave other checks out, so the file as a whole stays open.
      const { findings, notEvaluated } = await validate(value).report;
      expect({ findings, numbers: notEvaluated.filter(({ label }) => label === 'STEP numbers') }).toEqual({ findings: [], numbers: [] });
    });
  });

  describe('the strings of a file that is checked against the raw schema, as IFC2X3 always is', () => {
    const file = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC2X3'));ENDSEC;DATA;#1=IFCMATERIAL('a\\b');ENDSEC;END-ISO-10303-21;";
    // The complete answers of v0.2.0 to this file. Every program but ifc-certify accepts it.
    const others = { 'ifc-parse': 'echo "R 1 59 70 56 78"', 'ifc-exp': 'echo "R 1 305 1 0 71 76 48 0"' };
    const clean = 'echo "CERTIFY 1"; echo "S 1 0 0 0 0 0 0 0 0 0 0 0 0 0"';
    const validate = (certify?: string, timeoutMs?: number) => validateWithRattle(file, {
      binDir: standIns({ ...others, ...(certify ? { 'ifc-certify': certify } : {}) }), expressSchema: Buffer.from('schema'), timeoutMs,
    });
    const strings = ({ notEvaluated }: RattleValidationReport) => notEvaluated.filter(({ label }) => label === 'STEP strings');

    it.each<[string, string | undefined, string]>([
      ['finds a violation without naming it', `${clean}; exit 1`, 'does not name'],
      ['refuses the file', 'exit 2', 'refused the file'],
      ['is not installed', undefined, 'not in'],
    ])('stay open when ifc-certify %s', async (_name, certify, reason) => {
      const report = await validate(certify);
      expect(report).toMatchObject({ valid: false, findings: [] });
      expect(strings(report)).toMatchObject([{ reason: expect.stringContaining(reason) }]);
    });

    it('are a finding when ifc-certify names a malformed one', async () => {
      const report = await validate(`${clean}; echo "X 1 71 76"; exit 1`);
      expect(report.findings).toEqual([{
        category: 'schema', rule: 'string-syntax', instance: 1, entity: 'IfcMaterial', check: 'integrity', schema: 'IFC2X3', span: { start: 71, end: 76 },
        message: "The string at bytes 71 to 76 is malformed: 'a\\b'",
      }]);
      expect(strings(report)).toEqual([]);
    });

    it('stay open when ifc-certify names only texts with characters in UTF-8', async () => {
      const named = async (text: string) => {
        const source = Buffer.from(file.replace("'a\\b'", `'${text}'`), 'latin1'), more = text.length - 3, end = 76 + more;
        return validateWithRattle(source, {
          binDir: standIns({
            'ifc-parse': `echo "R 1 59 70 56 ${78 + more}"`, 'ifc-exp': `echo "R 1 305 1 0 71 ${end} 48 0"`, 'ifc-certify': `${clean}; echo "X 1 71 ${end}"; exit 1`,
          }), expressSchema: Buffer.from('schema'),
        });
      };
      const direct = await named('B\xc3\xbcro');
      expect(direct).toMatchObject({ valid: false, findings: [] });
      expect(strings(direct)).toMatchObject([{ reason: expect.stringMatching(/^At least one text .* such as "ü" in #1\. .* as `\\X2\\00FC\\X0\\`, and check the file again\.$/) }]);
      for (const [text, message] of [['B\xfcro', 'neither ASCII nor UTF-8'], ['\xc3\xbc\\b', 'is malformed: ']]) {
        const report = await named(text);
        expect(report.findings, text).toMatchObject([{ rule: 'string-syntax', instance: 1, message: expect.stringContaining(message) }]);
        expect(strings(report), text).toEqual([]);
      }
    });

    it('stay open when ifc-certify is too slow', async () => {
      expect(strings(await validate('while :; do :; done', 1_000))).toMatchObject([{ reason: expect.stringContaining('1000 ms') }]);
    });

    it('are settled when ifc-certify accepts the file', async () => {
      expect(strings(await validate(clean))).toEqual([]);
    });

    it.each([['a named string in an accepted file', `${clean}; echo "X 1 71 76"`], ['a broken row', `${clean}; echo "X 1 71"; exit 1`], ['no summary', 'echo "CERTIFY 1"'], ['a string of an unknown record', `${clean}; echo "X 2 71 76"; exit 1`]])('reject %s', async (_name, certify) => {
      await expect(validate(certify)).rejects.toBeInstanceOf(RattleExecutionError);
    });
  });

  describe('v0.3.0 program name (ifc-schema-check) and exit status 65 (NOT SUPPORTED)', () => {
    const cleanStep = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((1.,0.));ENDSEC;END-ISO-10303-21;";
    const okCertify = 'echo "CERTIFY 1"; echo "S 1 0 0 0 0 0 0 0 0 0 0 0 0 0"; echo "R 1 174 1 0 70 77 48 0"';
    const parseRow = 'echo "R 1 57 69 54 78"';

    it('uses ifc-schema-check when present and prefers it over ifc-certify', async () => {
      const binOnlyNew = standIns({ 'ifc-parse': parseRow, 'ifc-schema-check': okCertify });
      const reportNew = await validateWithRattle(cleanStep, { binDir: binOnlyNew, ordinaryChecks: false });
      expect(reportNew.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-check', 'ifc-parse', 'ifc-schema-check']);
      expect(reportNew.attestation.checks).toMatchObject({ 'field-ledger': 'complete', placement: 'complete' });

      const binBoth = standIns({ 'ifc-parse': parseRow, 'ifc-schema-check': okCertify, 'ifc-certify': 'exit 99' });
      const reportBoth = await validateWithRattle(cleanStep, { binDir: binBoth, ordinaryChecks: false });
      expect(reportBoth.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-check', 'ifc-parse', 'ifc-schema-check']);
    });

    it('reports NOT EVALUATED when a v0.3.0 program exits 65 with NOT SUPPORTED', async () => {
      const binDir = standIns({
        'ifc-parse': 'echo "NOT SUPPORTED"; exit 65',
        'ifc-check': 'echo "NOT SUPPORTED"; exit 65',
        'ifc-schema-check': 'echo "NOT SUPPORTED"; exit 65',
      });
      const report = await validateWithRattle(cleanStep, { binDir, ordinaryChecks: false });
      expect(report).toMatchObject({
        schema: 'unsupported',
        valid: false,
        findings: [],
        notEvaluated: [{ scope: 'schema', owner: 'rattle', label: 'whole file', reason: expect.stringContaining('NOT SUPPORTED') }],
      });
      expect(Object.values(report.attestation.checks).every(status => status === 'refused')).toBe(true);
    });

    it('stops before single-check fallback when ifc-parse exits 65 even if ifc-check exits 0 and unified exits 2', async () => {
      const binDir = standIns({
        'ifc-parse': 'echo "NOT SUPPORTED"; exit 65',
        'ifc-check': 'exit 0',
        'ifc-schema-check': 'exit 2',
        'ifc-bind': 'exit 99',
        'ifc-rel': 'exit 99',
        'ifc-project': 'exit 99',
        'ifc-place': 'exit 99',
      });
      const report = await validateWithRattle(cleanStep, { binDir, ordinaryChecks: false });
      expect(report).toMatchObject({
        schema: 'unsupported',
        valid: false,
        findings: [],
        notEvaluated: [{ scope: 'schema', owner: 'rattle', label: 'whole file', reason: expect.stringContaining('NOT SUPPORTED') }],
      });
      expect(report.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-check', 'ifc-parse', 'ifc-schema-check']);
    });

    it('stops before single-check fallback when ifc-where exits 65 even if ifc-parse/ifc-check exit 0 and unified exits 2', async () => {
      const binDir = standIns({
        'ifc-parse': parseRow,
        'ifc-check': 'exit 0',
        'ifc-schema-check': 'exit 2',
        'ifc-where': 'echo "NOT SUPPORTED"; exit 65',
        'ifc-bind': 'exit 99',
        'ifc-rel': 'exit 99',
        'ifc-project': 'exit 99',
        'ifc-place': 'exit 99',
      });
      writeFileSync(join(binDir, 'ifc4.wherebin'), 'bundle');
      writeFileSync(join(binDir, 'ifc4.where.json'), JSON.stringify({ schema: 'IFC4_ADD2_TC1', compiled: 0, total: 0, rules: [] }));
      const report = await validateWithRattle(cleanStep, { binDir, ordinaryChecks: false });
      expect(report).toMatchObject({
        schema: 'unsupported',
        valid: false,
        findings: [],
        notEvaluated: [{ scope: 'schema', owner: 'rattle', label: 'whole file', reason: expect.stringContaining('NOT SUPPORTED') }],
      });
      expect(report.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-check', 'ifc-parse', 'ifc-schema-check', 'ifc-where']);
    });

    it('fails closed with RattleExecutionError if exit 65 writes unexpected output', async () => {
      const binDir = standIns({ 'ifc-parse': 'echo "GARBAGE"; exit 65', 'ifc-schema-check': okCertify });
      await expect(validateWithRattle(cleanStep, { binDir, ordinaryChecks: false })).rejects.toBeInstanceOf(RattleExecutionError);

      const whereBad = standIns({ 'ifc-parse': parseRow, 'ifc-schema-check': 'exit 2', 'ifc-where': 'echo "GARBAGE"; exit 65' });
      writeFileSync(join(whereBad, 'ifc4.wherebin'), 'bundle');
      writeFileSync(join(whereBad, 'ifc4.where.json'), JSON.stringify({ schema: 'IFC4_ADD2_TC1', compiled: 0, total: 0, rules: [] }));
      await expect(validateWithRattle(cleanStep, { binDir: whereBad, ordinaryChecks: false })).rejects.toBeInstanceOf(RattleExecutionError);
    });
  });

  it('a slow program leaves its own check undecided and keeps the other verdicts', async () => {
    const report = await validateWithRattle(source, { binDir: standIns({ 'ifc-parse': parse, 'ifc-bind': ledger, 'ifc-rel': 'while :; do :; done' }), timeoutMs: 1_000, ordinaryChecks: false });
    expect(report.valid).toBe(false);
    expect(report.attestation.checks).toMatchObject({ inverse: 'timed-out', unique: 'timed-out', 'field-ledger': 'complete' });
    expect(report.notEvaluated).toMatchObject([
      { label: 'INVERSE and UNIQUE rules', reason: expect.stringContaining('1000 ms') }, { label: 'STEP strings' }, { label: 'entity WHERE rules' }, { label: 'attribute value types' },
    ]);
  });
});
