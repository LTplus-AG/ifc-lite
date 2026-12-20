/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CLI and contract tests for `ifc-lite validate <file> --express [--json]`.
 *
 * Exercises the real CLI subprocess for boundary behavior (valid, zero direction,
 * duplicate ID, unsupported schema, flags/help, lazy loading of `@ifc-lite/validate`,
 * and load-failure propagation), plus in-process `validateCommand` matrix coverage
 * for IFC2X3/IFC4/IFC4X3_ADD2, mixed structural/EXPRESS outcomes, header formatting,
 * 50-item summary capping with complete JSON findings, evaluation_error/notEvaluated,
 * pre-parse rejections, and `oci://` inputs.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCommand } from './validate.js';
import { buildCommandHelp, buildHelp } from '../help.js';
import { startTestRegistry } from '../oci-test-helpers.js';

const CLI_ENTRY = fileURLToPath(new URL('../index.ts', import.meta.url));
const TSX_PRELOAD = createRequire(import.meta.url).resolve('tsx');

const VALID_IFC4_LINES = [
  "#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);",
  "#2=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#3=IFCBUILDING('0Bldg00000000000000001',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#4=IFCBUILDINGSTOREY('0Storey000000000000001',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);",
  '#5=IFCDIRECTION((1.,0.,0.));',
  "#6=IFCRELAGGREGATES('0RelAgg000000000000001',$,$,$,#1,(#2));",
  "#7=IFCRELAGGREGATES('0RelAgg000000000000002',$,$,$,#2,(#3));",
  "#8=IFCRELAGGREGATES('0RelAgg000000000000003',$,$,$,#3,(#4));",
];

const VALID_IFC2X3_LINES = [
  "#1=IFCPERSON($,'Doe','Jane',$,$,$,$,$);",
  "#2=IFCORGANIZATION($,'Org',$,$,$);",
  '#3=IFCPERSONANDORGANIZATION(#1,#2,$);',
  "#4=IFCAPPLICATION(#2,'1.0','ifc-lite','ifc-lite');",
  '#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,1700000000);',
  '#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#7=IFCUNITASSIGNMENT((#6));',
  '#8=IFCCARTESIANPOINT((0.,0.,0.));',
  '#9=IFCAXIS2PLACEMENT3D(#8,$,$);',
  "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);",
  "#11=IFCPROJECT('0Project00000000000001',#5,'Project',$,$,$,$,(#10),#7);",
  "#12=IFCSITE('0Site00000000000000001',#5,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#13=IFCBUILDING('0Bldg00000000000000001',#5,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#14=IFCBUILDINGSTOREY('0Storey000000000000001',#5,'Storey',$,$,$,$,$,.ELEMENT.,0.);",
  "#15=IFCRELAGGREGATES('0RelAgg000000000000001',#5,$,$,#11,(#12));",
  "#16=IFCRELAGGREGATES('0RelAgg000000000000002',#5,$,$,#12,(#13));",
  "#17=IFCRELAGGREGATES('0RelAgg000000000000003',#5,$,$,#13,(#14));",
];

