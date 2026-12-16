/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SkillUnit proof tests for `.claude/skills/use-ifclite/`.
 *
 * Each unit proves a real CLI or MCP behaviour fixed in #13204 and binds its
 * target block in the skill Markdown to the tested runtime contract.
 */

import { describe, expect } from 'vitest';
import { code, key, unit } from 'skillunit/vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IfcCreator, type WallParams } from '@ifc-lite/create';
import { buildDefaultToolRegistry } from '@ifc-lite/mcp';
import { addElement } from './commands/create-element-dispatch.js';
import { takesOut } from './out-flag-commands.js';

const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
const preload = createRequire(import.meta.url).resolve('tsx');
const SAMPLE = fileURLToPath(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));

const TIP_NUMBER = 1;
const OUT_REFUSAL_EXIT_CODE = 1;
const RHINO_FORMAT_DIGIT = 3;

const READ_ONLY_COMMANDS = ['query', 'info', 'props', 'schedule', 'validate', 'eval'] as const;

const EXPECTED_EXPORT_FORMATS = [
  'csv', 'json', 'ifc', 'obj', 'gltf', 'glb', 'jsonld', 'step',
  'ifcx', 'usd', '3dm', 'hbjson', 'dfjson', 'cityjson', 'cityjsonseq', 'geoparquet',
] as const;

const EXPECTED_MODEL_TOOLS = [
  'model_info', 'model_list', 'model_load', 'model_unload',
  'model_save', 'model_audit', 'model_diff', 'model_stats',
  'model_diagnose_geometry', 'model_delivery', 'model_door_topology',
] as const;

const MODEL_TRANSFORM_TOOLS = [
  'model_merge', 'model_convert', 'model_extract',
  'model_anonymize', 'model_simplify', 'model_lod',
] as const;

