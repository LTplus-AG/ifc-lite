/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SkillUnit proof tests for `.claude/skills/use-ifclite/SKILL.md` and
 * `.claude/skills/use-ifclite/cli-reference.md`.
 *
 * Each unit proves real CLI runtime behaviour (no source-text assertions) and
 * binds its target block in the skill Markdown to the tested contract.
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
import { ELEMENT_TYPES, addElement } from './commands/create-element-dispatch.js';
import { CREATE_VALUE_FLAGS } from './commands/create-flags.js';
import { takesOut } from './out-flag-commands.js';

const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
const preload = createRequire(import.meta.url).resolve('tsx');
const SAMPLE = fileURLToPath(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));

const TIP_ONE = 1;
const TIP_THREE = 3;
const OUT_REFUSAL_EXIT_CODE = 1;
const RHINO_FORMAT_DIGIT = 3;
const ELEMENT_TYPE_COUNT = ELEMENT_TYPES.length;
const LOD_ZERO = 0;
const LOD_ONE = 1;

const READ_ONLY_COMMANDS = ['query', 'info', 'props', 'schedule', 'validate', 'eval'] as const;

const EXPECTED_EXPORT_FORMATS = [
  'csv', 'json', 'ifc', 'obj', 'gltf', 'glb', 'jsonld', 'step',
  'ifcx', 'usd', '3dm', 'hbjson', 'dfjson', 'cityjson', 'cityjsonseq', 'geoparquet',
] as const;

const WHOLE_MODEL_FORMATS = [
  'ifcx', 'usd', 'hbjson', 'dfjson', 'cityjson', 'cityjsonseq', 'geoparquet',
] as const;

const COMMAND_TABLE_ROWS: ReadonlyArray<readonly [string, string, string[]]> = [
  ['doctor', 'Check CLI runtime, package versions and WASM binary', ['doctor']],
  ['info', 'Model summary: schema, entity counts, storeys, top types', ['info']],
  ['query', 'Query entities by type/property with optional full data', ['query']],
  ['structural', 'Read analysis models, members, connections, loads, reactions and physical links', ['structural']],
  ['props', 'All data for a single entity by id', ['props']],
  ['export', 'Export data / geometry / energy / city model (CSV, JSON, IFC, OBJ, glTF/GLB, JSON-LD, STEP, IFCX, USD, 3DM, HBJSON, DFJSON, CityJSON, CityJSONSeq, GeoParquet)', ['export']],
  ['schedule', 'Tabular schedule of one class (csv/json/md/html), with presets, sorting, grouping and subtotals', ['schedule']],
  ['diagnose-geometry', 'CSG / opening diagnostics', ['diagnose-geometry']],
  ['extract-entities', 'Isolate entities into a small, viewable standalone IFC', ['extract-entities']],
  ['anonymize', 'Export selected objects + context as an anonymized IFC', ['anonymize']],
  ['ids', 'Validate against IDS rules; `audit`, `lint`, `fmt`, `diff`, `explain` IDS files', ['ids']],
  ['bcf', 'BCF collaboration (create / list / add-comment)', ['bcf']],
  ['clash', 'Clash detection between element sets', ['clash']],
  ['create', `Create IFC elements (${ELEMENT_TYPE_COUNT} types)`, ['create']],
  ['eval', 'Evaluate a JS SDK expression', ['eval']],
  ['run', 'Run a JS script with `bim` in scope', ['run']],
  ['schema', 'Dump the SDK API schema as JSON', ['schema']],
  ['merge', 'Merge multiple IFC files into one federated model', ['merge']],
  ['convert', 'Convert between IFC schema versions', ['convert']],
  ['diff', 'Compare two IFC files (by GlobalId, by content, with geometry)', ['diff']],
  ['rekey', 'Carry a table keyed on old element keys across a revision', ['rekey']],
  ['validate', 'Structural validation', ['validate']],
  ['bsdd', 'buildingSMART Data Dictionary lookup', ['bsdd']],
  ['stats', 'Auto-calculated model KPIs and health check', ['stats']],
  ['lca', 'Life cycle assessment (GWP, UBP, primary energy) via KBOB from lcadata.ch', ['lca']],
  ['mutate', 'Modify properties/attributes and save', ['mutate']],
  ['generate-spaces', 'Derive IfcSpace from walls', ['generate-spaces']],
  ['derive-structural', 'Derive a linked structural analysis model', ['derive-structural']],
  ['storey', 'Author storeys (list / add / rename / edit / delete / constrain / copy)', ['storey']],
  ['georef', 'Read, write, check and fix georeferencing', ['georef']],
  ['site-context', 'Swiss terrain, parcel and neighbouring buildings around a georeferenced model as one GLB', ['site-context']],
  ['ask', 'Natural-language recipe engine', ['ask']],
  ['view', 'Launch the 3D viewer with a REST API', ['view']],
  ['analyze', 'Push color overlays to a running viewer', ['analyze']],
  ['lod', 'Lightweight LOD0 (JSON) / LOD1 (GLB) preview artifacts', ['lod']],
  ['simplify', 'Simplify meshes and write a lighter IFC', ['simplify']],
  ['mcp', 'Start an MCP server; `mcp install` adds it to a client config', ['mcp']],
  ['ext', 'Author / validate / pack / sign / test IFClite extensions', ['ext']],
  ['layer` / `ref', 'Layered change tracking and named refs over a local store (`.ifc-lite/`)', ['layer', 'ref']],
  ['oci', 'Publish an IFC file to an OCI registry (`oci push`)', ['oci']],
  ['gym', 'reset/step/reward environment loop (JSONL over stdin/stdout)', ['gym']],
  ['delivery', 'Repeatable delivery check from a saved recipe', ['delivery']],
  ['check', 'Run a `.rules.json` information-validation rule set', ['check']],
  ['semantic', 'Semantic profiles, SHACL validation and SPARQL/JSON providers', ['semantic']],
  ['flow', 'Evaluate a node graph headlessly; pause and resume reviewed AI proposals', ['flow']],
];

