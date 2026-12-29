/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogue, product } from '../../test/param-etim/catalogue.js';
import type { Kind } from '../../test/param/package.js';
import { takesOut } from '../out-flag-commands.js';
import { paramCommand } from './param.js';

const file = (path: string) => fileURLToPath(new URL(`../../test/${path}.json`, import.meta.url));
const reference = (kind: Kind) => file(`param/fixtures/${kind}`);

describe('ifc-lite param import-etim (LTplus-AG/ifcx-param#94)', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'etim-import-'));
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => { stdout += String(text); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => { stderr += String(text); return true; });
    writeFileSync(join(dir, 'in.json'), JSON.stringify(catalogue([product('duct-valve', 'V-180', 1)])));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  const options = (change: Record<string, string | undefined> = {}): string[] => Object.entries({
    definition: reference('duct-valve'), profile: file('param-etim/profiles/duct-valve'), 'package-version': '2026.1.0', licence: 'LicenseRef-Muster',
    'output-grant': 'ifcx-param-output-1.0', id: 'muster.example/air/valve', uri: 'https://muster.example/valve.json', namespace: 'example.muster',
    'definition-licence': 'Apache-2.0', out: join(dir, 'out'), ...change,
  }).flatMap(([flag, value]) => (value === undefined ? [] : [`--${flag}`, value]));
  const run = async (args: string[]) => {
    await paramCommand(['import-etim', join(dir, 'in.json'), ...args]);
    return process.exitCode;
  };

  it('asks once, writes only the report, and with the answer writes the files and remembers it', async () => {
    const answers = join(dir, 'answers.json');
    expect(await run(options({ answers }))).toBe(1);
    expect(stdout).toContain('--accept inlet');
    expect(readdirSync(join(dir, 'out'))).toEqual(['import-report.json']);
    expect(existsSync(answers)).toBe(false);

    expect(await run([...options({ answers }), '--accept', 'inlet'])).toBe(0);
    expect(readdirSync(join(dir, 'out')).sort()).toEqual(['import-report.json', 'valve-catalog.json', 'valve.json']);
    const report = JSON.parse(readFileSync(join(dir, 'out', 'import-report.json'), 'utf8')) as Record<string, unknown>;
    expect(report).toMatchObject({ counts: { written: 1, refused: 0 }, source: { file: 'in.json' } });
    expect(report.notice).toContain('not tested on real manufacturer data');

    const before = readFileSync(join(dir, 'out', 'valve-catalog.json'), 'utf8');
    expect(await run(options({ answers }))).toBe(0);
    expect(readFileSync(join(dir, 'out', 'valve-catalog.json'), 'utf8')).toBe(before);
  });

  it.each(['licence', 'output-grant', 'definition-licence', 'package-version', 'profile'])('has no default for --%s', async (flag) => {
    expect(await run([...options({ [flag]: undefined }), '--accept', 'inlet'])).toBe(2);
    expect(stderr).toContain(`--${flag} is needed`);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('refuses an unknown option, and an output over an input', async () => {
    expect(await run([...options(), '--licens', 'x'])).toBe(2);
    expect(stderr).toContain('unknown option --licens');
    const text = readFileSync(join(dir, 'in.json'), 'utf8');
    writeFileSync(join(dir, 'valve.json'), readFileSync(reference('duct-valve'), 'utf8'));
    expect(await run([...options({ out: dir, definition: join(dir, 'valve.json') }), '--accept', 'inlet'])).toBe(2);
    expect(stderr).toContain('would overwrite');
    expect(readFileSync(join(dir, 'in.json'), 'utf8')).toBe(text);
    expect(readdirSync(dir).sort()).toEqual(['in.json', 'valve.json']);
  });

  it('reserves the answers path even when no reading has been accepted', async () => {
    const answers = join(dir, 'out', 'import-report.json');
    expect(await run(options({ answers }))).toBe(2);
    expect(stderr).toContain('different output paths');
    expect(existsSync(answers)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('never overwrites answers revealed by creating the output directory', async () => {
    const out = join(dir, 'new');
    const saved = join(dir, 'answers.json');
    writeFileSync(saved, 'unread answers');
    expect(await run([...options({ out, answers: `${out}/../answers.json` }), '--accept', 'inlet'])).toBe(2);
    expect(stderr).toContain('--answers');
    expect(readFileSync(saved, 'utf8')).toBe('unread answers');
    expect(readdirSync(out)).toEqual([]);
  });

  it('protects a previous package named like the refusal report', async () => {
    expect(await run([...options(), '--accept', 'inlet'])).toBe(0);
    const definition = join(dir, 'out', 'valve.json');
    const maker = JSON.parse(readFileSync(definition, 'utf8'));
    maker.tables.products.catalog = 'muster.example/air/import-report';
    writeFileSync(definition, JSON.stringify(maker));
    const retained = join(dir, 'out', 'import-report.json');
    writeFileSync(retained, 'previous catalogue');
    expect(await run(options({
      definition, id: undefined, uri: undefined, namespace: undefined, 'definition-licence': undefined,
    }))).toBe(2);
    expect(stderr).toContain('would overwrite');
    expect(readFileSync(retained, 'utf8')).toBe('previous catalogue');
  });

  it('checks all output aliases before replacing any file', async () => {
    const out = join(dir, 'out');
    mkdirSync(out);
    const pack = join(out, 'valve-catalog.json');
    writeFileSync(pack, 'previous catalogue');
    linkSync(pack, join(out, 'import-report.json'));
    expect(await run([...options(), '--accept', 'inlet'])).toBe(2);
    expect(stderr).toContain('different output paths');
    expect(existsSync(join(out, 'valve.json'))).toBe(false);
    expect(readFileSync(pack, 'utf8')).toBe('previous catalogue');
  });

  it.skipIf(process.platform === 'win32')('refuses a report symlink and names the completed files', async () => {
    const out = join(dir, 'out');
    mkdirSync(out);
    const other = join(dir, 'other.json');
    writeFileSync(other, 'unrelated');
    symlinkSync(other, join(out, 'import-report.json'));
    expect(await run([...options(), '--accept', 'inlet'])).toBe(2);
    expect(readFileSync(other, 'utf8')).toBe('unrelated');
    expect(stderr).toContain('not a regular file');
    expect(stderr).toMatch(/Written before that: .*valve\.json, .*valve-catalog\.json/);
    expect(readdirSync(out).sort()).toEqual(['import-report.json', 'valve-catalog.json', 'valve.json']);
  });

  it('refuses a catalogue over 100 MiB or nested deeper than 32 levels, before anything is written', async () => {
    writeFileSync(join(dir, 'in.json'), `${'['.repeat(33)}${']'.repeat(33)}`);
    expect(await run(options())).toBe(2);
    expect(stderr).toContain('nested deeper than 32 levels');
    truncateSync(join(dir, 'in.json'), 100 * 1024 * 1024 + 1);
    expect(await run(options())).toBe(2);
    expect(stderr).toContain('larger than 104857600 bytes');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('says that a package of an earlier import is still there when every row is refused', async () => {
    expect(await run([...options(), '--accept', 'inlet'])).toBe(0);
    expect(stdout).not.toContain('earlier import');
    expect(await run(options())).toBe(1);
    expect(stdout).toContain('valve-catalog.json is of an earlier import and was not changed');
  });

  it('prints the report as JSON and says in the help what was not tested', async () => {
    expect(await run([...options({ out: undefined }), '--accept', 'inlet', '--json'])).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      format: 'ifc-lite-etim-import-report/0', packages: [{ rows: 1 }],
      counts: { written: 0, refused: 0 }, rows: [{ written: false }],
    });
    stdout = '';
    await paramCommand(['--help']);
    expect(stdout).toContain('not tested on real manufacturer data');
    expect(takesOut('param', ['import-etim'])).toBe(true);
  });

  it('writes what batch reads', async () => {
    expect(await run([...options(), '--accept', 'inlet'])).toBe(0);
    await paramCommand(['batch', join(dir, 'out', 'valve.json'), '--package', join(dir, 'out', 'valve-catalog.json'), '--out', join(dir, 'valves.ifcx')]);
    expect(process.exitCode).toBe(0);
    expect(stdout).toContain('1 of 1 rows of muster.example/air/valve@');
  });

  it('writes nothing to the terminal that it would act on, from the catalogue or the definition', async () => {
    const clean = (out: string) => { expect(out).not.toMatch(/(?!\n)\p{Cc}/u); return out; };
    // JSON says the same value with an escape.
    writeFileSync(join(dir, 'in.json'), JSON.stringify(catalogue([product('duct-valve', 'V\u009b31m', 1)])));
    expect(await run([...options({ out: undefined }), '--accept', 'inlet', '--json'])).toBe(0);
    expect(JSON.parse(clean(stdout))).toMatchObject({ rows: [{ article: 'V\u009b31m' }] });

    const definition = join(dir, 'valve.json');
    const value = JSON.parse(readFileSync(reference('duct-valve'), 'utf8')) as { inputs: object };
    Object.assign(value.inputs, { 'i\u001b[31m': 1 });
    writeFileSync(definition, JSON.stringify(value));
    expect(await run(options({ definition }))).toBe(2);
    expect(clean(stderr)).toContain('i\\u001b[31m');
  });
});
