/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for the top-level generator orchestration (generateFromSchema).
 */

import { describe, it, expect, afterEach } from 'vitest';
import ts from 'typescript';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateFromSchema } from '../src/generator.js';

describe('generateFromSchema — CRLF line endings (#4220)', () => {
  let outputDir: string;

  afterEach(() => {
    if (outputDir) rmSync(outputDir, { recursive: true, force: true });
  });

  it('should not leak a stray \\r into generated code for a CRLF-sourced schema', () => {
    // Built programmatically (not committed as a file) so no editor or git
    // normalization can strip the \r before it reaches the generator under
    // test — a CRLF .exp file read straight off disk, before it is ever
    // `git add`-ed, is exactly the case this reproduces.
    const crlfSchema = [
      'SCHEMA TEST;',
      '',
      'TYPE IfcActionRequestTypeEnum = ENUMERATION OF',
      '  (EMAIL',
      '  ,FAX',
      '  ,USERDEFINED',
      '  ,NOTDEFINED);',
      'END_TYPE;',
      '',
      'ENTITY IfcWall',
      '  SUBTYPE OF (IfcElement);',
      'END_ENTITY;',
      '',
      'END_SCHEMA;',
    ].join('\r\n');
    expect(crlfSchema).toContain('\r\n');

    outputDir = mkdtempSync(join(tmpdir(), 'ifc-codegen-4220-'));
    const code = generateFromSchema(crlfSchema, outputDir, { skipCollisionCheck: true });

    expect(code.schemaRegistry).toContain('IfcActionRequestTypeEnum');
    expect(code.schemaRegistry).not.toContain('\r');
    expect(code.entities).not.toContain('\r');
    expect(code.types).not.toContain('\r');
  });

  it('should produce identical output for LF and CRLF versions of the same schema', () => {
    const lfSchema = [
      'SCHEMA TEST;',
      '',
      'TYPE IfcActionRequestTypeEnum = ENUMERATION OF',
      '  (EMAIL',
      '  ,FAX',
      '  ,USERDEFINED',
      '  ,NOTDEFINED);',
      'END_TYPE;',
      '',
      'ENTITY IfcWall',
      '  SUBTYPE OF (IfcElement);',
      'END_ENTITY;',
      '',
      'END_SCHEMA;',
    ].join('\n');
    const crlfSchema = lfSchema.replace(/\n/g, '\r\n');

    const lfOut = mkdtempSync(join(tmpdir(), 'ifc-codegen-4220-lf-'));
    const crlfOut = mkdtempSync(join(tmpdir(), 'ifc-codegen-4220-crlf-'));
    try {
      const lfCode = generateFromSchema(lfSchema, lfOut, { skipCollisionCheck: true });
      const crlfCode = generateFromSchema(crlfSchema, crlfOut, { skipCollisionCheck: true });

      expect(crlfCode.schemaRegistry).toBe(lfCode.schemaRegistry);
      expect(crlfCode.entities).toBe(lfCode.entities);
      expect(crlfCode.types).toBe(lfCode.types);
      expect(crlfCode.enums).toBe(lfCode.enums);
      expect(crlfCode.selects).toBe(lfCode.selects);
    } finally {
      rmSync(lfOut, { recursive: true, force: true });
      rmSync(crlfOut, { recursive: true, force: true });
    }
  });
});

describe('generateFromSchema — crate-private Rust output (#4203)', () => {
  let outputDir: string;
  const hasRustc = spawnSync('rustc', ['--version'], { stdio: 'ignore' }).status === 0;

  afterEach(() => {
    if (outputDir) rmSync(outputDir, { recursive: true, force: true });
  });

  it.skipIf(!hasRustc)('exports generated type IDs to sibling Rust modules', () => {
    outputDir = mkdtempSync(join(tmpdir(), 'ifc-codegen-private-rust-'));
    generateFromSchema('SCHEMA TEST; ENTITY IfcWall; END_ENTITY; END_SCHEMA;', outputDir, {
      rust: true,
      rustDir: 'generated',
      rustCratePrivate: true,
      skipCollisionCheck: true,
    });

    const probe = join(outputDir, 'probe.rs');
    const executable = join(outputDir, process.platform === 'win32' ? 'probe.exe' : 'probe');
    writeFileSync(probe, [
      'mod generated;',
      'mod sibling {',
      '    pub fn wall_type_id() -> u32 { crate::generated::IFCWALL }',
      '}',
      'fn main() { assert_ne!(sibling::wall_type_id(), 0); }',
    ].join('\n'));

    execFileSync('rustc', [probe, '--edition=2021', '-o', executable]);
    execFileSync(executable);
  });
});

