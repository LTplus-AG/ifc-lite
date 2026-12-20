/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end CLI and contract tests for `ifc-lite validate <file> --express [--json]`.
 *
 * Exercises the real CLI entry point over tiny STEP files (valid, zero direction,
 * duplicate ID, unsupported schemas, evaluation errors, truncated/non-STEP input),
 * `oci://` references, lazy loading of `@ifc-lite/validate`, and `notEvaluated`
 * / runtime error propagation without false `valid` verdicts.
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

const VALID_BASE_LINES = [
  "#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);",
  "#2=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#3=IFCBUILDING('0Bldg00000000000000001',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#4=IFCBUILDINGSTOREY('0Storey000000000000001',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);",
  '#5=IFCDIRECTION((1.,0.,0.));',
  "#6=IFCRELAGGREGATES('0RelAgg000000000000001',$,$,$,#1,(#2));",
  "#7=IFCRELAGGREGATES('0RelAgg000000000000002',$,$,$,#2,(#3));",
  "#8=IFCRELAGGREGATES('0RelAgg000000000000003',$,$,$,#3,(#4));",
];

function buildStep(
  dataLines: string[],
  schemaExpr = "('IFC4')",
): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    "FILE_NAME('tiny.ifc','2026-01-01T00:00:00',('Author'),('Org'),'ifc-lite','ifc-lite','');",
    `FILE_SCHEMA(${schemaExpr});`,
    'ENDSEC;',
    'DATA;',
    ...dataLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

interface CliRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeTempStep(name: string, content: string): string {
  const dir = makeTempDir('ifc-lite-validate-express-');
  const filePath = join(dir, name);
  writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function runCli(args: string[], extraNodeArgs: string[] = []): CliRunResult {
  const dir = makeTempDir('ifc-lite-validate-cli-');
  const config = join(dir, 'tsconfig.json');
  writeFileSync(
    config,
    JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }),
    'utf8',
  );
  const res = spawnSync(
    process.execPath,
    [...extraNodeArgs, '--import', TSX_PRELOAD, CLI_ENTRY, ...args],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: config },
    },
  );
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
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