function buildStep(
  dataLines: string[],
  options: { schemaExpr?: string; fileNameRecord?: string } = {},
): string {
  const schemaExpr = options.schemaExpr ?? "('IFC4')";
  const fileNameRecord = options.fileNameRecord
    ?? "FILE_NAME('tiny.ifc','2026-01-01T00:00:00',('Author'),('Org'),'ifc-lite','ifc-lite','');";
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    fileNameRecord,
    `FILE_SCHEMA(${schemaExpr});`,
    'ENDSEC;',
    'DATA;',
    ...dataLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

interface ValidateJson {
  file: string;
  schema: string | null;
  entityCount: number;
  valid: boolean;
  errors: number;
  warnings: number;
  info: number;
  issues: Array<{
    severity: string;
    rule: string;
    message: string;
    entityId?: number;
    source?: string;
    category?: string;
    entity?: string;
    attribute?: string;
    schema?: string;
  }>;
  express?: {
    status: string;
    valid: boolean;
    schema: string | null;
    schemaIdentifiers: string[];
    schemaNote?: string;
    findings: Array<{
      category: string;
      schema?: string;
      rule: string;
      instance?: number;
      entity?: string;
      attribute?: string;
      message: string;
    }>;
    notEvaluated: Array<{ scope: string; owner: string; label: string; reason: string }>;
    stats: {
      instances: number;
      entityRuleEvaluations: number;
      typeRuleEvaluations: number;
      milliseconds: number;
    };
    error?: string;
  };
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeTempFile(name: string, content: string, dir = makeTempDir('ifc-lite-validate-express-')): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function runCli(args: string[], options: { extraNodeArgs?: string[]; cwd?: string } = {}) {
  const dir = options.cwd ?? makeTempDir('ifc-lite-validate-cli-');
  const config = join(makeTempDir('ifc-lite-validate-tsc-'), 'tsconfig.json');
  writeFileSync(
    config,
    JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }),
    'utf8',
  );
  return spawnSync(
    process.execPath,
    [...(options.extraNodeArgs ?? []), '--import', TSX_PRELOAD, CLI_ENTRY, ...args],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: config },
    },
  );
}