describe('generateFromSchema — supplemental Rust schemas (#4203)', () => {
  it('does not read Rust-only supplemental paths for a TypeScript-only generation', () => {
    const outputDir = mkdtempSync(join(tmpdir(), 'ifc-codegen-4203-ts-only-'));
    try {
      expect(() =>
        generateFromSchema('SCHEMA TEST; END_SCHEMA;', outputDir, {
          rust: false,
          rustSupplementalSchemaPaths: [join(outputDir, 'does-not-exist.exp')],
          skipCollisionCheck: true,
        }),
      ).not.toThrow();
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });

  it('emits IFC4X1 entities without promoting non-entities', () => {
    const outputDir = mkdtempSync(join(tmpdir(), 'ifc-codegen-4203-ifc4x1-'));
    try {
      generateFromSchema(
        'SCHEMA TEST; ENTITY IfcRoot; END_ENTITY; END_SCHEMA;',
        outputDir,
        { rust: true, skipCollisionCheck: true },
      );
      const generatedSchema = readFileSync(join(outputDir, 'rust', 'schema.rs'), 'utf8');
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      expect(generatedSchema).toContain('    IfcAlignmentCurve,');
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      const enumBody = generatedSchema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1] ?? '';
      const variants = [...enumBody.matchAll(/^    (Ifc[A-Za-z0-9_]+),$/gm)].map((m) => m[1]);
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      const curveTag = variants.indexOf('IfcAlignmentCurve');
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      const boundedTag = variants.indexOf('IfcBoundedCurve');
      expect(curveTag).toBeGreaterThanOrEqual(0);
      expect(boundedTag).toBeGreaterThanOrEqual(0);
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      const parents = generatedSchema.match(/const KNOWN_PARENTS: \[u16; \d+\] = \[([^\]]+)\];/)?.[1].split(',').map((s) => Number(s.trim()));
      expect(parents?.[curveTag]).toBe(boundedTag);
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      expect(generatedSchema).toContain('Self::IfcAlignmentCurve => &[],');
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      expect(generatedSchema).not.toContain('    IfcLengthMeasure,');
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      expect(generatedSchema).not.toContain('    IfcBinary,');
      // @source-text-assertion-ok asserts on the real generator's emitted artifact, not unexecuted production source
      expect(generatedSchema).not.toContain('    IfcPropertySetDefinitionSet,');
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
});

describe('generateFromSchema — test-compile.ts unused-locals cleanliness', () => {
  let outputDir: string;

  afterEach(() => {
    if (outputDir) rmSync(outputDir, { recursive: true, force: true });
  });

  it('emits test-compile.ts with zero --noUnusedLocals diagnostics', () => {
    outputDir = mkdtempSync(join(tmpdir(), 'ifc-codegen-test-compile-'));
    const schema = [
      'SCHEMA TEST;',
      'TYPE IfcLabel = STRING;',
      'END_TYPE;',
      'TYPE IfcUnusedMeasure = REAL;',
      'END_TYPE;',
      'ENTITY IfcProject;',
      '  Name : OPTIONAL IfcLabel;',
      'END_ENTITY;',
      'ENTITY IfcWall;',
      '  Name : OPTIONAL IfcLabel;',
      'END_ENTITY;',
      'ENTITY IfcExtrudedAreaSolid;',
      '  Depth : REAL;',
      'END_ENTITY;',
      'END_SCHEMA;',
    ].join('\n');

    generateFromSchema(schema, outputDir, { skipCollisionCheck: true });

    const testCompilePath = join(outputDir, 'test-compile.ts');
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      noUnusedLocals: true,
      noEmit: true,
      skipLibCheck: true,
    };
    const program = ts.createProgram([testCompilePath], options);
    const sourceFile = program.getSourceFile(testCompilePath);
    expect(sourceFile).toBeDefined();

    const unusedCodes = new Set([6133, 6192, 6196, 6198]);
    const unusedDiagnostics = ts
      .getPreEmitDiagnostics(program, sourceFile)
      .filter((d) => unusedCodes.has(d.code))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(unusedDiagnostics).toEqual([]);
  });
});
