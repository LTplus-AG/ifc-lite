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
  type RattleFinding, type RattleValidationReport,
} from '../src/rattle/index.js';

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
  it('reports the 22 field and 140 WR11 failures and every placement', async () => {
    const source = readFileSync(AC20);
    const comparison = await compareWithJsValidator(source);
    const report = comparison.rattle;
    const { attestation } = report;
    expect(attestation).toMatchObject({
      engine: 'rattle', schemaFamily: 'IFC4', sourceBytes: source.length,
      sourceSha256: 'ea6f04eaf92fac4d7ad0038bc3d2dfea4c094dd3f516ecc33c50bf1835ca108d',
      counts: {
        records: 44249, fields: 90166, failedFields: 22, findings: 162, shapes: { checked: 253, violations: 140 },
        inverse: { rules: 153, checked: 119769, violations: 0 }, unique: { rules: 4, checked: 1306, violations: 0 },
      },
      placements: { total: 127, rational: 126, irrational: 1, errors: 0, irrationalIds: [502] },
    });
    expect(tally(report.findings, 'field-ledger')).toBe(22);
    expect(tally(report.findings, 'shape-wr11')).toBe(140);
    expect(report.valid).toBe(false);
    expect(report.notEvaluated).toEqual([]);
    for (const finding of report.findings.filter(f => f.check === 'shape-wr11')) expect(at(source, finding)).toMatch(new RegExp(`^#${finding.instance}\\s*=`));
    expect(attestation.binariesUsed.map(b => b.name).sort()).toEqual(installed.binaries['ifc-certify']
      ? ['ifc-certify', 'ifc-check', 'ifc-parse']
      : ['ifc-bind', 'ifc-check', 'ifc-parse', 'ifc-place', 'ifc-project', 'ifc-rel']);
    for (const { name, sha256 } of attestation.binariesUsed) {
      expect(sha256).toBe(createHash('sha256').update(readFileSync(installed.binaries[name]!)).digest('hex'));
    }
    expect({ onlyJs: comparison.onlyJs, onlyRattle: comparison.onlyRattle }).toEqual({ onlyJs: [], onlyRattle: [] });
    expect(comparison).toMatchObject({ agrees: true, matched: 162 });
  }, 120_000);
});

/** The installed programs without `without`, as links in a new directory. */
function installedWithout(...without: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'rattle-subset-'));
  temporary.push(dir);
  for (const [name, file] of Object.entries(installed.binaries)) if (!without.includes(name)) symlinkSync(file, join(dir, name));
  return dir;
}

describe.skipIf(!installed.binaries['ifc-certify'] || !installed.binaries['ifc-bind'])('ifc-certify and the single-check programs', () => {
  const singleChecks = ['ifc-bind', 'ifc-rel', 'ifc-project', 'ifc-place'];
  const strip = ({ attestation: { binariesUsed: _used, ...attestation }, stats: { milliseconds: _ms, ...stats }, ...report }: RattleValidationReport) =>
    ({ ...report, attestation, stats });

  it.each([
    ['AC20', AC20], ['two projects', path('../parity/corpus/broken/two-projects.ifc')],
    ['a wrong attribute count', path('../parity/corpus/ifc4x3/broken/wall-attribute-count.ifc')],
    ['refused placements', path('../parity/corpus/broken/axis-without-refdirection.ifc')],
  ])('give the same report on %s', async (_name, file) => {
    const source = readFileSync(file);
    const [unified, single] = await Promise.all([
      validateWithRattle(source, { binDir: installedWithout(...singleChecks) }),
      validateWithRattle(source, { binDir: installedWithout('ifc-certify') }),
    ]);
    expect(unified.attestation.binariesUsed.map(b => b.name)).toContain('ifc-certify');
    expect(single.attestation.binariesUsed.map(b => b.name)).not.toContain('ifc-certify');
    expect(strip(unified)).toEqual(strip(single));
  }, 60_000);

  it('asks the single-check programs when ifc-certify refuses the whole file', async () => {
    // WR11 cannot read this map, and ifc-certify then gives no report at all.
    const source = corpus('broken/duplicate-globalid.ifc').toString('utf8')
      .replace(/ENDSEC;\s*END-ISO/, '#9000=IFCREPRESENTATIONMAP(#14,$);\nENDSEC;\nEND-ISO');
    const report = await validateWithRattle(source);
    expect(report.attestation.checks).toMatchObject({ 'shape-wr11': 'refused', 'field-ledger': 'complete', unique: 'complete', placement: 'complete' });
    expect(brief(report)).toEqual(expect.arrayContaining(['IfcRoot.UR1 #60 IfcRoot.GlobalId', 'not-optional #9000 IfcRepresentationMap.MappedRepresentation']));
    expect(report.notEvaluated).toMatchObject([{ label: 'IfcShapeModel.WR11' }]);
    const alone = await validateWithRattle(source, { binDir: installedWithout(...singleChecks) });
    expect(alone).toMatchObject({ valid: false, findings: [], attestation: { checks: { 'field-ledger': 'refused', placement: 'refused' } } });
    expect(alone.notEvaluated).toHaveLength(5);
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
      ['placement-location-2d', 'IfcAxis2Placement3D.LocationIs3D', /IFCAXIS2PLACEMENT3D/],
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
    const shared = await validateWithRattle(corpus(`${prefix}broken/shape-shared-by-two-products.ifc`));
    expect(brief(shared)).toEqual(['IfcShapeModel.WR11 #36', 'IfcShapeModel.WR11 #95']);
    const projects = await validateWithRattle(corpus(`${prefix}broken/two-projects.ifc`));
    expect(projects.findings).toMatchObject([{ category: 'global_rule', rule: 'IfcSingleProjectInstance.WR1', entity: 'IfcProject' }]);
  }, 120_000);

  it.each(manifest)('$file: agrees with the generated validator wherever both decide', async ({ file }) => {
    const { onlyJs, onlyRattle, rattle } = await compareWithJsValidator(corpus(file));
    expect({ onlyJs, onlyRattle, notEvaluated: rattle.notEvaluated }).toEqual({ onlyJs: [], onlyRattle: [], notEvaluated: [] });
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
    expect(report.notEvaluated).toMatchObject([{ owner: 'IfcLocalPlacement', label: '#9001' }]);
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
});

describe('locating the verified programs', () => {
  const linux = { platform: 'linux', arch: 'x64', env: {} };

  it('reports other platforms, missing directories and incomplete ones', async () => {
    expect(locateRattleBinaries('/x', { ...linux, platform: 'darwin' })).toMatchObject({ available: false, binaries: {}, reason: expect.stringContaining('Linux x64') });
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

/** A directory of stand-ins that drain stdin and give a fixed answer. */
function standIns(answers: Partial<Record<(typeof PROGRAMS)[number] | 'ifc-certify', string>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rattle-stand-in-'));
  temporary.push(dir);
  for (const name of [...PROGRAMS, ...(answers['ifc-certify'] ? ['ifc-certify' as const] : [])]) {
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

  it('a slow program leaves its own check undecided and keeps the other verdicts', async () => {
    const report = await validateWithRattle(source, { binDir: standIns({ 'ifc-parse': parse, 'ifc-bind': ledger, 'ifc-rel': 'while :; do :; done' }), timeoutMs: 1_000 });
    expect(report.valid).toBe(false);
    expect(report.attestation.checks).toMatchObject({ inverse: 'timed-out', unique: 'timed-out', 'field-ledger': 'complete' });
    expect(report.notEvaluated).toMatchObject([{ label: 'INVERSE and UNIQUE rules', reason: expect.stringContaining('1000 ms') }]);
  });
});