async function runValidate(
  args: string[],
  deps?: Parameters<typeof validateCommand>[1],
): Promise<{ exitCode: number; stdout: string; stderr: string; json: () => ValidateJson }> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk));
    return true;
  });
  process.exitCode = 0;
  try {
    await validateCommand(args, deps);
    const stdout = stdoutChunks.join('');
    const stderr = stderrChunks.join('');
    return {
      exitCode: typeof process.exitCode === 'number' ? process.exitCode : 0,
      stdout,
      stderr,
      json: () => JSON.parse(stdout) as ValidateJson,
    };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  delete process.env.IFC_LITE_OCI_USERNAME;
  delete process.env.IFC_LITE_OCI_PASSWORD;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ifc-lite validate --express (real CLI subprocess)', () => {
  it('validates valid, zero-direction, duplicate-id, and unsupported-schema tiny STEP through the real CLI', () => {
    const dir = makeTempDir('ifc-lite-validate-real-');
    const validFile = writeTempFile('valid.ifc', buildStep(VALID_IFC4_LINES), dir);
    const zeroDirFile = writeTempFile(
      'zero-dir.ifc',
      buildStep(VALID_IFC4_LINES.map(l => (l.startsWith('#5=') ? '#5=IFCDIRECTION((0.,0.,0.));' : l))),
      dir,
    );
    const dupIdFile = writeTempFile(
      'dup-id.ifc',
      buildStep([...VALID_IFC4_LINES, '#5=IFCDIRECTION((0.,1.,0.));']),
      dir,
    );
    const unsupportedFile = writeTempFile('ifc99.ifc', buildStep(VALID_IFC4_LINES, { schemaExpr: "('IFC99')" }), dir);

    // Default lightweight mode omits express payload and ignores EXPRESS-only rules.
    const defaultRun = runCli(['validate', zeroDirFile, '--json']);
    expect(defaultRun.status, defaultRun.stderr).toBe(0);
    const defaultJson = JSON.parse(defaultRun.stdout) as ValidateJson;
    expect(defaultJson.valid).toBe(true);
    expect(defaultJson.express).toBeUndefined();

    // Valid STEP passes under --express (exit 0).
    const validRun = runCli(['validate', validFile, '--express', '--json']);
    expect(validRun.status, validRun.stderr).toBe(0);
    const validJson = JSON.parse(validRun.stdout) as ValidateJson;
    expect(validJson).toMatchObject({
      valid: true,
      schema: 'IFC4',
      errors: 0,
      express: {
        status: 'valid',
        valid: true,
        schema: 'IFC4_ADD2_TC1',
        schemaIdentifiers: ['IFC4'],
        findings: [],
        notEvaluated: [],
      },
    });
    expect(validJson.express?.stats.instances).toBe(8);

    // Zero direction fails with IfcDirection.MagnitudeGreaterZero (exit 1).
    const zeroDirRun = runCli(['validate', zeroDirFile, '--express', '--json']);
    expect(zeroDirRun.status, zeroDirRun.stderr).toBe(1);
    const zeroDirJson = JSON.parse(zeroDirRun.stdout) as ValidateJson;
    expect(zeroDirJson.valid).toBe(false);
    expect(zeroDirJson.express?.status).toBe('invalid');
    expect(zeroDirJson.express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'entity_rule',
          schema: 'IFC4_ADD2_TC1',
          rule: 'IfcDirection.MagnitudeGreaterZero',
          instance: 5,
          entity: 'IfcDirection',
        }),
      ]),
    );

    // Duplicate STEP ID fails with duplicate-id (exit 1).
    const dupIdRun = runCli(['validate', dupIdFile, '--express', '--json']);
    expect(dupIdRun.status, dupIdRun.stderr).toBe(1);
    const dupIdJson = JSON.parse(dupIdRun.stdout) as ValidateJson;
    expect(dupIdJson.valid).toBe(false);
    expect(dupIdJson.express?.status).toBe('invalid');
    expect(dupIdJson.express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'schema', rule: 'duplicate-id', instance: 5 }),
      ]),
    );

    // Unsupported schema preserves original FILE_SCHEMA and exits 2 (never false valid).
    const unsupportedRun = runCli(['validate', unsupportedFile, '--express', '--json']);
    expect(unsupportedRun.status, unsupportedRun.stderr).toBe(2);
    const unsupportedJson = JSON.parse(unsupportedRun.stdout) as ValidateJson;
    expect(unsupportedJson.valid).toBe(false);
    expect(unsupportedJson.schema).toBe('IFC99');
    expect(unsupportedJson.express).toMatchObject({
      status: 'unsupported',
      valid: false,
      schema: 'unsupported',
      schemaIdentifiers: ['IFC99'],
    });
  }, 120_000);

  it('enforces CLI flags, -- terminator, extra args, missing file, and --help', () => {
    const dir = makeTempDir('ifc-lite-validate-flags-');
    const validFile = writeTempFile('valid.ifc', buildStep(VALID_IFC4_LINES), dir);
    writeTempFile('-dash.ifc', buildStep(VALID_IFC4_LINES), dir);

    // `--` lets a filename starting with `-` pass cleanly.
    const dashRun = runCli(['validate', '--express', '--json', '--', '-dash.ifc'], { cwd: dir });
    expect(dashRun.status, dashRun.stderr).toBe(0);
    expect((JSON.parse(dashRun.stdout) as ValidateJson).express?.status).toBe('valid');

    // Unknown flags and extra positionals are rejected rather than ignored.
    const unknown = runCli(['validate', validFile, '--bogus-flag']);
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toBe('');
    expect(unknown.stderr).toContain('--bogus-flag');

    const extraPos = runCli(['validate', validFile, validFile]);
    expect(extraPos.status).toBe(1);
    expect(extraPos.stdout).toBe('');
    expect(extraPos.stderr).toContain('Usage: ifc-lite validate');

    // Missing file under --express exits 2 with empty stdout.
    const missing = runCli(['validate', '/does-not-exist/tiny.ifc', '--express', '--json']);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('Error:');

    // Help documents --express.
    const helpRun = runCli(['validate', '--help']);
    expect(helpRun.status, helpRun.stderr).toBe(0);
    expect(helpRun.stdout).toContain('--express');
    expect(buildHelp('test')).toContain('validate  <file.ifc> [--express] [--json]');
    expect(buildCommandHelp('test', 'validate')).toContain('--express');
  }, 120_000);

  it('does not eagerly load @ifc-lite/validate in default mode and propagates load failure under --express', () => {
    const file = writeTempFile('lazy.ifc', buildStep(VALID_IFC4_LINES));
    const hookDir = makeTempDir('ifc-lite-validate-hook-');
    const loaderPath = join(hookDir, 'block-validate-loader.mjs');
    const preloadPath = join(hookDir, 'register-block-validate.mjs');
    // Uses module.register (Node >= 20.6) with POSIX-normalized matching so it works across Node 20/22/24 and Windows.
    writeFileSync(
      loaderPath,
      [
        'export async function resolve(specifier, context, nextResolve) {',
        "  const norm = specifier.replaceAll('\\\\', '/');",
        "  if (norm === '@ifc-lite/validate' || norm.includes('/packages/validate/')) {",
        "    throw new Error('blocked @ifc-lite/validate import');",
        '  }',
        '  const resolved = await nextResolve(specifier, context);',
        "  if (resolved.url.replaceAll('\\\\', '/').includes('/packages/validate/')) {",
        "    throw new Error('blocked @ifc-lite/validate import');",
        '  }',
        '  return resolved;',
        '}',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      preloadPath,
      [
        "import { register } from 'node:module';",
        "import { pathToFileURL } from 'node:url';",
        `register(pathToFileURL(${JSON.stringify(loaderPath)}).href);`,
      ].join('\n'),
      'utf8',
    );

    const defaultRun = runCli(['validate', file, '--json'], { extraNodeArgs: ['--import', preloadPath] });
    expect(defaultRun.status, defaultRun.stderr).toBe(0);
    expect((JSON.parse(defaultRun.stdout) as ValidateJson).valid).toBe(true);

    const expressRun = runCli(['validate', file, '--express', '--json'], { extraNodeArgs: ['--import', preloadPath] });
    expect(expressRun.status, expressRun.stderr).toBe(2);
    const json = JSON.parse(expressRun.stdout) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.schema).toBe('IFC4');
    expect(json.express).toMatchObject({
      status: 'error',
      valid: false,
      schema: null,
      schemaIdentifiers: ['IFC4'],
    });
    expect(json.express?.error).toContain('blocked @ifc-lite/validate import');
  }, 120_000);
});

