/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A value flag written before the input must not be read as the input.
 * `query`, `props`, `schedule`, `clash` and `ext init` took the first token
 * that did not start with `-`, so `query --type IfcWall m.ifc` tried to open
 * `IfcWall` as the model. Same bug class as #12143, where the commands that
 * take `--out` were fixed. Each case puts a value flag first and must succeed.
 */

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
const preload = createRequire(import.meta.url).resolve('tsx');
const SAMPLE = fileURLToPath(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));

function run(...args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-flag-first-'));
  try {
    // Same source-loading setup as structural-command.test.ts.
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }));
    const result = spawnSync(process.execPath, ['--import', preload, entry, ...args], {
      cwd: dir, encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: config },
    });
    return { ...result, written: readdirSync(dir).filter((name) => name !== 'tsconfig.json') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('a value flag before the input is not read as the input (#12143 follow-up)', () => {
  it('query --type IfcWall m.ifc', () => {
    const result = run('query', '--type', 'IfcWall', SAMPLE, '--count');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/\b1\b/);
  }, 150_000);

  it('query with an empty model path is a usage error, as before', () => {
    const result = run('query', '', '--type', 'IfcWall');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Usage: ifc-lite query/);
  }, 150_000);

  it('props --id N m.ifc', () => {
    const result = run('props', '--id', '1222', SAMPLE);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/"name":\s*"Wall"/);
  }, 150_000);

  it('schedule --type IfcWall m.ifc', () => {
    const result = run('schedule', '--type', 'IfcWall', SAMPLE, '--columns', 'Name=Name', '--format', 'csv');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Wall/);
  }, 150_000);

  it('clash --a IfcWall m.ifc', () => {
    // A missing model keeps this off the geometry pipeline: the error must name
    // the model path, not the --a selector.
    const result = run('clash', '--a', 'IfcWall', 'missing-model.ifc');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/missing-model\.ifc/);
    expect(result.stderr).not.toMatch(/IfcWall/);
  }, 150_000);

  it('ext init refuses --id with no value instead of guessing the directory', () => {
    const result = run('ext', 'init', '--id', '--name', 'Foo', 'bundle');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--id needs a value/);
    expect(result.written).toEqual([]);
    const repeated = run('ext', 'init', '--id', 'my.ext', '--id', '--name', 'Foo', 'bundle');
    expect(repeated.status).toBe(1);
    expect(repeated.stderr).toMatch(/--id needs a value/);
    expect(repeated.written).toEqual([]);
  }, 150_000);

  it('ext init --id my.ext dir', () => {
    const result = run('ext', 'init', '--id', 'my.ext', 'bundle');
    expect(result.status, result.stderr).toBe(0);
    expect(result.written).toContain('bundle');
  }, 150_000);
});