describe('ifc-lite validate --express (real CLI)', () => {
  it('passes valid tiny IFC4 STEP and keeps default mode lightweight without express payload', () => {
    const file = writeTempStep('valid.ifc', buildStep(VALID_BASE_LINES));

    const defaultRun = runCli(['validate', file, '--json']);
    expect(defaultRun.status, defaultRun.stderr).toBe(0);
    const defaultJson = JSON.parse(defaultRun.stdout) as ValidateJson;
    expect(defaultJson.valid).toBe(true);
    expect(defaultJson.schema).toBe('IFC4');
    expect(defaultJson.errors).toBe(0);
    expect(defaultJson.express).toBeUndefined();

    const expressRun = runCli(['validate', file, '--express', '--json']);
    expect(expressRun.status, expressRun.stderr).toBe(0);
    const expressJson = JSON.parse(expressRun.stdout) as ValidateJson;
    expect(expressJson.valid).toBe(true);
    expect(expressJson.schema).toBe('IFC4');
    expect(expressJson.errors).toBe(0);
    expect(expressJson.express).toMatchObject({
      status: 'valid',
      valid: true,
      schema: 'IFC4_ADD2_TC1',
      schemaIdentifiers: ['IFC4'],
      findings: [],
      notEvaluated: [],
    });
    expect(expressJson.express?.stats.instances).toBe(8);
    expect(expressJson.express?.stats.entityRuleEvaluations).toBeGreaterThan(0);

    // Flag before file path works identically.
    const flagFirst = runCli(['validate', '--express', file, '--json']);
    expect(flagFirst.status, flagFirst.stderr).toBe(0);
    expect((JSON.parse(flagFirst.stdout) as ValidateJson).express?.status).toBe('valid');

    // Human-readable text output reports EXPRESS status and table.
    const textRun = runCli(['validate', file, '--express']);
    expect(textRun.status, textRun.stderr).toBe(0);
    expect(textRun.stdout).toContain(`VALID: ${file}`);
    expect(textRun.stdout).toContain('Schema: IFC4');
    expect(textRun.stdout).toContain('EXPRESS: valid (table: IFC4_ADD2_TC1');
  }, 120_000);

  it('preserves original IFC4X3_ADD2 schema identifier and reports bundled table note', () => {
    const file = writeTempStep('valid-4x3.ifc', buildStep(VALID_BASE_LINES, "('IFC4X3_ADD2')"));

    const res = runCli(['validate', file, '--express', '--json']);
    expect(res.status, res.stderr).toBe(0);
    const json = JSON.parse(res.stdout) as ValidateJson;
    expect(json.valid).toBe(true);
    expect(json.schema).toBe('IFC4X3_ADD2');
    expect(json.express).toMatchObject({
      status: 'valid',
      valid: true,
      schema: 'IFC4X3_DEV_923b0514',
      schemaIdentifiers: ['IFC4X3_ADD2'],
    });
    expect(json.express?.schemaNote).toContain('IFC4X3_ADD2');
    expect(json.express?.schemaNote).toContain('IFC4X3_DEV_923b0514');
  }, 120_000);

  it('fails zero-direction STEP under --express (exit 1) while default validate stays structural-only', () => {
    const zeroDirLines = VALID_BASE_LINES.map(line =>
      line.startsWith('#5=') ? '#5=IFCDIRECTION((0.,0.,0.));' : line,
    );
    const file = writeTempStep('zero-direction.ifc', buildStep(zeroDirLines));

    // Default structural validation does not evaluate EXPRESS WHERE rules.
    const defaultRun = runCli(['validate', file, '--json']);
    expect(defaultRun.status, defaultRun.stderr).toBe(0);
    expect((JSON.parse(defaultRun.stdout) as ValidateJson).valid).toBe(true);

    // --express runs @ifc-lite/validate and catches IfcDirection.MagnitudeGreaterZero.
    const expressRun = runCli(['validate', file, '--express', '--json']);
    expect(expressRun.status, expressRun.stderr).toBe(1);
    const json = JSON.parse(expressRun.stdout) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.errors).toBeGreaterThanOrEqual(1);
    expect(json.express?.status).toBe('invalid');
    expect(json.express?.valid).toBe(false);
    expect(json.express?.findings).toEqual(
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
    expect(json.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'error',
          source: 'express',
          category: 'entity_rule',
          rule: 'IfcDirection.MagnitudeGreaterZero',
          entityId: 5,
          entity: 'IfcDirection',
        }),
      ]),
    );

    const textRun = runCli(['validate', file, '--express']);
    expect(textRun.status, textRun.stderr).toBe(1);
    expect(textRun.stdout).toContain(`INVALID: ${file}`);
    expect(textRun.stdout).toContain('IfcDirection.MagnitudeGreaterZero');
    expect(textRun.stdout).toContain('#5 IfcDirection');
  }, 120_000);

  it('fails duplicate STEP instance ID under --express (exit 1)', () => {
    const dupLines = [
      ...VALID_BASE_LINES,
      '#5=IFCDIRECTION((0.,1.,0.));',
    ];
    const file = writeTempStep('duplicate-id.ifc', buildStep(dupLines));

    // Default structural validation passes because it indexes by ID without checking STEP ID uniqueness.
    const defaultRun = runCli(['validate', file, '--json']);
    expect(defaultRun.status, defaultRun.stderr).toBe(0);
    expect((JSON.parse(defaultRun.stdout) as ValidateJson).valid).toBe(true);

    const expressRun = runCli(['validate', file, '--express', '--json']);
    expect(expressRun.status, expressRun.stderr).toBe(1);
    const json = JSON.parse(expressRun.stdout) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.express?.status).toBe('invalid');
    expect(json.express?.valid).toBe(false);
    expect(json.express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'schema',
          rule: 'duplicate-id',
          instance: 5,
        }),
      ]),
    );
    expect(json.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'error',
          source: 'express',
          rule: 'duplicate-id',
          entityId: 5,
        }),
      ]),
    );
  }, 120_000);

  it('preserves original schema and exits 2 on unsupported or missing FILE_SCHEMA (never false valid)', () => {
    const unsupportedFile = writeTempStep('unsupported-ifc99.ifc', buildStep(VALID_BASE_LINES, "('IFC99')"));
    const unsupportedRun = runCli(['validate', unsupportedFile, '--express', '--json']);
    expect(unsupportedRun.status, unsupportedRun.stderr).toBe(2);
    const json = JSON.parse(unsupportedRun.stdout) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.schema).toBe('IFC99');
    expect(json.errors).toBeGreaterThanOrEqual(1);
    expect(json.express).toMatchObject({
      status: 'unsupported',
      valid: false,
      schema: 'unsupported',
      schemaIdentifiers: ['IFC99'],
    });
    expect(json.express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'schema',
          rule: 'schema-not-supported',
        }),
      ]),
    );

    const textRun = runCli(['validate', unsupportedFile, '--express']);
    expect(textRun.status, textRun.stderr).toBe(2);
    expect(textRun.stdout).toContain(`UNSUPPORTED: ${unsupportedFile}`);
    expect(textRun.stdout).toContain('Schema: IFC99');
    expect(textRun.stdout).toContain('EXPRESS: unsupported (declared: IFC99)');

    // An IFC4X4 draft that the parser reads with IFC4X3 fallback must still report unsupported under --express.
    const draftFile = writeTempStep('unsupported-ifc4x4.ifc', buildStep(VALID_BASE_LINES, "('IFC4X4_DEV_20250101')"));
    const draftRun = runCli(['validate', draftFile, '--express', '--json']);
    expect(draftRun.status, draftRun.stderr).toBe(2);
    const draftJson = JSON.parse(draftRun.stdout) as ValidateJson;
    expect(draftJson.valid).toBe(false);
    expect(draftJson.schema).toBe('IFC4X4_DEV_20250101');
    expect(draftJson.express?.status).toBe('unsupported');
    expect(draftJson.express?.schema).toBe('unsupported');
    expect(draftJson.express?.schemaIdentifiers).toEqual(['IFC4X4_DEV_20250101']);

    // An empty FILE_SCHEMA(()) must report null schema (never parser fallback 'IFC4') and exit 2.
    const emptySchemaFile = writeTempStep('empty-schema.ifc', buildStep(VALID_BASE_LINES, '()'));
    const emptySchemaRun = runCli(['validate', emptySchemaFile, '--express', '--json']);
    expect(emptySchemaRun.status, emptySchemaRun.stderr).toBe(2);
    const emptyJson = JSON.parse(emptySchemaRun.stdout) as ValidateJson;
    expect(emptyJson.valid).toBe(false);
    expect(emptyJson.schema).toBeNull();
    expect(emptyJson.express?.status).toBe('unsupported');
    expect(emptyJson.express?.schemaIdentifiers).toEqual([]);
  }, 120_000);

  it('reports not-evaluated status and exits 2 on real EXPRESS evaluation_error', () => {
    const evalErrorLines = [
      ...VALID_BASE_LINES,
      '#9=IFCCARTESIANPOINT((0.,0.,0.));',
      '#10=IFCAXIS2PLACEMENT3D(#9,$,$);',
      "#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#10,$);",
      "#12=IFCSHAPEREPRESENTATION(#11,'Body',$,(#9));",
    ];
    const file = writeTempStep('eval-error.ifc', buildStep(evalErrorLines));

    const res = runCli(['validate', file, '--express', '--json']);
    expect(res.status, res.stderr).toBe(2);
    const json = JSON.parse(res.stdout) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.express?.status).toBe('not-evaluated');
    expect(json.express?.valid).toBe(false);
    expect(json.express?.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'evaluation_error',
          rule: 'IfcShapeRepresentation.CorrectItemsForType',
          instance: 12,
        }),
      ]),
    );

    const textRun = runCli(['validate', file, '--express']);
    expect(textRun.status, textRun.stderr).toBe(2);
    expect(textRun.stdout).toContain(`NOT EVALUATED: ${file}`);
    expect(textRun.stdout).toContain('EXPRESS: not-evaluated');
  }, 120_000);

  it('rejects missing, truncated, and non-STEP inputs with exit 2 and empty stdout under --express', () => {
    const missing = runCli(['validate', '/does-not-exist/tiny.ifc', '--express', '--json']);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('Error:');

    const truncatedFile = writeTempStep('truncated.ifc', buildStep(VALID_BASE_LINES).replace('END-ISO-10303-21;', ''));
    const truncated = runCli(['validate', truncatedFile, '--express', '--json']);
    expect(truncated.status).toBe(2);
    expect(truncated.stdout).toBe('');
    expect(truncated.stderr).toMatch(/truncated/i);

    const nonStepFile = writeTempStep('not-step.json', '{"not":"step"}');
    const nonStep = runCli(['validate', nonStepFile, '--express', '--json']);
    expect(nonStep.status).toBe(2);
    expect(nonStep.stdout).toBe('');
    expect(nonStep.stderr).toMatch(/not a valid IFC\/STEP file/i);
  }, 120_000);

  it('rejects unknown flags instead of silently ignoring them and documents --express in help', () => {
    const file = writeTempStep('valid.ifc', buildStep(VALID_BASE_LINES));
    const unknown = runCli(['validate', file, '--bogus-flag']);
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toBe('');
    expect(unknown.stderr).toContain('--bogus-flag');

    const helpRun = runCli(['validate', '--help']);
    expect(helpRun.status, helpRun.stderr).toBe(0);
    expect(helpRun.stdout).toContain('--express');
    expect(buildHelp('test')).toContain('validate  <file.ifc> [--express] [--json]');
    expect(buildCommandHelp('test', 'validate')).toContain('--express');
  }, 120_000);

  it('does not eagerly load @ifc-lite/validate in default mode and propagates load failure under --express', () => {
    const file = writeTempStep('lazy.ifc', buildStep(VALID_BASE_LINES));
    const hookDir = makeTempDir('ifc-lite-validate-hook-');
    const hookPath = join(hookDir, 'block-validate.mjs');
    writeFileSync(
      hookPath,
      [
        "import { registerHooks } from 'node:module';",
        'registerHooks({',
        '  resolve(specifier, context, next) {',
        "    if (specifier === '@ifc-lite/validate' || specifier.includes('/packages/validate/')) {",
        "      throw new Error('blocked @ifc-lite/validate import');",
        '    }',
        '    return next(specifier, context);',
        '  },',
        '});',
      ].join('\n'),
      'utf8',
    );

    // Lightweight default succeeds without loading @ifc-lite/validate.
    const defaultRun = runCli(['validate', file, '--json'], ['--import', hookPath]);
    expect(defaultRun.status, defaultRun.stderr).toBe(0);
    expect((JSON.parse(defaultRun.stdout) as ValidateJson).valid).toBe(true);

    // Requesting --express attempts the lazy import and reports structured error + exit 2.
    const expressRun = runCli(['validate', file, '--express', '--json'], ['--import', hookPath]);
    expect(expressRun.status, expressRun.stderr).toBe(2);
    const json = JSON.parse(expressRun.stdout) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.schema).toBe('IFC4');
    expect(json.errors).toBeGreaterThanOrEqual(1);
    expect(json.express?.status).toBe('error');
    expect(json.express?.valid).toBe(false);
    expect(json.express?.error).toContain('blocked @ifc-lite/validate import');
    expect(json.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'error',
          source: 'express',
          rule: 'express-validation-error',
        }),
      ]),
    );
  }, 120_000);
});

