/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packaged } from '../../test/param/package.js';
import { takesOut } from '../out-flag-commands.js';
import { batchCommand } from './param-batch.js';
import { paramCommand } from './param.js';

describe('ifc-lite param batch (LTplus-AG/ifcx-param#94)', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  const at = (name: string) => join(dir, name);
  const write = (name: string, value: unknown) => writeFileSync(at(name), JSON.stringify(value));
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'param-batch-'));
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => { stdout += String(text); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => { stderr += String(text); return true; });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(dir, { recursive: true, force: true });
  });
  /** Writes the two files that the command reads. */
  const given = (articles: string[], change: (files: ReturnType<typeof packaged> & { rows: Record<string, Record<string, unknown>> }) => void = () => undefined) => {
    const files = packaged('duct-valve', articles);
    change({ ...files, rows: files.package.rows as Record<string, Record<string, unknown>> });
    write('valve.json', files.definition);
    write('valve-catalog.json', files.package);
  };
  const run = async (...args: string[]) => {
    await paramCommand(['batch', at('valve.json'), '--package', at('valve-catalog.json'), ...args]);
    return process.exitCode;
  };

  it('writes the rows as one file, and refuses another file name or an unknown row', async () => {
    given(['V-180', 'V-181']);
    const [out, report] = [at('valves.ifcx'), at('report.json')];
    expect(await run('--rows', 'X', '--out', out)).toBe(2);
    expect(stderr).toContain('has no row "X"');
    expect(await run('--out', at('valves.json'))).toBe(2);
    expect(existsSync(out)).toBe(false);

    expect(await run('--rows', 'V_180', '--out', out, '--report', report)).toBe(0);
    expect(stdout).toContain('1 of 1 rows of example.org/ventilation/duct-valve@');
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [] });
    expect(JSON.parse(readFileSync(report, 'utf8'))).toMatchObject({ counts: { written: 1, refused: 0 } });
    expect(takesOut('param', ['batch'])).toBe(true);

    // A second file of an earlier, larger run is named and left alone.
    writeFileSync(at('valves.part2.ifcx'), 'old');
    expect(await run('--out', out)).toBe(0);
    expect(stdout).toContain('valves.part2.ifcx is of an earlier run and was not changed');
    expect(readFileSync(at('valves.part2.ifcx'), 'utf8')).toBe('old');
  });

  it('reports written: false and counts.written: 0 when --out is omitted', async () => {
    given(['V-180', 'V-181']);
    expect(await run('--json')).toBe(0);
    const json = JSON.parse(stdout) as { counts: { written: number; refused: number }; rows: { written: boolean; problems: unknown[] }[]; parts: { file?: string }[] };
    expect(json.counts).toEqual({ written: 0, refused: 0 });
    expect(json.rows.every((r) => r.written === false && r.problems.length === 0)).toBe(true);
    expect(json.parts.every((p) => p.file === undefined)).toBe(true);

    stdout = '';
    expect(await run()).toBe(0);
    expect(stdout).toContain('2 of 2 rows of example.org/ventilation/duct-valve@');
    expect(stdout).toContain('Nothing was written. Give --out FILE to write the products');
    expect(stdout).not.toContain('refused:');
  });

  it('refuses an unknown, empty, repeated or missing option', async () => {
    given(['A']);
    for (const [args, message] of [[['--row', 'A'], 'unknown option --row'], [['--out'], '--out needs a value'], [['--out', 'a.ifcx', '--out', 'b.ifcx'], '--out is given twice'], [['more.json'], 'there are 2']] as [string[], string][]) {
      stderr = '';
      expect(await run(...args)).toBe(2);
      expect(stderr).toContain(message);
    }
    await paramCommand(['batch', at('valve.json')]);
    expect(stderr).toContain('--package is needed');
  });

  it.each([',', 'A,', 'A, ,B', ',B'])('refuses an empty row ID in %s without writing a catalogue', async rows => {
    given(['A', 'B']);
    expect(await run('--rows', rows, '--out', at('out.ifcx'))).toBe(2);
    expect(stderr).toContain('empty ID');
    expect(existsSync(at('out.ifcx'))).toBe(false);
  });

  it('rejects a second part linked to the original first part and preserves the completed write', async () => {
    given(['A', 'B']);
    const [out, next] = [at('valves.ifcx'), at('valves.part2.ifcx')];
    writeFileSync(out, 'previous');
    linkSync(out, next);
    const args = [at('valve.json'), '--package', at('valve-catalog.json'), '--out', out];
    await expect(batchCommand(args, { maxPoints: 1 })).rejects.toThrow(/same output file[^]*Written before that: .*valves.ifcx/);
    expect(readFileSync(next, 'utf8')).toBe('previous');
    expect(JSON.parse(readFileSync(out, 'utf8'))).toHaveProperty('data');
  });

  it('does not write a report over a retained part from an earlier run', async () => {
    given(['A']);
    const stale = at('valves.part2.ifcx');
    writeFileSync(stale, 'previous');
    expect(await run('--out', at('valves.ifcx'), '--report', stale)).toBe(2);
    expect(stderr).toContain('different output paths');
    expect(readFileSync(stale, 'utf8')).toBe('previous');
  });

  it('protects later retained parts including gaps and aliases, without treating them as writes', async () => {
    given(['A']);
    const out = at('valves.ifcx');
    const second = at('valves.part2.ifcx');
    const third = at('valves.part3.ifcx');
    linkSync(at('valve-catalog.json'), second);
    writeFileSync(third, 'previous part 3');
    expect(await run('--out', out, '--report', third)).toBe(2);
    expect(readFileSync(third, 'utf8')).toBe('previous part 3');
    expect(existsSync(out)).toBe(false);
    expect(await run('--out', out)).toBe(0);
    rmSync(second);
    linkSync(third, at('report.json'));
    expect(await run('--out', out, '--report', at('report.json'))).toBe(2);
    expect(readFileSync(third, 'utf8')).toBe('previous part 3');
  });

  it.skipIf(process.platform === 'win32')('follows symlinks before .. when protecting retained parts', async () => {
    given(['A']);
    mkdirSync(at('other/sub'), { recursive: true });
    symlinkSync(at('other/sub'), at('link'));
    const out = `${at('link')}/../valves.ifcx`;
    const third = at('other/valves.part3.ifcx');
    writeFileSync(third, 'previous');
    expect(await run('--out', out, '--report', third)).toBe(2);
    expect(stderr).toContain('different output paths');
    expect(readFileSync(third, 'utf8')).toBe('previous');
    expect(existsSync(at('other/valves.ifcx'))).toBe(false);
    expect(await run('--out', out)).toBe(0);
    expect(existsSync(at('other/valves.ifcx'))).toBe(true);
  });

  it('reports a missing output directory as an input error and preserves the report', async () => {
    given(['A']);
    const report = at('report.json');
    writeFileSync(report, 'previous');
    expect(await run('--out', at('missing/valves.ifcx'), '--report', report)).toBe(2);
    expect(stderr).toContain('missing');
    expect(readFileSync(report, 'utf8')).toBe('previous');
  });

  it('names completed parts when the report cannot be installed', async () => {
    given(['A']);
    mkdirSync(at('report'));
    expect(await run('--out', at('valves.ifcx'), '--report', at('report'))).toBe(2);
    expect(stderr).toMatch(/report[^]*Written before that: .*valves.ifcx/);
    expect(JSON.parse(readFileSync(at('valves.ifcx'), 'utf8'))).toHaveProperty('data');
  });

  it('writes nothing to the terminal that it would act on', async () => {
    const clean = (out: string) => { expect(out).not.toMatch(/(?!\n)\p{Cc}/u); return out; };
    given(['V-180'], ({ definition, rows }) => {
      Object.assign((definition.checks as Record<string, object>).connectionsInside!, { message: { de: 'x', en: 'too\u001b[31m wide\nand\u009b2J more' } });
      rows.V_180!.dn1 = { q: '250', u: 'mm' };
    });
    await run('--out', at('v\u001b[31m.ifcx'));
    expect(clean(stdout)).toContain('V_180 warning: the check connectionsInside fails: too\\u001b[31m wide\\u000aand\\u009b2J more\n');
    given(['V-180'], (files) => Object.assign(files.package.columns as object, { 'c\u001b[31m': { role: 'property', type: 'path', property: 'example.muster::prop::C' } }));
    await run();
    expect(clean(stderr)).toContain('c\\u001b[31m');
    await paramCommand(['a\u001b[31m']);
    expect(clean(stderr)).toContain('unknown action a\\u001b[31m');
  });

  it('shows the warnings of a row, and does not write a later part over an input', async () => {
    given(['A', 'B'], ({ rows }) => { rows.A!.dn1 = { q: '250', u: 'mm' }; });
    const [pack, out] = [at('valve-catalog.json'), at('valves.ifcx')];
    const args = [at('valve.json'), '--package', pack, '--out', out];
    expect(await batchCommand(args)).toBe(0);
    expect(stdout).toContain('A warning: the check connectionsInside fails');

    rmSync(out);
    linkSync(pack, at('valves.part2.ifcx'));
    const before = readFileSync(pack, 'utf8');
    await expect(batchCommand(args, { maxPoints: 1 })).rejects.toThrow(/would overwrite[^]*Written before that: .*valves\.ifcx/);
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(pack, 'utf8')).toBe(before);
  });
});
