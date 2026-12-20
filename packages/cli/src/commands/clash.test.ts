/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite clash --json` must emit exactly one JSON document on stdout.
 *
 * Regression test for PR #1872: the geometry/opening pipeline (including
 * wasm print bindings) used to write "[IFC-LITE] ..." diagnostic lines to
 * stdout via console.log/info, interleaving with the JSON payload and
 * forcing consumers to scrape the trailing JSON (see the world-gym
 * labeler's extractTrailingJson workaround). Diagnostics now go to stderr.
 *
 * Runs the real built CLI as a subprocess on a synthetic wall+door model.
 * The hosted door guarantees the opening pipeline emits its "[IFC-LITE]"
 * classifier/rect_fast diagnostics, so the test proves they land on stderr
 * rather than proving nothing on a silent model.
 */

import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdtemp, rm, link, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { clashCommand, formatClashRow, worstFirst } from './clash.js';
import type { Clash } from '@ifc-lite/clash';

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = join(__dirname, '../../dist/index.js');
const WASM_RUNTIME = join(__dirname, '../../../wasm/pkg/ifc-lite_bg.wasm');

// Fail loudly, not silently. The suites below run the built CLI as a
// subprocess and need the wasm runtime (gitignored, rebuilt per host); they
// used to `it.skipIf(!canRun)` with no message. Under vitest's DEFAULT
// reporter, `it.skipIf` prints only a bare "N skipped" COUNT — the reason is
// invisible unless you already know to pass `--reporter=verbose` (verified
// empirically: a `console.warn` inside a skip branch does not appear in
// `vitest run`'s default output). That read as green with zero indication
// these subprocess tests never ran — the same failure mode a corpus census
// hit when it self-skipped without a feature flag and was quoted as
// evidence it had run.
//
// `apps/viewer/src/lib/clash/intersection-solid.test.ts` legitimately skips
// instead: it's a `node:test` suite, and `node:test`'s default TAP reporter
// prints `# SKIP <reason>` per test with no extra flags. The two suites
// reach different answers because their runners differ in what "skip"
// costs, not because the repo disagrees with itself. This file follows the
// vitest-side precedent set in `packages/clash/src/engine-ts/obb.test.ts`.
//
// Either way this branch is unreachable in CI: `.github/workflows/test.yml`
// builds the CLI and uploads the wasm artifact with `if-no-files-found:
// error` in the `build` job, and `node-tests` `needs: [build]` and
// downloads it before `pnpm test` — a missing artifact fails the build job
// outright, before this suite is ever collected, skipped or not. So this
// only ever fires on a local run with a stale/missing build, where it tells
// the developer exactly what to run instead of silently proving nothing.
function assertBuildArtifactsAvailable(cliPath: string, wasmPath: string): void {
  const missing: string[] = [];
  if (!existsSync(cliPath)) {
    missing.push(
      `built CLI missing at ${cliPath} — run \`pnpm turbo run build --filter=@ifc-lite/cli\` before this suite can run it as a subprocess.`,
    );
  }
  if (!existsSync(wasmPath)) {
    missing.push(
      `WASM runtime missing at ${wasmPath} — run \`bash scripts/build-wasm.sh\` before this suite can exercise the opening/meshing pipeline.`,
    );
  }
  if (missing.length > 0) {
    throw new Error(missing.join(' '));
  }
}

function buildClashModel(): string {
  const creator = new IfcCreator({ Name: 'ClashJsonTest' });
  const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
  // Wall with a hosted door: triggers the opening/void pipeline and its
  // "[IFC-LITE]" console diagnostics during meshing.
  const wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [4, 0, 0], Height: 3, Thickness: 0.2 });
  creator.addIfcWallDoor(wall, { Width: 0.9, Height: 2.1, Position: [1.5, 0, 0] });
  // Second wall crossing the first so the run reports at least one clash.
  creator.addIfcWall(storey, { Start: [2, -2, 0], End: [2, 2, 0], Height: 3, Thickness: 0.2 });
  return creator.toIfc().content;
}

/**
 * Three wall-crossing pairs, spaced 10m apart along X — each pair produces
 * exactly one self-clash, and every pair is well outside the 1.5m default
 * cluster epsilon from every other pair. Models the MEP distribution-run
 * shape (contact points metres apart) with plain walls, so `--group cluster`
 * cannot consolidate any of the three clashes: 3 clashes in, 3 groups out.
 */