function runCli(args: readonly string[], options?: { input?: string; cwd?: string }) {
  const ownsDir = !options?.cwd;
  const dir = options?.cwd ?? mkdtempSync(join(tmpdir(), 'ifc-lite-skill-proof-'));
  try {
    const config = join(dir, 'tsconfig.json');
    if (ownsDir) {
      writeFileSync(
        config,
        JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }),
      );
    }
    const result = spawnSync(process.execPath, ['--import', preload, entry, ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      input: options?.input,
      env: { ...process.env, TSX_TSCONFIG_PATH: config },
    });
    const written = readdirSync(dir).filter((name) => name !== 'tsconfig.json');
    return { ...result, written };
  } finally {
    if (ownsDir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

describe('use-ifclite skill proof', { timeout: 60_000 }, () => {
  unit(
    'skill-json-tip',
    { target: './SKILL.md', values: { tipNumber: TIP_NUMBER } },
    (u) => {
      for (const cmd of ['query', 'info', 'validate'] as const) {
        const res = runCli([cmd, SAMPLE, '--json']);
        expect(res.status, res.stderr).toBe(0);
        expect(() => JSON.parse(res.stdout)).not.toThrow();
      }

      const wallEval = runCli(['eval', SAMPLE, 'ref.expressId', '--type', 'IfcWall', '--json']);
      expect(wallEval.status, wallEval.stderr).toBe(0);
      const wallId = (JSON.parse(wallEval.stdout) as { results: Array<{ result: number }> }).results[0]?.result;
      expect(typeof wallId).toBe('number');

      const propsWithJson = runCli(['props', SAMPLE, '--id', String(wallId), '--json']);
      expect(propsWithJson.status, propsWithJson.stderr).toBe(0);
      expect(() => JSON.parse(propsWithJson.stdout)).not.toThrow();

      const diffWithJson = runCli(['diff', SAMPLE, SAMPLE, '--json']);
      expect(diffWithJson.status, diffWithJson.stderr).toBe(0);
      expect(() => JSON.parse(diffWithJson.stdout)).not.toThrow();

      const exportWithJsonFlag = runCli(['export', SAMPLE, '--json']);
      expect(exportWithJsonFlag.status, exportWithJsonFlag.stderr).toBe(0);
      expect(exportWithJsonFlag.stdout.trimStart().startsWith('Type,Name,GlobalId')).toBe(true);

      const exportWithFormatJson = runCli(['export', SAMPLE, '--format', 'json']);
      expect(exportWithFormatJson.status, exportWithFormatJson.stderr).toBe(0);
      expect(Array.isArray(JSON.parse(exportWithFormatJson.stdout))).toBe(true);

      const scheduleWithJsonFlag = runCli(['schedule', SAMPLE, '--preset', 'wall', '--json']);
      expect(scheduleWithJsonFlag.status, scheduleWithJsonFlag.stderr).toBe(0);
      expect(() => JSON.parse(scheduleWithJsonFlag.stdout)).toThrow();

      const scheduleWithFormatJson = runCli(['schedule', SAMPLE, '--preset', 'wall', '--format', 'json']);
      expect(scheduleWithFormatJson.status, scheduleWithFormatJson.stderr).toBe(0);
      expect(() => JSON.parse(scheduleWithFormatJson.stdout)).not.toThrow();

      u.value(
        `${TIP_NUMBER}. Pass \`--json\` on query/info/props/validate/diff (or \`--format json\` on \`export\`/\`schedule\`); pipe to \`jq\` for filtering.`,
      );
    },
  );

  unit(
    'cli-out-flag-guard',
    { target: './cli-reference.md', values: { exitCode: OUT_REFUSAL_EXIT_CODE } },
    (u) => {
      for (const cmd of READ_ONLY_COMMANDS) {
        expect(takesOut(cmd, []), `${cmd} must not accept --out`).toBe(false);
      }

      const rejected = runCli(['query', SAMPLE, '--out', 'walls.json']);
      expect(rejected.status).toBe(OUT_REFUSAL_EXIT_CODE);
      expect(rejected.stderr).toMatch(/has no --out/);
      expect(rejected.written).toEqual([]);

      u.value(
        `Read/report commands (${code([...READ_ONLY_COMMANDS]).join(', ')}) write to stdout only and exit ${OUT_REFUSAL_EXIT_CODE} if \`--out\` is passed.`,
      );
    },
  );

  unit(
    'cli-props-id-rule',
    { target: './cli-reference.md' },
    (u) => {
      const evaluated = runCli(['eval', SAMPLE, 'ref.expressId', '--type', 'IfcWall', '--json']);
      expect(evaluated.status, evaluated.stderr).toBe(0);
      const parsed = JSON.parse(evaluated.stdout) as {
        results: Array<{ GlobalId: string; result: number }>;
      };
      expect(parsed.results.length).toBeGreaterThan(0);
      const { GlobalId, result: expressId } = parsed.results[0];
      expect(typeof GlobalId).toBe('string');
      expect(typeof expressId).toBe('number');

      const propsGlobalId = runCli(['props', SAMPLE, '--id', GlobalId]);
      expect(propsGlobalId.status).toBe(1);
      expect(propsGlobalId.stderr).toMatch(/GlobalId is not accepted/i);

      const mutateGlobalId = runCli([
        'mutate', SAMPLE, '--id', GlobalId,
        '--set', 'Pset_WallCommon.FireRating=60', '--out', 'mutated.ifc',
      ]);
      expect(mutateGlobalId.status).toBe(1);
      expect(mutateGlobalId.stderr).toMatch(/express ID|GlobalId/i);
      expect(mutateGlobalId.written).toEqual([]);

      const propsNumeric = runCli(['props', SAMPLE, '--id', String(expressId), '--json']);
      expect(propsNumeric.status, propsNumeric.stderr).toBe(0);
      const propsData = JSON.parse(propsNumeric.stdout) as { globalId: string };
      expect(propsData.globalId).toBe(GlobalId);

      u.value(
        '`--id` (and `mutate --id`) requires a numeric Express ID, not a GlobalId (resolve via `ifc-lite eval model.ifc "ref.expressId" --type IfcWall --json`, matching the row by `GlobalId` and using its `result`).',
      );
    },
  );

  unit(
    'cli-export-formats',
    { target: './cli-reference.md', values: { rhinoVersion: RHINO_FORMAT_DIGIT } },
    (u) => {
      const invalid = runCli(['export', SAMPLE, '--format', '__invalid__']);
      expect(invalid.status).toBe(1);
      const match = /Supported:\s*([^\n]+)/.exec(invalid.stderr);
      expect(match, invalid.stderr).not.toBeNull();
      const liveFormats = match![1].split(',').map((item) => item.trim());
      expect(liveFormats).toEqual([...EXPECTED_EXPORT_FORMATS]);

      const usage = runCli(['export']);
      expect(usage.status).toBe(1);
      expect(usage.stderr).toContain(`--format ${liveFormats.join('|')}`);

      u.value(`Flags: \`--format ${liveFormats.join('|')}\` ·`);
    },
  );

  unit(
    'cli-create-from-json',
    { target: './cli-reference.md' },
    (u) => {
      const kStart = key<WallParams>('Start');
      const kEnd = key<WallParams>('End');
      const kHeight = key<WallParams>('Height');
      const kThickness = key<WallParams>('Thickness');

      const pascalInput = {
        Name: 'PascalWall',
        [kStart]: [1, 2, 0],
        [kEnd]: [11, 2, 0],
        [kHeight]: 4.5,
        [kThickness]: 0.35,
      };
      const camelInput = {
        name: 'CamelWall',
        start: [1, 2, 0],
        end: [11, 2, 0],
        height: 4.5,
        thickness: 0.35,
      };

      const pascalCreator = new IfcCreator({ Name: 'SkillProof' });
      const pascalStorey = pascalCreator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
      addElement(pascalCreator, pascalStorey, 'wall', pascalInput);
      const pascalIfc = pascalCreator.toIfc().content;
      expect(pascalIfc).toContain("'PascalWall'");
      expect(pascalIfc).toContain('IFCCARTESIANPOINT((1.,2.,0.))');
      expect(pascalIfc).toContain('10.,0.35');
      expect(pascalIfc).toContain('4.5');

      const camelCreator = new IfcCreator({ Name: 'SkillProof' });
      const camelStorey = camelCreator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
      addElement(camelCreator, camelStorey, 'wall', camelInput);
      const camelIfc = camelCreator.toIfc().content;
      expect(camelIfc).not.toContain("'CamelWall'");
      expect(camelIfc).not.toContain('IFCCARTESIANPOINT((1.,2.,0.))');
      expect(camelIfc).not.toContain('10.,0.35');
      expect(camelIfc).toContain('5.,0.2');

      const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-skill-create-'));
      try {
        writeFileSync(
          join(dir, 'tsconfig.json'),
          JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }),
        );
        const pascalCli = runCli(['create', 'wall', '--from-json', '--out', 'pascal.ifc'], {
          cwd: dir,
          input: JSON.stringify(pascalInput),
        });
        expect(pascalCli.status, pascalCli.stderr).toBe(0);
        const pascalLod = runCli(['lod', 'pascal.ifc', '--level', '0', '--json'], { cwd: dir });
        expect(pascalLod.status, pascalLod.stderr).toBe(0);
        const pascalWall = (
          JSON.parse(pascalLod.stdout) as { elements: Array<{ ifcClass: string; name: string; centroid: number[] }> }
        ).elements.find((el) => el.ifcClass === 'IFCWALL');
        expect(pascalWall?.name).toBe('PascalWall');
        expect(pascalWall?.centroid).toEqual([1, 2, 0]);

        const camelCli = runCli(['create', 'wall', '--from-json', '--out', 'camel.ifc'], {
          cwd: dir,
          input: JSON.stringify(camelInput),
        });
        expect(camelCli.status, camelCli.stderr).toBe(0);
        const camelLod = runCli(['lod', 'camel.ifc', '--level', '0', '--json'], { cwd: dir });
        expect(camelLod.status, camelLod.stderr).toBe(0);
        const camelWall = (
          JSON.parse(camelLod.stdout) as { elements: Array<{ ifcClass: string; name: string; centroid: number[] }> }
        ).elements.find((el) => el.ifcClass === 'IFCWALL');
        expect(camelWall?.name).toBe('Wall');
        expect(camelWall?.centroid).toEqual([0, 0, 0]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }

      u.value(
        `\`--from-json\` expects PascalCase keys (${code([kStart, kEnd, kHeight, kThickness]).join(', ')}, etc.); camelCase keys fall back to defaults.`,
      );
    },
  );

  unit(
    'mcp-models-family',
    { target: './mcp-tools.md' },
    (u) => {
      const registry = buildDefaultToolRegistry();
      const liveModelTools = registry
        .list()
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('model_'));

      const transformSet = new Set<string>(MODEL_TRANSFORM_TOOLS);
      const liveModelsFamily = liveModelTools.filter((name) => !transformSet.has(name));

      expect(new Set(liveModelsFamily)).toEqual(new Set(EXPECTED_MODEL_TOOLS));
      expect(liveModelsFamily).toHaveLength(EXPECTED_MODEL_TOOLS.length);
      for (const transformTool of MODEL_TRANSFORM_TOOLS) {
        expect(registry.has(transformTool), `${transformTool} should be registered`).toBe(true);
      }

      u.value(`**Models** — ${code([...EXPECTED_MODEL_TOOLS]).join(', ')}.`);
    },
  );
});