describe('validateCommand --express matrix and edge contracts', () => {
  it('validates IFC2X3 and IFC2X3_TC1 against bundled IFC2X3 (TC1) tables and catches IFC2X3 rule failures', async () => {
    const ifc2x3Valid = writeTempFile('valid-2x3.ifc', buildStep(VALID_IFC2X3_LINES, { schemaExpr: "('IFC2X3')" }));
    const res2x3 = await runValidate([ifc2x3Valid, '--express', '--json']);
    expect(res2x3.exitCode).toBe(0);
    const json2x3 = res2x3.json();
    expect(json2x3).toMatchObject({
      valid: true,
      schema: 'IFC2X3',
      express: { status: 'valid', valid: true, schema: 'IFC2X3', schemaIdentifiers: ['IFC2X3'] },
    });
    expect(json2x3.express?.schemaNote).toBeUndefined();

    // IFC2X3_TC1 preserves its declared identifier while evaluating against the bundled IFC2X3 (TC1) EXPRESS table.
    const ifc2x3Tc1 = writeTempFile('valid-2x3-tc1.ifc', buildStep(VALID_IFC2X3_LINES, { schemaExpr: "('IFC2X3_TC1')" }));
    const resTc1 = await runValidate([ifc2x3Tc1, '--express', '--json']);
    expect(resTc1.exitCode).toBe(0);
    const jsonTc1 = resTc1.json();
    expect(jsonTc1).toMatchObject({
      valid: true,
      schema: 'IFC2X3_TC1',
      express: { status: 'valid', valid: true, schema: 'IFC2X3', schemaIdentifiers: ['IFC2X3_TC1'] },
    });
    expect(jsonTc1.express?.schemaNote).toContain('IFC2X3_TC1');
    expect(jsonTc1.express?.schemaNote).toContain('IFC2X3');

    const ifc2x3Invalid = writeTempFile(
      'invalid-2x3.ifc',
      buildStep(
        VALID_IFC2X3_LINES.map(l => (l.startsWith('#11=') ? l.replace("'Project'", '$') : l)),
        { schemaExpr: "('IFC2X3')" },
      ),
    );
    const bad2x3 = await runValidate([ifc2x3Invalid, '--express', '--json']);
    expect(bad2x3.exitCode).toBe(1);
    expect(bad2x3.json().valid).toBe(false);
    expect(bad2x3.json().express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'entity_rule', schema: 'IFC2X3', rule: 'IfcProject.WR31', instance: 11 }),
      ]),
    );
  });

  it('validates IFC4X3_ADD2 while preserving original FILE_SCHEMA identifier and reporting bundled table note', async () => {
    const ifc4x3Valid = writeTempFile('valid-4x3.ifc', buildStep(VALID_IFC4_LINES, { schemaExpr: "('IFC4X3_ADD2')" }));
    const res4x3 = await runValidate(['--express', ifc4x3Valid, '--json']);
    expect(res4x3.exitCode).toBe(0);
    const json4x3 = res4x3.json();
    expect(json4x3).toMatchObject({
      valid: true,
      schema: 'IFC4X3_ADD2',
      express: { status: 'valid', valid: true, schema: 'IFC4X3_DEV_923b0514', schemaIdentifiers: ['IFC4X3_ADD2'] },
    });
    expect(json4x3.express?.schemaNote).toContain('IFC4X3_ADD2');
    expect(json4x3.express?.schemaNote).toContain('IFC4X3_DEV_923b0514');
  });

  it('preserves original schema on IFC4X4 draft, empty FILE_SCHEMA, and unsupported text output', async () => {
    const draftFile = writeTempFile('draft.ifc', buildStep(VALID_IFC4_LINES, { schemaExpr: "('IFC4X4_DEV_20250101')" }));
    const draft = await runValidate([draftFile, '--express', '--json']);
    expect(draft.exitCode).toBe(2);
    expect(draft.json()).toMatchObject({
      valid: false,
      schema: 'IFC4X4_DEV_20250101',
      express: { status: 'unsupported', valid: false, schema: 'unsupported', schemaIdentifiers: ['IFC4X4_DEV_20250101'] },
    });

    const emptyFile = writeTempFile('empty-schema.ifc', buildStep(VALID_IFC4_LINES, { schemaExpr: '()' }));
    const empty = await runValidate([emptyFile, '--express', '--json']);
    expect(empty.exitCode).toBe(2);
    expect(empty.json()).toMatchObject({
      valid: false,
      schema: null,
      express: { status: 'unsupported', valid: false, schema: 'unsupported', schemaIdentifiers: [] },
    });

    const text = await runValidate([draftFile, '--express']);
    expect(text.exitCode).toBe(2);
    expect(text.stdout).toContain(`UNSUPPORTED: ${draftFile}`);
    expect(text.stdout).toContain('Schema: IFC4X4_DEV_20250101');
    expect(text.stdout).toContain('EXPRESS: unsupported (declared: IFC4X4_DEV_20250101)');
  });

  it('handles mixed outcome (structural error + clean EXPRESS) with INVALID banner and exit 1', async () => {
    const noSiteBuilding = writeTempFile(
      'missing-site.ifc',
      buildStep([
        "#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);",
        '#5=IFCDIRECTION((1.,0.,0.));',
      ]),
    );
    const jsonRes = await runValidate([noSiteBuilding, '--express', '--json']);
    expect(jsonRes.exitCode).toBe(1);
    expect(jsonRes.json()).toMatchObject({
      valid: false,
      express: { status: 'valid', valid: true, findings: [] },
    });
    expect(jsonRes.json().issues.some(i => i.rule === 'required-entity')).toBe(true);

    const textRes = await runValidate([noSiteBuilding, '--express']);
    expect(textRes.exitCode).toBe(1);
    expect(textRes.stdout).toContain(`INVALID: ${noSiteBuilding}`);
    expect(textRes.stdout).toContain('EXPRESS: valid (table: IFC4_ADD2_TC1');
    expect(textRes.stdout).toContain('[ERR] required-entity:');
  });

  it('formats header findings cleanly without duplicating rule/attribute and respects instance word boundaries', async () => {
    const badHeader = writeTempFile(
      'bad-header.ifc',
      buildStep(VALID_IFC4_LINES, {
        fileNameRecord: "FILE_NAME('tiny.ifc','2026-01-01T00:00:00','Author',('Org'),'ifc-lite','ifc-lite','');",
      }),
    );
    const textRes = await runValidate([badHeader, '--express']);
    expect(textRes.exitCode).toBe(1);
    expect(textRes.stdout).toContain('[ERR] FILE_NAME.author: Expected LIST');
    expect(textRes.stdout).not.toContain('FILE_NAME.author: FILE_NAME.author:');

    // Instance #1 must not be suppressed when message text happens to mention #10.
    const validFile = writeTempFile('valid-id-boundary.ifc', buildStep(VALID_IFC4_LINES));
    const boundary = await runValidate([validFile, '--express', '--json'], {
      validateExpress: async () => ({
        schema: 'IFC4_ADD2_TC1',
        schemaIdentifiers: ['IFC4'],
        valid: false,
        findings: [{ category: 'schema', rule: 'custom-ref-check', instance: 1, message: 'Conflicts with #10' }],
        notEvaluated: [],
        stats: { instances: 8, entityRuleEvaluations: 1, typeRuleEvaluations: 0, milliseconds: 0 },
      }),
    });
    expect(boundary.exitCode).toBe(1);
    expect(boundary.json().issues[0]?.message).toBe('#1: Conflicts with #10');
  });

  it('labels evaluation_error in text output and exits 2 on real EXPRESS evaluation_error', async () => {
    const evalErrorFile = writeTempFile(
      'eval-error.ifc',
      buildStep([
        ...VALID_IFC4_LINES,
        '#9=IFCCARTESIANPOINT((0.,0.,0.));',
        '#10=IFCAXIS2PLACEMENT3D(#9,$,$);',
        "#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#10,$);",
        "#12=IFCSHAPEREPRESENTATION(#11,'Body',$,(#9));",
      ]),
    );

    const jsonRes = await runValidate([evalErrorFile, '--express', '--json']);
    expect(jsonRes.exitCode).toBe(2);
    expect(jsonRes.json()).toMatchObject({
      valid: false,
      express: { status: 'not-evaluated', valid: false },
    });
    expect(jsonRes.json().express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'evaluation_error',
          rule: 'IfcShapeRepresentation.CorrectItemsForType',
          instance: 12,
        }),
      ]),
    );

    const textRes = await runValidate([evalErrorFile, '--express']);
    expect(textRes.exitCode).toBe(2);
    expect(textRes.stdout).toContain(`NOT EVALUATED: ${evalErrorFile}`);
    expect(textRes.stdout).toContain('EXPRESS: not-evaluated');
    expect(textRes.stdout).toContain('[ERR] IfcShapeRepresentation.CorrectItemsForType [evaluation_error]:');
  });

  it('caps summary issues at 50 + rollup while keeping express.findings complete in JSON', async () => {
    const manyZeroDirs = [
      ...VALID_IFC4_LINES,
      ...Array.from({ length: 55 }, (_, i) => `#${100 + i}=IFCDIRECTION((0.,0.,0.));`),
    ];
    const file = writeTempFile('many-findings.ifc', buildStep(manyZeroDirs));

    const jsonRes = await runValidate([file, '--express', '--json']);
    expect(jsonRes.exitCode).toBe(1);
    const json = jsonRes.json();
    expect(json.valid).toBe(false);
    expect(json.express?.findings).toHaveLength(55);
    const expressIssues = json.issues.filter(i => i.source === 'express');
    expect(expressIssues).toHaveLength(51);
    expect(expressIssues[50]).toMatchObject({
      severity: 'error',
      rule: 'express-findings-summary',
      source: 'express',
    });
    expect(expressIssues[50]?.message).toContain('5 more EXPRESS finding(s) not listed (55 total');

    const textRes = await runValidate([file, '--express']);
    expect(textRes.exitCode).toBe(1);
    expect(textRes.stdout).toContain('5 more EXPRESS finding(s) not listed (55 total');
  });

  it('rejects truncated, non-STEP, and unparseable-only STEP inputs with exit 2 and empty stdout', async () => {
    const truncated = writeTempFile('truncated.ifc', buildStep(VALID_IFC4_LINES).replace('END-ISO-10303-21;', ''));
    const nonStep = writeTempFile('not-step.json', '{"not":"step"}');
    const garbageOnly = writeTempFile('garbage-only.ifc', buildStep(['#1=garbage;']));

    for (const [file, pattern] of [
      [truncated, /truncated/i],
      [nonStep, /not a valid IFC\/STEP file/i],
      [garbageOnly, /no record the parser can read/i],
    ] as const) {
      const res = await runValidate([file, '--express', '--json']);
      expect(res.exitCode).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toMatch(pattern);
    }
  });

  it('flips valid to false and exits 2 on non-empty notEvaluated or unexpected validator throw', async () => {
    const file = writeTempFile('edge.ifc', buildStep(VALID_IFC4_LINES, { schemaExpr: "('IFC4X3_ADD2')" }));

    const notEval = await runValidate([file, '--express', '--json'], {
      validateExpress: async () => ({
        schema: 'IFC4X3_DEV_923b0514',
        schemaIdentifiers: ['IFC4X3_ADD2'],
        valid: true,
        findings: [],
        notEvaluated: [{ scope: 'entity', owner: 'IfcWall', label: 'WR99', reason: 'untranslatable construct' }],
        stats: { instances: 8, entityRuleEvaluations: 10, typeRuleEvaluations: 2, milliseconds: 1 },
      }),
    });
    expect(notEval.exitCode).toBe(2);
    expect(notEval.json()).toMatchObject({
      valid: false,
      errors: 1,
      schema: 'IFC4X3_ADD2',
      express: {
        status: 'not-evaluated',
        valid: false,
        notEvaluated: [{ scope: 'entity', owner: 'IfcWall', label: 'WR99', reason: 'untranslatable construct' }],
      },
    });

    const thrown = await runValidate([file, '--express', '--json'], {
      validateExpress: async () => {
        throw new Error('corrupt schema table');
      },
    });
    expect(thrown.exitCode).toBe(2);
    expect(thrown.json()).toMatchObject({
      valid: false,
      errors: 1,
      schema: 'IFC4X3_ADD2',
      express: { status: 'error', valid: false, schema: null, schemaIdentifiers: ['IFC4X3_ADD2'], error: 'corrupt schema table' },
    });
  });

  it('handles real oci:// inputs (valid, invalid, and failed pull) under --express', async () => {
    const registry = await startTestRegistry({ username: 'ci-bot', password: 'secret' });
    try {
      registry.push('fixtures/validate', 'valid', [
        { bytes: Buffer.from(buildStep(VALID_IFC4_LINES), 'utf8'), mediaType: 'application/x-step', title: 'valid.ifc' },
      ]);
      registry.push('fixtures/validate', 'zero-dir', [
        {
          bytes: Buffer.from(
            buildStep(VALID_IFC4_LINES.map(l => (l.startsWith('#5=') ? '#5=IFCDIRECTION((0.,0.,0.));' : l))),
            'utf8',
          ),
          mediaType: 'application/x-step',
          title: 'zero-dir.ifc',
        },
      ]);

      process.env.IFC_LITE_OCI_USERNAME = 'ci-bot';
      process.env.IFC_LITE_OCI_PASSWORD = 'secret';

      const validRef = `oci://${registry.host}/fixtures/validate:valid`;
      const validRes = await runValidate([validRef, '--express', '--json']);
      expect(validRes.exitCode).toBe(0);
      expect(validRes.json()).toMatchObject({ file: validRef, valid: true, express: { status: 'valid' } });

      const brokenRef = `oci://${registry.host}/fixtures/validate:zero-dir`;
      const brokenRes = await runValidate([brokenRef, '--express', '--json']);
      expect(brokenRes.exitCode).toBe(1);
      expect(brokenRes.json().express?.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: 'IfcDirection.MagnitudeGreaterZero', instance: 5 }),
        ]),
      );

      const missingRef = `oci://${registry.host}/fixtures/validate:does-not-exist`;
      const missingRes = await runValidate([missingRef, '--express', '--json']);
      expect(missingRes.exitCode).toBe(2);
      expect(missingRes.stdout).toBe('');
      expect(missingRes.stderr).toContain('Error:');
    } finally {
      await registry.close();
    }
  });
});