function buildScatteredClashModel(): string {
  const creator = new IfcCreator({ Name: 'ScatteredClashTest' });
  const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
  for (const offset of [0, 10, 20]) {
    creator.addIfcWall(storey, { Start: [offset - 2, 0, 0], End: [offset + 2, 0, 0], Height: 3, Thickness: 0.2 });
    creator.addIfcWall(storey, { Start: [offset, -2, 0], End: [offset, 2, 0], Height: 3, Thickness: 0.2 });
  }
  return creator.toIfc().content;
}

/**
 * Same shape as `buildScatteredClashModel`, but the three crossing pairs sit
 * 0.5m apart along X — well within the 1.5m default cluster epsilon of each
 * other, and all same rule/type-pair (self-clash on `IfcWall`) — so cluster
 * grouping DOES consolidate: fewer groups than clashes come out.
 */
function buildClusteredClashModel(): string {
  const creator = new IfcCreator({ Name: 'ClusteredClashTest' });
  const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
  for (const offset of [0, 0.5, 1.0]) {
    creator.addIfcWall(storey, { Start: [offset - 2, 0, 0], End: [offset + 2, 0, 0], Height: 3, Thickness: 0.2 });
    creator.addIfcWall(storey, { Start: [offset, -2, 0], End: [offset, 2, 0], Height: 3, Thickness: 0.2 });
  }
  return creator.toIfc().content;
}

describe('clash --json stdout hygiene: subprocess guard behaviour', () => {
  it('throws an actionable error (not a bare ENOENT, not a silent skip) when the built CLI or WASM runtime is missing', () => {
    expect(() => assertBuildArtifactsAvailable('/no/such/cli/dist/index.js', WASM_RUNTIME)).toThrow(
      /built CLI missing at .*pnpm turbo run build --filter=@ifc-lite\/cli/,
    );
    expect(() => assertBuildArtifactsAvailable(CLI_ENTRY, '/no/such/wasm/ifc-lite_bg.wasm')).toThrow(
      /WASM runtime missing at .*bash scripts\/build-wasm\.sh/,
    );
  });
});

