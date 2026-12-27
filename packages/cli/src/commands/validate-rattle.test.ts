/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite validate --verified`. Tests that need the verified programs skip
 * when IFC_LITE_RATTLE_BIN (or the platform package) does not provide them.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { locateRattleBinaries, RattleUnavailableError, type RattleAttestation, type RattleValidationReport } from '@ifc-lite/validate/rattle';
import { buildCommandHelp } from '../help.js';
import { validateCommand } from './validate.js';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const CORPUS = path('../../../validate/parity/corpus/');
const VALID = join(CORPUS, 'base-ifc4.ifc');
const BROKEN = join(CORPUS, 'broken/wall-missing-globalid.ifc');
const AC20 = path('../../../../apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc');
const IFC2X3 = path('../../../georef-check/fixtures/clean-ifc2x3-epset.ifc');
const IFC2X3_EXP = path('../../../codegen/schemas/IFC2X3_TC1.exp');

interface Output {
  valid: boolean;
  schema: string | null;
  issues: Array<{ rule: string; severity: string; source?: string; entityId?: number; attribute?: string; span?: { start: number; end: number } }>;
  express?: { status: string };
  verified?: { status: string; valid: boolean; error?: string; fallback?: string; attestation?: RattleAttestation; findings: Array<{ rule: string }> };
}

async function run(args: string[], deps?: Parameters<typeof validateCommand>[1]) {
  let stdout = '', stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
  process.exitCode = 0;
  try {
    await validateCommand(args, deps);
    return { exitCode: process.exitCode, stdout, stderr, json: () => JSON.parse(stdout) as Output };
  } finally {
    vi.restoreAllMocks();
  }
}

afterEach(() => { process.exitCode = 0; });

const { available, binaries, bundles } = locateRattleBinaries();

describe.skipIf(!binaries['ifc-where'] || !binaries['ifc-type'] || Object.keys(bundles).length < 6)('validate --verified with the rule bundles', () => {
  it('reports all 170 AC20 failures and what it evaluated', async () => {
    const result = await run([AC20, '--verified', '--json']);
    expect(result.exitCode, result.stderr).toBe(1);
    const { verified, issues } = result.json();
    const count = (rule: string) => verified!.findings.filter(f => f.rule === rule).length;
    expect(verified!.findings).toHaveLength(170);
    expect({
      required: count('not-optional'), ratio: count('IfcPositiveRatioMeasure.WR1'), wr11: count('IfcShapeModel.WR11'), wr22: count('IfcQuantityLength.WR22'),
      boundary: count('IfcRelSpaceBoundary.CorrectPhysOrVirt'), typeName: count('IfcTypeObject.NameRequired'), change: count('IfcOwnerHistory.CorrectChangeAction'),
    }).toEqual({ required: 5, ratio: 8, wr11: 140, wr22: 9, boundary: 5, typeName: 2, change: 1 });
    expect(verified!.attestation).toMatchObject({ whereRulesCompiled: 588, whereApplications: 38148, whereFailures: 157, typeSlotsChecked: 90166, typeFailures: 0 });
    expect(issues.filter(i => i.source === 'rattle')).toHaveLength(51);
  }, 60_000);

  it.each([
    ['wall-userdefined-without-objecttype', 'IfcWall.CorrectPredefinedType', undefined],
    ['wall-typed-by-slab-type', 'IfcWall.CorrectTypeAssigned', undefined],
    ['wall-placement-wrong-entity', 'invalid-type', 'IfcWall.ObjectPlacement'],
    ['select-untyped-value', 'invalid-type', 'IfcPropertySingleValue.NominalValue'],
  ])('exits 1 for %s', async (file, rule, attribute) => {
    const result = await run([join(CORPUS, `broken/${file}.ifc`), '--verified', '--json']);
    expect(result.exitCode).toBe(1);
    const issue = result.json().issues.find(i => i.source === 'rattle');
    expect(issue).toMatchObject({ severity: 'error', rule });
    expect(issue?.attribute).toBe(attribute);
  }, 60_000);

  it('states the rule and type totals in the text report', async () => {
    const { stdout } = await run([VALID, '--verified']);
    expect(stdout).toMatch(/WHERE rules: \d+ applications of 588 compiled rules, 0 failures/);
    expect(stdout).toMatch(/Attribute types: \d+ values, 0 failures/);
  }, 60_000);
});

describe.skipIf(!available)('validate --verified with the verified programs', () => {
  it('exits 0 with an attestation for a valid file', async () => {
    const result = await run([VALID, '--verified', '--json']);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.json()).toMatchObject({
      valid: true, schema: 'IFC4',
      verified: {
        status: 'valid', findings: [],
        attestation: { engine: 'rattle', schemaFamily: 'IFC4', sourceSha256: createHash('sha256').update(readFileSync(VALID)).digest('hex') },
      },
    });
    expect(result.json().express).toBeUndefined();
  }, 60_000);

  it('exits 1 and lists each finding with its span, also next to --express', async () => {
    const result = await run([BROKEN, '--verified', '--express', '--json', '--rattle-bin', locateRattleBinaries().binDir!]);
    expect(result.exitCode).toBe(1);
    const output = result.json();
    expect(output.express?.status).toBe('invalid');
    const issue = output.issues.find(i => i.source === 'rattle');
    expect(issue).toMatchObject({ severity: 'error', rule: 'not-optional', entityId: 42, attribute: 'IfcWall.GlobalId' });
    expect(readFileSync(BROKEN).toString('latin1', issue!.span!.start, issue!.span!.end)).toBe('$');
    const text = await run([BROKEN, '--verified']);
    expect(text.stdout).toContain('Verified: invalid');
    expect(text.stdout).toContain('Not covered:');
  }, 60_000);

  it('needs the EXPRESS schema for IFC2X3 field checks', async () => {
    expect((await run([IFC2X3, '--verified', '--json', '--rattle-schema', IFC2X3_EXP])).exitCode).toBe(1);
    const missing = await run([IFC2X3, '--verified', '--json']);
    expect(missing.exitCode).toBe(2);
    expect(missing.json().verified?.status).toBe('not-evaluated');
  }, 60_000);
});

describe('validate --verified without the verified programs', () => {
  const unavailable = { validateVerified: () => Promise.reject(new RattleUnavailableError('no programs here')) };

  it('exits 2 with a remedy and no report', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'rattle-cli-'));
    try {
      const result = await run([VALID, '--verified', '--json', '--rattle-bin', empty]);
      expect(result).toMatchObject({ exitCode: 2, stdout: '' });
      expect(result.stderr).toContain('--fallback');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('runs the EXPRESS checks under --fallback and says the result is not verified', async () => {
    const valid = await run([VALID, '--verified', '--fallback', '--json'], unavailable);
    expect(valid.exitCode, valid.stderr).toBe(0);
    expect(valid.json()).toMatchObject({ express: { status: 'valid' }, verified: { status: 'unavailable', valid: false, fallback: 'express', error: 'no programs here' } });
    expect(valid.json().verified?.attestation).toBeUndefined();
    expect(valid.json().issues).toContainEqual(expect.objectContaining({ severity: 'warning', rule: 'verified-engine-unavailable' }));
    expect((await run([BROKEN, '--verified', '--fallback', '--json'], unavailable)).exitCode).toBe(1);
  }, 60_000);

  it('does not let --fallback hide a crashed engine', async () => {
    const result = await run([VALID, '--verified', '--fallback', '--json'], { validateVerified: () => Promise.reject(new Error('ifc-rel failed')) });
    expect(result.exitCode).toBe(2);
    expect(result.json()).toMatchObject({ valid: false, verified: { status: 'error', error: 'ifc-rel failed' } });
    expect(result.json().express).toBeUndefined();
  });

  it('caps listed findings and keeps the full set under verified', async () => {
    const findings = Array.from({ length: 60 }, (_, i) => ({ category: 'schema' as const, rule: 'abstract', instance: i + 1, message: 'm', check: 'field-ledger' as const }));
    const report = { schema: 'IFC4_ADD2_TC1', schemaIdentifiers: ['IFC4'], valid: false, findings, notEvaluated: [] } as unknown as RattleValidationReport;
    const output = (await run([VALID, '--verified', '--json'], { validateVerified: () => Promise.resolve(report) })).json();
    expect(output.issues.filter(i => i.source === 'rattle')).toHaveLength(51);
    expect(output.verified?.findings).toHaveLength(60);
  });

  it('rejects engine flags without --verified and documents them', async () => {
    await expect(run([VALID, '--fallback'])).rejects.toThrow('exit 1');
    await expect(run([VALID, '--verified', '--rattle-bin'])).rejects.toThrow('exit 1');
    expect(buildCommandHelp('test', 'validate')).toContain('--rattle-bin');
  });
});
