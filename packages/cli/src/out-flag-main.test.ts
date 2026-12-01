/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12143 through the real entry point: the `--out` check in `main()` sees argv
 * after the global verbosity flags are stripped, and after help is handled.
 *
 * - `--out --quiet x.ifc` must be refused: stripping `--quiet` first used to
 *   leave `x.ifc` looking like the path.
 * - `georef m.ifc --out -h` must still print georef's own help: georef answers
 *   `--help` itself, so `main()` reaches the `--out` check with `-h` in argv.
 * - `--out=x.csv` is `--out x.csv`; `--out=` is an empty path and refused.
 * - `ext keygen --out k` is accepted (it was refused as "ext has no --out"),
 *   while `ext verify ... --out` is still refused: it writes no file.
 * - `convert --out new.ifc m.ifc` reads m.ifc, and `create --out w.ifc wall`
 *   creates a wall: an `--out` value is never the input.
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
  const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-out-flag-'));
  try {
    // Same source-loading setup as structural-command.test.ts.
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }));
    const result = spawnSync(process.execPath, ['--import', preload, entry, ...args], {
      cwd: dir, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: config },
    });
    return { ...result, written: readdirSync(dir).filter((name) => name !== 'tsconfig.json') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('main() applies the --out rule to what the user typed (#12143)', () => {
  it('a global flag where the path belongs is refused, and nothing is written', () => {
    const result = run('export', SAMPLE, '--format', 'csv', '--out', '--quiet', 'x.csv');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--out needs a file path, but is followed by --quiet/);
    expect(result.written).toEqual([]);
  }, 90_000);

  // #12231 review: GeoParquet relies on this check rather than its own copy.
  it('an option where the GeoParquet path belongs is refused, and nothing is written', () => {
    const result = run('export', SAMPLE, '--format', 'geoparquet', '--out', '--type', 'IfcDoor');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--out needs a file path, but is followed by --type/);
    expect(result.written).toEqual([]);
  }, 90_000);

  it('a help request is still answered by a command that writes its own help', () => {
    const result = run('georef', SAMPLE, '--out', '-h');
    expect(result.status).toBe(0);
    // georef's own page (GEOREF_HELP), not the global help that also lists georef.
    expect(result.stdout).toMatch(/read and write georeferencing/);
    expect(result.stdout).not.toMatch(/BIM toolkit for the terminal/);
  }, 90_000);

  it('--out=path is --out path, and --out= is an empty path', () => {
    const written = run('export', SAMPLE, '--format', 'csv', '--out=walls.csv');
    expect(written.status, written.stderr).toBe(0);
    expect(written.written).toEqual(['walls.csv']);
    const empty = run('export', SAMPLE, '--format', 'csv', '--out=');
    expect(empty.status).toBe(1);
    expect(empty.stderr).toMatch(/--out needs a file path, but it is empty/);
  }, 90_000);

  it('the ext and layer subcommands that write take --out; the others still refuse it', () => {
    const keygen = run('ext', 'keygen', '--out', 'k');
    expect(keygen.status, keygen.stderr).toBe(0);
    expect(keygen.written.sort()).toEqual(['k.private.iflk', 'k.public.iflk']);
    const verify = run('ext', 'verify', 'b.iflx', '--out', 'r.json');
    expect(verify.status).toBe(1);
    expect(verify.stderr).toMatch(/`ext verify` does not write to a file: it has no --out.*ext keygen/s);
    expect(verify.written).toEqual([]);
    const verifyHelp = run('ext', 'verify', 'b.iflx', '--out', 'r.json', '--help');
    expect(verifyHelp.status, verifyHelp.stderr).toBe(0);
    expect(verifyHelp.stderr).not.toMatch(/has no --out/);
    const help = run('ext', 'keygen', '--out', 'k', '--help');
    expect(help.status, help.stderr).toBe(0);
    expect(help.written, '--help answers instead of writing keys').toEqual([]);
  }, 90_000);

  it('an --out value written before the input is not read as the input', () => {
    const converted = run('convert', '--out', 'converted.ifc', SAMPLE, '--schema', 'IFC4');
    expect(converted.status, converted.stderr).toBe(0);
    expect(converted.written).toEqual(['converted.ifc']);
    const created = run('create', '--out', 'w.ifc', 'wall', '--start', '0,0,0', '--end', '5,0,0', '--height', '3', '--thickness', '0.2');
    expect(created.status, created.stderr).toBe(0);
    expect(created.written).toEqual(['w.ifc']);
  }, 90_000);
});