describe('clash --group cluster ineffectiveness note', () => {
  beforeAll(() => {
    assertBuildArtifactsAvailable(CLI_ENTRY, WASM_RUNTIME);
  });

  it(
    'warns on stderr when cluster grouping consolidates nothing',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-cluster-noop-'));
      const modelPath = join(dir, 'model.ifc');
      const bcfPath = join(dir, 'out.bcfzip');
      try {
        await writeFile(modelPath, buildScatteredClashModel());

        const { stderr } = await execFileAsync(
          process.execPath,
          [CLI_ENTRY, 'clash', modelPath, '--a', 'IfcWall', '--group', 'cluster', '--bcf', bcfPath],
          { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
        );

        expect(stderr).toContain('did not consolidate any clashes');
        expect(stderr).toContain('3 groups from 3 clashes');
        expect(stderr).toContain('--group rule');
        expect(stderr).toContain('--group typePair');
        expect(stderr).toContain('--group element');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it(
    'stays silent when cluster grouping actually consolidates',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-cluster-ok-'));
      const modelPath = join(dir, 'model.ifc');
      const bcfPath = join(dir, 'out.bcfzip');
      try {
        // Same fixture shape as the noop test above, but the crossings sit
        // within epsilon of each other, so clustering merges them: proves the
        // note is conditioned on actual (in)effectiveness, not just present
        // whenever --group cluster runs.
        await writeFile(modelPath, buildClusteredClashModel());

        const { stderr } = await execFileAsync(
          process.execPath,
          [CLI_ENTRY, 'clash', modelPath, '--a', 'IfcWall', '--group', 'cluster', '--bcf', bcfPath],
          { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
        );

        // Fewer groups than clashes proves clustering actually merged some of
        // them (the fixture's 3 wall-crossing pairs sit within epsilon).
        const match = stderr.match(/\((\d+) topic group\(s\)/);
        expect(match).not.toBeNull();
        const groupCount = Number(match?.[1]);
        expect(groupCount).toBeGreaterThan(0);
        expect(groupCount).toBeLessThan(12);
        expect(stderr).not.toContain('did not consolidate');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

describe('clash --csv writes every clash as one table row with both GlobalIds (#3944)', () => {
  beforeAll(() => {
    assertBuildArtifactsAvailable(CLI_ENTRY, WASM_RUNTIME);
  });

  it(
    'names the file, keeps the documented header, and resolves the storey off the meshed model',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-csv-'));
      const modelPath = join(dir, 'model.ifc');
      const csvPath = join(dir, 'out.csv');
      try {
        await writeFile(modelPath, buildScatteredClashModel());

        const { stderr } = await execFileAsync(
          process.execPath,
          [CLI_ENTRY, 'clash', modelPath, '--a', 'IfcWall', '--csv', csvPath],
          { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
        );
        expect(stderr).toContain('CSV table written to');
        expect(stderr).toContain('(3 clash row(s))');

        const csv = await readFile(csvPath, 'utf8');
        const lines = csv.split('\n');
        // The documented header, spelled out rather than derived from the
        // production constant, so a reordered column fails here too.
        expect(lines[0]).toBe(
          'ClashId,Rule,Status,Severity,Review,ReviewComment,ReviewUpdatedAt,'
          + 'GlobalIdA,GlobalIdB,KeyA,KeyB,ModelA,ModelB,TypeA,TypeB,NameA,NameB,StoreyA,StoreyB,'
          + 'PointX,PointY,PointZ,Distance,DistanceKind,Group',
        );
        // Three crossings, three rows, trailing newline.
        expect(lines).toHaveLength(5);
        expect(lines[4]).toBe('');
        // Column positions come from the literal header asserted above, not
        // the constant. The file read here is the CLI's OWN CSV OUTPUT — the
        // subject under test — not a source file, which is what the
        // source-text gate's file-read taint is guarding against.
        const header = lines[0].split(',');
        // @source-text-assertion-ok the read file is the CLI's CSV output, the subject, not a source file
        const col = (name: string) => header.indexOf(name);
        for (const line of lines.slice(1, 4)) {
          const cells = line.split(',');
          // @source-text-assertion-ok the read file is the CLI's CSV output, the subject, not a source file
          expect(cells[col('GlobalIdA')]).toMatch(/^[0-9A-Za-z_$]{22}$/);
          // @source-text-assertion-ok the read file is the CLI's CSV output, the subject, not a source file
          expect(cells[col('GlobalIdB')]).toMatch(/^[0-9A-Za-z_$]{22}$/);
          expect(cells[col('GlobalIdA')]).not.toBe(cells[col('GlobalIdB')]);
          expect(cells[col('TypeA')]).toBe('IfcWall');
          expect(cells[col('StoreyA')]).toBe('L1');
          expect(cells[col('ModelA')]).toBe('model.ifc');
          expect(cells[col('Review')]).toBe('open');
          expect(Number(cells[col('Distance')])).toBeLessThan(0);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it('refuses an output path that is the input model, instead of overwriting the IFC (review finding)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-csv-guard-'));
    const modelPath = join(dir, 'model.ifc');
    try {
      const source = buildScatteredClashModel();
      await writeFile(modelPath, source);
      // The input path was forgotten: `--csv` takes model.ifc as its value, and
      // the positional scan skips flag values, so there is no input at all.
      await expect(
        execFileAsync(process.execPath, [CLI_ENTRY, 'clash', '--csv', modelPath], { timeout: 120_000 }),
      ).rejects.toMatchObject({ stderr: expect.stringContaining('Usage: ifc-lite clash <file.ifc>') });
      // The same path given as both input and output is still refused.
      await expect(
        execFileAsync(process.execPath, [CLI_ENTRY, 'clash', modelPath, '--csv', modelPath], { timeout: 120_000 }),
      ).rejects.toMatchObject({ stderr: expect.stringContaining('is the input model') });
      // So is a symlink or a hard link to it (#13652).
      await symlink(modelPath, join(dir, 'sym.csv'));
      await link(modelPath, join(dir, 'hard.bcf'));
      for (const [flag, out] of [['--csv', join(dir, 'sym.csv')], ['--bcf', join(dir, 'hard.bcf')]]) {
        await expect(
          execFileAsync(process.execPath, [CLI_ENTRY, 'clash', modelPath, flag, out], { timeout: 120_000 }),
        ).rejects.toMatchObject({ stderr: expect.stringContaining('is the input model') });
      }
      expect(await readFile(modelPath, 'utf8')).toBe(source);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
});

function clashOf(distance: number, distanceKind: Clash['distanceKind']): Clash {
  return {
    id: 'c1',
    a: { model: 'm', key: 'a', ref: 1, tag: 'IfcSlab' },
    b: { model: 'm', key: 'b', ref: 2, tag: 'IfcSlab' },
    rule: 'r',
    status: 'hard',
    distance,
    distanceKind,
    point: [0, 0, 0],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    severity: 'major',
  };
}

describe('the summary "Top N" list is actually the top N', () => {
  // The engine hands back `result.clashes` in `byKeyThenRule` grouping order.
  // Both cap sites used to slice that directly while printing a header that
  // reads "Top N of M clashes", so on any run above the cap the deepest
  // penetrations could sit past the cut and never be printed at all. The MCP
  // clash tool had already grown a local sort for exactly this reason; the
  // ordering now comes from `sortClashes` in @ifc-lite/clash, the one helper
  // the viewer's clash panel already used, so "top N" means the same N rows
  // through every surface.
  function at(id: string, distance: number): Clash {
    return { ...clashOf(distance, 'mesh'), id };
  }

  it('puts the deepest penetration first even when it arrives last', () => {
    const engineOrder = [at('shallow', -0.01), at('gap', 0.5), at('deepest', -2)];
    expect(worstFirst(engineOrder).map((c) => c.id)).toEqual(['deepest', 'shallow', 'gap']);
  });

  it('keeps the worst rows when the list is capped', () => {
    // Two rows survive a cap of 2: it must be the two deepest, not the two the
    // engine happened to emit first.
    const engineOrder = [at('a', 0.4), at('b', 0.3), at('c', -1), at('d', -3)];
    expect(worstFirst(engineOrder).slice(0, 2).map((c) => c.id)).toEqual(['d', 'c']);
  });

  it('orders equal distances deterministically, so repeated runs agree', () => {
    // The MCP copy had no tie-break, leaving equal-distance rows in whatever
    // order the input happened to carry.
    const forward = worstFirst([at('y', -1), at('x', -1)]).map((c) => c.id);
    const reversed = worstFirst([at('x', -1), at('y', -1)]).map((c) => c.id);
    expect(forward).toEqual(reversed);
  });

  it('leaves the caller array untouched', () => {
    const engineOrder = [at('a', 0.4), at('b', -3)];
    worstFirst(engineOrder);
    expect(engineOrder.map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('formatClashRow penetration provenance', () => {
  it('prints a mesh-measured depth as a plain penetration', () => {
    expect(formatClashRow(clashOf(-0.25, 'mesh'))).toContain('penetration 0.250m');
    expect(formatClashRow(clashOf(-0.25, 'mesh'))).not.toContain('estimate');
  });

  it('marks an AABB estimate as approximate, so it cannot read as a measurement', () => {
    const row = formatClashRow(clashOf(-0.25, 'estimate'));
    expect(row).toContain('penetration ~0.250m (AABB estimate)');
  });

  it('leaves a clearance gap unmarked (it is always mesh-measured)', () => {
    expect(formatClashRow(clashOf(0.25, 'mesh'))).toContain('gap 0.250m');
  });

  it('treats an absent distanceKind as unknown, not measured', () => {
    // A clash with no distanceKind at all (a pre-label rehydrated run, or a
    // producer — e.g. findDuplicates — that has not attached one) must not
    // render as an unqualified "measured" penetration: absent means unknown,
    // and unknown is displayed the same as an estimate.
    const row = formatClashRow(clashOf(-0.25, undefined));
    expect(row).toContain('penetration ~0.250m (AABB estimate)');
  });
});

describe('clash --json stdout hygiene', () => {
  beforeAll(() => {
    assertBuildArtifactsAvailable(CLI_ENTRY, WASM_RUNTIME);
  });

  it(
    'stdout is exactly one parseable JSON document; diagnostics go to stderr',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-json-'));
      const modelPath = join(dir, 'model.ifc');
      try {
        await writeFile(modelPath, buildClashModel());

        const { stdout, stderr } = await execFileAsync(
          process.execPath,
          [CLI_ENTRY, 'clash', modelPath, '--json'],
          { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
        );

        // The whole of stdout must parse directly - no extractTrailingJson
        // style scraping allowed.
        const payload = JSON.parse(stdout) as {
          summary: { total: number };
          clashes: unknown[];
        };
        expect(stdout.trimStart().startsWith('{')).toBe(true);
        expect(payload.summary.total).toBeGreaterThan(0);
        expect(Array.isArray(payload.clashes)).toBe(true);
        expect(stdout).not.toContain('[IFC-LITE]');

        // The diagnostics are not swallowed - they moved to stderr. This also
        // proves the model actually exercised the noisy opening pipeline.
        expect(stderr).toContain('[IFC-LITE]');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

/**
 * A structural-only model (beams + columns, deliberately overlapping) — no
 * MEP/HVAC/electrical/fire element anywhere, the shape of an infrastructure
 * model (e.g. buildingSMART's Infra-Bridge.ifc). Every `CLASH_RULE_PRESETS`
 * entry has a `selectorA` drawn from MEP/HVAC/fire/electrical, so none of
 * them match anything here — this is the reported defect's repro shape.
 */
function buildStructuralOnlyModel(): string {
  const creator = new IfcCreator({ Name: 'StructuralOnlyTest' });
  const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
  creator.addIfcBeam(storey, { Start: [0, 0, 1], End: [4, 0, 1], Width: 0.3, Height: 0.5 });
  // Column placed to interpenetrate the beam, so a real clash exists — proving
  // "0 clashes" here is purely a coverage artifact, not an empty model.
  creator.addIfcColumn(storey, { Position: [2, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  return creator.toIfc().content;
}

/** Structural model PLUS an MEP pipe interpenetrating a beam: the discipline
 *  matrix's MEPxSTR rule matches and finds it - control for "unaffected".
 *
 *  The pipe is oriented via `Placement.Axis` (local Z = world X), NOT via
 *  `ExtrusionDirection: [1, 0, 0]`. The extrusion direction is expressed in
 *  the PROFILE's coordinate system, so [1, 0, 0] lies IN the profile plane
 *  (invalid per IFC4 IfcExtrudedAreaSolid.WR31) and sweeps the disc into a
 *  zero-volume flat ribbon. An earlier version of this fixture did exactly
 *  that: the ribbon sat buried at the beam's mid-plane with an exactly-zero
 *  measurable overlap, and this test only "passed" while the enclosed-solid
 *  narrow-phase branch reported every buried element as `hard` no matter the
 *  depth. Under the f32 noise floor (#2536) a zero-depth pair is `touch`,
 *  which matrix rules don't report - correctly, since a zero-volume solid
 *  displaces nothing. This pipe is a real 0.2 m-diameter cylinder running
 *  x = 1..3 inside the beam, a genuine hard clash ~5 orders of magnitude
 *  above the noise floor. */
function buildMepAndStructuralModel(): string {
  const creator = new IfcCreator({ Name: 'MepAndStructuralTest' });
  const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
  creator.addIfcBeam(storey, { Start: [0, 0, 1], End: [4, 0, 1], Width: 0.3, Height: 0.5 });
  creator.addElement(storey, {
    IfcType: 'IFCPIPESEGMENT',
    Placement: { Location: [1, 0, 1], Axis: [1, 0, 0] },
    Profile: { ProfileType: 'AREA', Radius: 0.1 },
    Depth: 2,
    PredefinedType: 'RIGIDSEGMENT',
    Name: 'Pipe-001',
  });
  return creator.toIfc().content;
}

describe('clash --matrix rule coverage (#2536)', () => {
  beforeAll(() => {
    assertBuildArtifactsAvailable(CLI_ENTRY, WASM_RUNTIME);
  });

  it(
    'warns "no rule matched anything" instead of reporting a silent 0 on an infrastructure-shaped model',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-no-match-'));
      const modelPath = join(dir, 'model.ifc');
      try {
        await writeFile(modelPath, buildStructuralOnlyModel());

        const [{ stdout: humanOut }, { stdout: jsonOut }] = await Promise.all([
          execFileAsync(process.execPath, [CLI_ENTRY, 'clash', modelPath, '--matrix'], {
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
          }),
          execFileAsync(process.execPath, [CLI_ENTRY, 'clash', modelPath, '--matrix', '--json'], {
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
          }),
        ]);

        // The symptom from the bug report: the matrix reports zero clashes.
        const payload = JSON.parse(jsonOut) as {
          summary: { total: number };
          ruleCoverageOutcome: string;
          ruleCoverage: Array<{ rule: string; matchedA: number; matchedB: number | null }> | null;
        };
        expect(payload.summary.total).toBe(0);

        // The fix: that zero is now distinguishable as "the matrix never ran".
        expect(payload.ruleCoverageOutcome).toBe('no-match');
        expect(payload.ruleCoverage).not.toBeNull();
        expect(payload.ruleCoverage!.every((c) => c.matchedA === 0 || c.matchedB === 0)).toBe(true);
        expect(payload.ruleCoverage!.every((c) => !Object.hasOwn(c, 'matchedElements'))).toBe(true); // #9259 per-load members stay out of CLI JSON

        expect(humanOut).toContain('WARNING');
        expect(humanOut).toContain('did NOT run');
        expect(humanOut).not.toMatch(/exit code|non-zero/i);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it(
    'exits zero even when no rule matched anything — this is a signal, not an error',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-no-match-exit-'));
      const modelPath = join(dir, 'model.ifc');
      try {
        await writeFile(modelPath, buildStructuralOnlyModel());
        // execFileAsync rejects on non-zero exit, so simply resolving proves it.
        await expect(
          execFileAsync(process.execPath, [CLI_ENTRY, 'clash', modelPath, '--matrix', '--json'], {
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
          }),
        ).resolves.toBeDefined();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it(
    'a model the matrix DOES apply to is unaffected: real clash reported, coverage reads clean/partial',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-has-match-'));
      const modelPath = join(dir, 'model.ifc');
      try {
        await writeFile(modelPath, buildMepAndStructuralModel());

        const { stdout: jsonOut } = await execFileAsync(
          process.execPath,
          [CLI_ENTRY, 'clash', modelPath, '--matrix', '--json'],
          { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
        );
        const payload = JSON.parse(jsonOut) as {
          summary: { total: number };
          ruleCoverageOutcome: string;
        };
        expect(payload.summary.total).toBeGreaterThan(0);
        expect(payload.ruleCoverageOutcome).not.toBe('no-match');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it(
    'the default --a/--b path never blames "the clash matrix" when one selector is just empty (maintainer review)',
    async () => {
      // buildStructuralOnlyModel has beams and columns but no IfcRoof — the
      // default (non --matrix) path builds exactly one ad-hoc rule, so
      // `matchedA > 0` (beams) and `matchedB === 0` (no roofs) is a single
      // empty selector on ONE hand-built rule, never "the matrix".
      const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-empty-selector-'));
      const modelPath = join(dir, 'model.ifc');
      try {
        await writeFile(modelPath, buildStructuralOnlyModel());

        const [{ stdout: humanOut }, { stdout: jsonOut }] = await Promise.all([
          execFileAsync(process.execPath, [CLI_ENTRY, 'clash', modelPath, '--a', 'IfcBeam', '--b', 'IfcRoof'], {
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
          }),
          execFileAsync(
            process.execPath,
            [CLI_ENTRY, 'clash', modelPath, '--a', 'IfcBeam', '--b', 'IfcRoof', '--json'],
            { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
          ),
        ]);

        const payload = JSON.parse(jsonOut) as {
          summary: { total: number };
          ruleCoverageOutcome: string;
          ruleCoverage: Array<{ rule: string; matchedA: number; matchedB: number | null }> | null;
        };
        expect(payload.summary.total).toBe(0);
        expect(payload.ruleCoverageOutcome).toBe('no-match');
        expect(payload.ruleCoverage).not.toBeNull();
        expect(payload.ruleCoverage![0]?.matchedA).toBeGreaterThan(0); // IfcBeam matched
        expect(payload.ruleCoverage![0]?.matchedB).toBe(0); // IfcRoof matched nothing

        // The fix: names the empty selector, never claims a matrix ran.
        expect(humanOut).toContain('WARNING');
        expect(humanOut).toContain('selector B ("IfcRoof")');
        expect(humanOut).not.toMatch(/matrix/i);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

describe('clashCommand GeometryProcessor disposal (#1959 P2 leak)', () => {
  // `sharedProcessor` (clash.ts) is module-scoped, so each test uses a
  // uniquely-named model file — `meshModel`'s cache key is `basename(filePath)`
  // only (not the full path), so two tests both writing to `model.ifc` in
  // different tmpdirs would collide and the second call would skip meshing
  // (and therefore skip `getProcessor()`) entirely, making the assertion
  // pass for the wrong reason.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function withTempModel(basename: string, fn: (path: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-clash-dispose-'));
    const modelPath = join(dir, basename);
    try {
      await writeFile(modelPath, buildClashModel());
      await fn(modelPath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('disposes the GeometryProcessor WASM handle on the success path', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');

    await withTempModel('dispose-success.ifc', async (modelPath) => {
      await clashCommand([modelPath, '--json']);
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    });
  }, 60_000);

  it('disposes the GeometryProcessor WASM handle even when clashing throws after meshing', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');
    // Force the throw downstream of `getProcessor()`/meshing (mirrors how
    // `process()` genuinely fails), so this exercises the `finally` on the
    // error path rather than only the happy path.
    vi.spyOn(GeometryProcessor.prototype, 'process').mockRejectedValue(
      new Error('forced meshing failure for #1959 dispose test'),
    );

    await withTempModel('dispose-throw.ifc', async (modelPath) => {
      await expect(clashCommand([modelPath, '--json'])).rejects.toThrow(
        'forced meshing failure for #1959 dispose test',
      );
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    });
  }, 60_000);

  it('clears the shared processor even when dispose() throws, so the next call gets a fresh handle', async () => {
    // Ordering guard (#2128 review). The reset used to sit AFTER `dispose()`,
    // so a throwing dispose skipped it and left `sharedProcessor` pointing at
    // a processor whose handle may be half-freed — the next `clashCommand` in
    // the same host would reuse it. That is the dangling reference the reset
    // exists to prevent, reintroduced on the failure path.
    //
    // Not hypothetical: #1922 is an OOM inside a drained job aborting the WASM
    // module at dispose time — precisely a throwing dispose().
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const disposeSpy = vi
      .spyOn(GeometryProcessor.prototype, 'dispose')
      .mockImplementation(() => {
        throw new Error('dispose boom');
      });
    // Assert on CONSTRUCTION, not disposal. Counting disposals cannot
    // discriminate the ordering: with the reset skipped, the second run reuses
    // the stale processor and disposes THAT a second time, so `dispose` is
    // called twice either way. `getProcessor()` only calls `init()` when it
    // builds a fresh instance (`if (!sharedProcessor)`), so init-count is the
    // observable that distinguishes "fresh handle" from "reused dead handle".
    // (maintainer mutation on #2128: moving the reset back inside the try left
    // the disposal-count assertion green.)
    const initSpy = vi.spyOn(GeometryProcessor.prototype, 'init');

    // Distinct filenames: `meshModel`'s cache key is basename-only, so reusing
    // one name would skip meshing on the second call and never reach dispose.
    await withTempModel('dispose-throws-a.ifc', async (modelPath) => {
      await clashCommand([modelPath, '--json']);
    });
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(initSpy).toHaveBeenCalledTimes(1);

    // The binding was cleared despite the throw, so a second run CONSTRUCTS a
    // fresh processor rather than reusing the one whose dispose just failed.
    await withTempModel('dispose-throws-b.ifc', async (modelPath) => {
      await clashCommand([modelPath, '--json']);
    });
    expect(disposeSpy).toHaveBeenCalledTimes(2);
    // The discriminating assertion: a fresh construction happened.
    expect(initSpy).toHaveBeenCalledTimes(2);

    // Not silent — the cleanup failure is reported.
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('dispose failed'))).toBe(true);
  }, 90_000);

  it('does not let a failing dispose() mask the error the caller was reporting', async () => {
    // A cleanup exception replacing the real clash error would tell the user
    // the wrong thing entirely. (#2128 review)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockImplementation(() => {
      throw new Error('dispose boom');
    });
    vi.spyOn(GeometryProcessor.prototype, 'process').mockRejectedValue(
      new Error('the real clash failure'),
    );

    await withTempModel('dispose-mask.ifc', async (modelPath) => {
      await expect(clashCommand([modelPath, '--json'])).rejects.toThrow('the real clash failure');
    });
  }, 60_000);

  it('never constructs a GeometryProcessor when argument parsing fails before meshing', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((): never => {
      throw new Error('process.exit called');
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const disposeSpy = vi.spyOn(GeometryProcessor.prototype, 'dispose');
    try {
      await expect(clashCommand(['--mode', 'not-a-real-mode', 'some-file.ifc'])).rejects.toThrow(
        'process.exit called',
      );
      // getProcessor() is never reached — nothing to dispose. Pins that the
      // fix did not turn a lazy processor into an eager one.
      expect(disposeSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
    }
  }, 30_000);
});