describe('validateCommand --express edge contracts', () => {
  it('flips valid to false and exits 2 when report.notEvaluated is non-empty even if report.valid is true', async () => {
    const file = writeTempStep('not-evaluated.ifc', buildStep(VALID_BASE_LINES));
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    });

    await validateCommand([file, '--express', '--json'], {
      validateExpress: async () => ({
        schema: 'IFC4_ADD2_TC1',
        schemaIdentifiers: ['IFC4'],
        valid: true,
        findings: [],
        notEvaluated: [
          { scope: 'entity', owner: 'IfcWall', label: 'WR99', reason: 'untranslatable construct' },
        ],
        stats: { instances: 8, entityRuleEvaluations: 10, typeRuleEvaluations: 2, milliseconds: 1 },
      }),
    });

    expect(process.exitCode).toBe(2);
    const json = JSON.parse(chunks.join('')) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.errors).toBe(1);
    expect(json.express).toMatchObject({
      status: 'not-evaluated',
      valid: false,
      schema: 'IFC4_ADD2_TC1',
      schemaIdentifiers: ['IFC4'],
      notEvaluated: [
        { scope: 'entity', owner: 'IfcWall', label: 'WR99', reason: 'untranslatable construct' },
      ],
    });
    expect(json.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'error',
          source: 'express',
          rule: 'express-not-evaluated',
        }),
      ]),
    );
  });

  it('propagates unexpected validator errors as status error with exit 2 and original schema', async () => {
    const file = writeTempStep('runtime-error.ifc', buildStep(VALID_BASE_LINES, "('IFC4X3_ADD2')"));
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    });

    await validateCommand([file, '--express', '--json'], {
      validateExpress: async () => {
        throw new Error('corrupt schema table');
      },
    });

    expect(process.exitCode).toBe(2);
    const json = JSON.parse(chunks.join('')) as ValidateJson;
    expect(json.valid).toBe(false);
    expect(json.schema).toBe('IFC4X3_ADD2');
    expect(json.errors).toBe(1);
    expect(json.express).toMatchObject({
      status: 'error',
      valid: false,
      schema: null,
      schemaIdentifiers: ['IFC4X3_ADD2'],
      error: 'corrupt schema table',
    });
  });

  it('handles real oci:// model inputs under --express', async () => {
    const registry = await startTestRegistry({ username: 'ci-bot', password: 'secret' });
    try {
      const validBytes = Buffer.from(buildStep(VALID_BASE_LINES), 'utf8');
      const zeroDirBytes = Buffer.from(
        buildStep(VALID_BASE_LINES.map(line => (line.startsWith('#5=') ? '#5=IFCDIRECTION((0.,0.,0.));' : line))),
        'utf8',
      );
      registry.push('fixtures/validate', 'valid', [
        { bytes: validBytes, mediaType: 'application/x-step', title: 'valid.ifc' },
      ]);
      registry.push('fixtures/validate', 'zero-dir', [
        { bytes: zeroDirBytes, mediaType: 'application/x-step', title: 'zero-dir.ifc' },
      ]);

      process.env.IFC_LITE_OCI_USERNAME = 'ci-bot';
      process.env.IFC_LITE_OCI_PASSWORD = 'secret';

      const chunks: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      });

      const validRef = `oci://${registry.host}/fixtures/validate:valid`;
      await validateCommand([validRef, '--express', '--json']);
      expect(process.exitCode).toBe(0);
      const validJson = JSON.parse(chunks.join('')) as ValidateJson;
      expect(validJson.file).toBe(validRef);
      expect(validJson.valid).toBe(true);
      expect(validJson.express?.status).toBe('valid');

      chunks.length = 0;
      const brokenRef = `oci://${registry.host}/fixtures/validate:zero-dir`;
      await validateCommand([brokenRef, '--express', '--json']);
      expect(process.exitCode).toBe(1);
      const brokenJson = JSON.parse(chunks.join('')) as ValidateJson;
      expect(brokenJson.file).toBe(brokenRef);
      expect(brokenJson.valid).toBe(false);
      expect(brokenJson.express?.status).toBe('invalid');
      expect(brokenJson.express?.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: 'IfcDirection.MagnitudeGreaterZero', instance: 5 }),
        ]),
      );
    } finally {
      await registry.close();
    }
  });
});