const CREATE_TYPE_CATEGORIES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Walls', ['wall', 'curtain-wall']],
  ['Floors/Roofs', ['slab', 'roof', 'gable-roof']],
  ['Columns', ['column', 'circular-column', 'hollow-circular-column']],
  ['Beams', ['beam', 'i-shape-beam', 'rectangle-hollow-beam']],
  ['Members', ['member', 'l-shape-member', 't-shape-member', 'u-shape-member']],
  ['Openings', ['door', 'window', 'wall-door', 'wall-window']],
  ['Circulation', ['stair', 'ramp', 'railing']],
  ['Foundation', ['footing', 'pile']],
  ['Other', ['space', 'plate', 'furnishing', 'proxy', 'storey']],
];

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

describe('use-ifclite CLI skill proof', { timeout: 60_000 }, () => {
  unit('skill-intro-json-stdout', { target: './SKILL.md' }, (u) => {
    const info = runCli(['info', SAMPLE, '--json']);
    expect(info.status, info.stderr).toBe(0);
    expect(() => JSON.parse(info.stdout)).not.toThrow();

    const exported = runCli(['export', SAMPLE, '--format', 'json']);
    expect(exported.status, exported.stderr).toBe(0);
    expect(Array.isArray(JSON.parse(exported.stdout))).toBe(true);

    u.markdown(
      [
        '`ifc-lite` is a headless BIM toolkit for IFC files. It was built for LLM',
        'terminals: many commands accept `--json` (use `--format json` for tabular JSON from',
        '`export` or `schedule`), and **stdout is data, stderr is status**. Check each',
        "command's help for its output and exit codes. Prefer it over hand-parsing IFC text.",
      ].join('\n'),
    );
  });

  unit('skill-start-here', { target: './SKILL.md' }, (u) => {
    const help = runCli(['--help']);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain('Commands:');

    const schema = runCli(['schema']);
    expect(schema.status, schema.stderr).toBe(0);
    expect(() => JSON.parse(schema.stdout)).not.toThrow();

    const info = runCli(['info', SAMPLE, '--json']);
    expect(info.status, info.stderr).toBe(0);
    const infoData = JSON.parse(info.stdout) as Record<string, unknown>;
    expect(infoData).toHaveProperty('schema');

    u.example(
      'bash',
      [
        'ifc-lite --help            # all commands',
        'ifc-lite schema            # full SDK API as JSON (namespaces, methods, params) — read before writing eval/run code',
        'ifc-lite info model.ifc --json   # schema version, entity counts, storeys, top types',
      ].join('\n'),
    );
  });

  unit('skill-eval-run-examples', { target: './SKILL.md' }, (u) => {
    const count = runCli(['eval', SAMPLE, "bim.query().byType('IfcWall').count()"]);
    expect(count.status, count.stderr).toBe(0);
    expect(Number(count.stdout.trim())).toBeGreaterThan(0);

    const storeys = runCli(['eval', SAMPLE, 'bim.storeys().map(s => s.name)']);
    expect(storeys.status, storeys.stderr).toBe(0);
    expect(Array.isArray(JSON.parse(storeys.stdout))).toBe(true);

    u.example(
      'bash',
      [
        'ifc-lite eval model.ifc "bim.query().byType(\'IfcWall\').count()"',
        'ifc-lite eval model.ifc "bim.storeys().map(s => s.name)"',
        'ifc-lite run analysis.js model.ifc           # a .js file with `bim` available globally',
      ].join('\n'),
    );
  });

  unit(
    'skill-create-count-ref',
    { target: './SKILL.md', values: { elementTypes: ELEMENT_TYPE_COUNT } },
    (u) => {
      expect(ELEMENT_TYPES).toHaveLength(29);
      u.markdown(
        [
          `For the **command overview and the flags of the main commands** (the ${ELEMENT_TYPE_COUNT}`,
          '`create` element types, `export`, `schedule`, `ids`, `bsdd`, `lod`, `flow`,',
          '`view`/`analyze`), read [`cli-reference.md`](./cli-reference.md). For any other',
          'command, run `ifc-lite <command> --help`.',
        ].join('\n'),
      );
    },
  );

  unit('skill-entity-type-rule', { target: './SKILL.md' }, (u) => {
    const queried = runCli(['query', SAMPLE, '--type', 'IfcWall', '--json']);
    expect(queried.status, queried.stderr).toBe(0);
    const walls = JSON.parse(queried.stdout) as Array<{ type: string }>;
    expect(walls.length).toBeGreaterThan(0);
    expect(walls[0]?.type).toBe('IfcWall');

    u.markdown(
      [
        "- **STEP type names are stored UPPERCASE.** Don't hand-case them — query",
        '  results already carry the resolved IFC type in `EntityData.type` (e.g.',
        "  `entity.type === 'IfcWall'`), so read that instead of reconstructing it.",
      ].join('\n'),
    );
  });

  unit(
    'skill-json-tip',
    { target: './SKILL.md', values: { tipNumber: TIP_ONE } },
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
        `${TIP_ONE}. Pass \`--json\` on query/info/props/validate/diff (or \`--format json\` on \`export\`/\`schedule\`); pipe to \`jq\` for filtering.`,
      );
    },
  );

  unit(
    'skill-query-count-all-tip',
    { target: './SKILL.md', values: { tipNumber: TIP_THREE } },
    (u) => {
      const countRes = runCli(['query', SAMPLE, '--type', 'IfcWall', '--count']);
      expect(countRes.status, countRes.stderr).toBe(0);
      expect(Number(countRes.stdout.trim())).toBeGreaterThan(0);

      const allRes = runCli(['query', SAMPLE, '--type', 'IfcWall', '--all', '--json']);
      expect(allRes.status, allRes.stderr).toBe(0);
      const rows = JSON.parse(allRes.stdout) as Array<Record<string, unknown>>;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0]).toHaveProperty('properties');

      u.value(`${TIP_THREE}. Use \`--count\` for quick counts; \`--all\` to get full entity data in one call.`);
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
    'cli-command-table',
    {
      target: './cli-reference.md',
      values: { elementTypes: ELEMENT_TYPE_COUNT, threeD: 3 },
    },
    (u) => {
      const help = runCli(['--help']);
      expect(help.status, help.stderr).toBe(0);
      for (const [, , cmds] of COMMAND_TABLE_ROWS) {
        for (const cmd of cmds) {
          expect(help.stdout, `help output should list command ${cmd}`).toMatch(
            new RegExp(`\\b${cmd}\\b`),
          );
        }
      }

      const lcaHelp = runCli(['lca', '--help']);
      expect(lcaHelp.status, lcaHelp.stderr).toBe(0);
      expect(lcaHelp.stdout).toContain('KBOB');

      u.markdown(
        [
          '| Command | Purpose |',
          '|---------|---------|',
          ...COMMAND_TABLE_ROWS.map(([label, desc]) => `| \`${label}\` | ${desc} |`),
        ].join('\n'),
      );
    },
  );

  unit('cli-query-flags', { target: './cli-reference.md' }, (u) => {
    const spatial = runCli(['query', SAMPLE, '--spatial', '--json']);
    expect(spatial.status, spatial.stderr).toBe(0);
    expect(() => JSON.parse(spatial.stdout)).not.toThrow();

    const limited = runCli(['query', SAMPLE, '--type', 'IfcWall', '--limit', '1', '--offset', '0', '--json']);
    expect(limited.status, limited.stderr).toBe(0);
    expect(Array.isArray(JSON.parse(limited.stdout))).toBe(true);

    u.markdown(
      [
        'Flags: `--type <T>` · `--select "<selector>"` · `--where <Pset.Prop=Value>` ·',
        '`--storey <S>` · `--props` · `--quantities` · `--materials` · `--classifications` ·',
        '`--attributes` · `--relationships` · `--type-props` · `--documents` · `--all` ·',
        '`--count` · `--spatial` · `--summary` · `--sum/--avg/--min/--max <Qty>` ·',
        '`--group-by <key>` · `--sort <key>` · `--desc` · `--unique <path>` ·',
        '`--property-names` · `--quantity-names` · `--limit <N>` · `--offset <N>` · `--json`',
      ].join('\n'),
    );
  });

  unit('cli-props-id-rule', { target: './cli-reference.md' }, (u) => {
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
  });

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

  unit('cli-export-whole-model', { target: './cli-reference.md' }, (u) => {
    const glbNoOut = runCli(['export', SAMPLE, '--format', 'glb']);
    expect(glbNoOut.status).toBe(1);
    expect(glbNoOut.stderr).toMatch(/--out/);

    const gltfNoOut = runCli(['export', SAMPLE, '--format', 'gltf']);
    expect(gltfNoOut.status).toBe(1);
    expect(gltfNoOut.stderr).toMatch(/--out/);

    u.markdown(
      [
        `${code(WHOLE_MODEL_FORMATS.slice(0, -1)).join(', ')} and \`${WHOLE_MODEL_FORMATS.at(-1)}\` always export`,
        'the whole model: they ignore `--type`, `--where`, `--storey` and `--limit`.',
        '`glb` and `gltf` both write binary GLB and require `--out`.',
      ].join('\n'),
    );
  });

  unit('cli-schedule-flags', { target: './cli-reference.md' }, (u) => {
    const md = runCli(['schedule', SAMPLE, '--preset', 'wall', '--format', 'md']);
    expect(md.status, md.stderr).toBe(0);
    expect(md.stdout).toContain('|');

    const html = runCli(['schedule', SAMPLE, '--preset', 'wall', '--format', 'html']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout).toContain('<table');

    u.markdown(
      [
        'Flags: `--type <T>` · `--columns "Header=path,..."` (path = attribute, `Pset.Prop`',
        'or `Qto.Qty`) · `--preset door|window|space|wall|material-takeoff` ·',
        '`--where <Pset.Prop=Value>` · `--format csv|json|md|html` · `--sort "Header[:asc|desc],..."` ·',
        '`--group-by "Header,..."` · `--subtotals "count|sum:H|avg:H|min:H|max:H,..."` ·',
        '`--spec <file>` / `--save <file>` (an explicit flag beats `--spec`, which beats `--preset`).',
      ].join('\n'),
    );
  });

  unit(
    'cli-lod-flags',
    { target: './cli-reference.md', values: { lodZero: LOD_ZERO, lodOne: LOD_ONE } },
    (u) => {
      const lod0 = runCli(['lod', SAMPLE, '--level', '0', '--json']);
      expect(lod0.status, lod0.stderr).toBe(0);
      const parsed = JSON.parse(lod0.stdout) as { lod: number; elements: unknown[] };
      expect(parsed.lod).toBe(LOD_ZERO);
      expect(Array.isArray(parsed.elements)).toBe(true);

      const lod1NoOut = runCli(['lod', SAMPLE, '--level', '1']);
      expect(lod1NoOut.status).toBe(1);
      expect(lod1NoOut.stderr).toMatch(/--out/);

      u.markdown(
        [
          `Flags: \`--level ${LOD_ZERO}|${LOD_ONE}\` · \`--out <file>\` (required for LOD1) · \`--meta <file>\` ·`,
          '`--json`. LOD0 = bbox/transform/centroid/identity',
          'JSON; LOD1 = GLB + metadata (falls back to box geometry if meshing fails).',
        ].join('\n'),
      );
    },
  );

  unit(
    'cli-create-overview',
    { target: './cli-reference.md', values: { elementTypes: ELEMENT_TYPE_COUNT } },
    (u) => {
      expect(ELEMENT_TYPES).toHaveLength(29);
      const missingTarget = runCli(['create', 'wall']);
      expect(missingTarget.status).toBe(1);
      expect(missingTarget.stderr).toMatch(/--out or --viewer is required/);

      u.markdown(
        [
          `${ELEMENT_TYPE_COUNT} element types, with \`--pset\` / \`--qset\` / \`--material\` / \`--color\`, or`,
          '`--from-json` (reads stdin). Pass `--out <file>`, `--viewer <port>` (stream into',
          'a running `ifc-lite view`), or both; viewer-only fails if the stream fails.',
        ].join('\n'),
      );
    },
  );

  unit('cli-create-element-table', { target: './cli-reference.md' }, (u) => {
    const documented = CREATE_TYPE_CATEGORIES.flatMap(([, types]) => [...types]);
    expect(new Set(documented)).toEqual(new Set(ELEMENT_TYPES));
    expect(documented).toHaveLength(ELEMENT_TYPES.length);

    u.markdown(
      [
        '| Category | Types |',
        '|----------|-------|',
        ...CREATE_TYPE_CATEGORIES.map(([cat, types]) => `| ${cat} | ${code([...types]).join(', ')} |`),
      ].join('\n'),
    );
  });

  unit('cli-create-wall-door-note', { target: './cli-reference.md' }, (u) => {
    const wallDoor = runCli(['create', 'wall-door', '--wall-id', '999', '--out', 'wd.ifc']);
    expect(wallDoor.status).toBe(1);
    expect(wallDoor.stderr).toContain('Unknown wallId');

    u.markdown(
      [
        '`wall-door` and `wall-window` need `--wall-id`, but each `create` call builds a',
        'new model with one element, so the wall does not exist and both currently fail',
        'with `Unknown wallId`. For hosted doors and windows use the SDK: `addIfcWall`,',
        'then `addIfcWallDoor` / `addIfcWallWindow` on the same `IfcCreator`.',
      ].join('\n'),
    );
  });

  unit('cli-create-from-json', { target: './cli-reference.md' }, (u) => {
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
  });

  unit('cli-create-common-flags', { target: './cli-reference.md' }, (u) => {
    for (const flag of [
      '--start', '--end', '--position', '--height', '--width', '--depth', '--thickness',
      '--name', '--project', '--storey', '--elevation', '--pset', '--qset', '--material',
      '--color', '--out', '--viewer',
    ] as const) {
      expect(CREATE_VALUE_FLAGS.has(flag), `${flag} should be in CREATE_VALUE_FLAGS`).toBe(true);
    }

    u.markdown(
      [
        'Common flags: `--start/--end/--position <x,y,z>` · `--height/--width/--depth/--thickness <N>` ·',
        '`--name` · `--project` · `--storey` · `--elevation` · `--pset/--qset/--material <json>` ·',
        '`--color <r,g,b>` · `--from-json` · `--out <file>` · `--viewer <port>` · `--json`. Coordinates are IFC **Z-up**.',
      ].join('\n'),
    );
  });

  unit('cli-eval-run-schema', { target: './cli-reference.md' }, (u) => {
    const compact = runCli(['schema', '--compact']);
    expect(compact.status, compact.stderr).toBe(0);
    expect(() => JSON.parse(compact.stdout)).not.toThrow();

    const doors = runCli([
      'eval', SAMPLE,
      "bim.query().byType('IfcDoor').toArray().filter(d => d.name.includes('Fire'))",
    ]);
    expect(doors.status, doors.stderr).toBe(0);
    expect(Array.isArray(JSON.parse(doors.stdout))).toBe(true);

    u.example(
      'bash',
      [
        'ifc-lite eval model.ifc "bim.query().byType(\'IfcDoor\').toArray().filter(d => d.name.includes(\'Fire\'))"',
        'ifc-lite run analysis.js model.ifc          # `bim` is global in the script',
        'ifc-lite schema            # full API JSON (namespaces: bim, query, model, viewer, mutate, store, create, export, clash, schedule, ...)',
        'ifc-lite schema --compact  # names + descriptions only',
      ].join('\n'),
    );
  });

  unit('cli-analyze-flags', { target: './cli-reference.md' }, (u) => {
    const help = runCli(['--help']);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain('analyze');

    u.markdown(
      [
        '`analyze` supports `--where`, `--missing`, `--heatmap <Pset.Prop>`,',
        '`--palette blue-red|green-red|rainbow`, `--rules <file>`. See the viewer-api',
        'guide for the full REST surface.',
      ].join('\n'),
    );
  });
});
