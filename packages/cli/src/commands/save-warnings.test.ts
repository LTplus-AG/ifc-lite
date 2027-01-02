/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `derive-structural`, `generate-spaces`, and `storey` report `StepExporter`
 * `stats.warnings` on stderr, also under `--json`, whose document keeps its
 * shape (#16138).
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcCreator } from '@ifc-lite/create';
import { deriveStructuralCommand } from './derive-structural.js';
import { generateSpacesCommand } from './generate-spaces.js';
import { storeyCommand } from './storey.js';

const EXPECTED_WARNING =
  'Entity #999991 appears more than once in the source; only its last record was written, and every earlier record with that id was dropped.';

function buildRoomIfc(withDuplicateId: boolean): string {
  const creator = new IfcCreator();
  const storey = creator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
  creator.addIfcWall(storey, { Start: [0, 0, 0], End: [6, 0, 0], Thickness: 0.2, Height: 3 });
  creator.addIfcWall(storey, { Start: [6, 0, 0], End: [6, 4, 0], Thickness: 0.2, Height: 3 });
  creator.addIfcWall(storey, { Start: [6, 4, 0], End: [0, 4, 0], Thickness: 0.2, Height: 3 });
  creator.addIfcWall(storey, { Start: [0, 4, 0], End: [0, 0, 0], Thickness: 0.2, Height: 3 });
  const step = creator.toIfc().content;
  if (!withDuplicateId) return step;
  const dup = '#999991=IFCCARTESIANPOINT((0.,0.,0.));\n#999991=IFCCARTESIANPOINT((1.,0.,0.));\n';
  const injected = step.replace(/ENDSEC;\s*END-ISO-10303-21;\s*$/, `${dup}ENDSEC;\nEND-ISO-10303-21;\n`);
  expect(injected).toContain('#999991=');
  return injected;
}

type CommandCase = [name: string, run: (input: string, out: string, extra: string[]) => Promise<void>];

const COMMANDS: CommandCase[] = [
  ['derive-structural', (input, out, extra) => deriveStructuralCommand([input, '--out', out, ...extra])],
  ['generate-spaces', (input, out, extra) => generateSpacesCommand([input, '--out', out, ...extra])],
  ['storey', (input, out, extra) => storeyCommand([input, 'rename', '--storey', 'Ground', '--name', 'Level 1', '--out', out, ...extra])],
];

let dir = '';
let stdout = '';
let stderr = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ifc-lite-save-warnings-'));
  stdout = '';
  stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('CLI commands report StepExporter save warnings (#16138)', () => {
  it.each(COMMANDS)('%s prints exporter warnings to stderr in text mode', async (_name, run) => {
    const input = join(dir, 'dup.ifc');
    const out = join(dir, 'out.ifc');
    await writeFile(input, buildRoomIfc(true));

    await run(input, out, []);

    expect(stdout).toBe('');
    expect(stderr.split('\n')).toContain(`Warning: ${EXPECTED_WARNING}`);
    expect((await readFile(out, 'utf8')).length).toBeGreaterThan(0);
  });

  it.each(COMMANDS)('%s prints exporter warnings to stderr under --json and leaves the JSON document unchanged', async (_name, run) => {
    const input = join(dir, 'dup.ifc');
    const out = join(dir, 'out.ifc');
    await writeFile(input, buildRoomIfc(true));

    await run(input, out, ['--json']);

    expect(JSON.parse(stdout)).not.toHaveProperty('warnings');
    expect(stderr.split('\n')).toContain(`Warning: ${EXPECTED_WARNING}`);
    expect((await readFile(out, 'utf8')).length).toBeGreaterThan(0);
  });

  it.each(COMMANDS)('%s emits no warnings for a clean save', async (_name, run) => {
    const input = join(dir, 'clean.ifc');
    const outText = join(dir, 'clean-text.ifc');
    const outJson = join(dir, 'clean-json.ifc');
    await writeFile(input, buildRoomIfc(false));

    await run(input, outText, []);
    expect(stderr).not.toMatch(/^Warning: /m);

    stdout = '';
    stderr = '';
    await run(input, outJson, ['--json']);
    expect(JSON.parse(stdout)).not.toHaveProperty('warnings');
    expect(stderr).not.toMatch(/^Warning: /m);
  });
});
