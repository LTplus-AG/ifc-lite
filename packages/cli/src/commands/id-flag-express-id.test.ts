/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `--id` names a STEP express ID. `parseInt` read the leading digits of any
 * string, so a GlobalId ("3WALL...") or a typo ("20x") named whichever entity
 * had that number: props printed the wrong entity, mutate rewrote it,
 * anonymize exported it, all exit 0.
 */

import { mkdtemp, readFile, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { propsCommand } from './props.js';
import { mutateCommand } from './mutate.js';
import { anonymizeCommand } from './anonymize.js';

const WALL_GUID = '3WALL000000000000000X';
// #3 is a decoy: the entity a GlobalId starting with "3" used to resolve to.
const MODEL = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('m','2024',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('1PROJ000000000000000X',$,'Project',$,$,$,$,$,$);",
  "#3=IFCBUILDINGSTOREY('3STOR000000000000000X',$,'Decoy',$,$,$,$,$,.ELEMENT.,$);",
  `#20=IFCWALL('${WALL_GUID}',$,'Wall',$,$,$,$,$,$);`,
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

class ProcessExited extends Error {}

async function run(
  fn: (a: string[]) => Promise<void>,
  args: string[],
): Promise<{ stderr: string; stdout: string; exited: boolean }> {
  let stderr = '';
  let stdout = '';
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(((c: string | Uint8Array) => {
    stderr += String(c);
    return true;
  }) as never);
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(((c: string | Uint8Array) => {
    stdout += String(c);
    return true;
  }) as never);
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new ProcessExited();
  }) as never);
  try {
    await fn(args);
    return { stderr, stdout, exited: false };
  } catch (e) {
    if (e instanceof ProcessExited) return { stderr, stdout, exited: true };
    throw e;
  } finally {
    err.mockRestore();
    out.mockRestore();
    exit.mockRestore();
  }
}

async function exists(p: string): Promise<boolean> {
  return access(p).then(() => true, () => false);
}

async function fixture(): Promise<{ dir: string; src: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-id-flag-'));
  const src = join(dir, 'm.ifc');
  await writeFile(src, MODEL, 'latin1');
  return { dir, src };
}

afterEach(() => vi.restoreAllMocks());

describe.each([WALL_GUID, '20x', '2 0'])('--id %s is not an express ID', (bad) => {
  it('props refuses instead of printing a different entity', async () => {
    const { src } = await fixture();
    const r = await run(propsCommand, [src, '--id', bad]);
    expect(r.exited).toBe(true);
    expect(r.stderr).toContain('--id must be an express ID');
    expect(r.stdout).toBe('');
  });

  it('mutate refuses and writes nothing', async () => {
    const { dir, src } = await fixture();
    const out = join(dir, 'out.ifc');
    const r = await run(mutateCommand, [src, '--id', bad, '--set', 'Name=X', '--out', out]);
    expect(r.exited).toBe(true);
    expect(r.stderr).toContain('--id must be an express ID');
    expect(await exists(out)).toBe(false);
  });

  it('anonymize refuses and writes nothing', async () => {
    const { dir, src } = await fixture();
    const out = join(dir, 'anon.ifc');
    const r = await run(anonymizeCommand, [src, '--id', bad, '--out', out]);
    expect(r.exited).toBe(true);
    expect(r.stderr).toContain('--id: entity not found');
    expect(await exists(out)).toBe(false);
  });
});

describe.each(['20', '#20'])('--id %s (a real express ID) still works', (good) => {
  it('props prints that entity', async () => {
    const { src } = await fixture();
    const r = await run(propsCommand, [src, '--id', good]);
    expect(r.exited).toBe(false);
    expect(JSON.parse(r.stdout).globalId).toBe(WALL_GUID);
  });

  it('mutate rewrites that entity only', async () => {
    const { dir, src } = await fixture();
    const out = join(dir, 'out.ifc');
    const r = await run(mutateCommand, [src, '--id', good, '--set', 'Name=Renamed', '--out', out]);
    expect(r.exited).toBe(false);
    const text = await readFile(out, 'latin1');
    expect(text).toContain("'Renamed'");
    expect(text).toContain("'Decoy'");
  });

  it('anonymize exports it', async () => {
    const { dir, src } = await fixture();
    const out = join(dir, 'anon.ifc');
    const r = await run(anonymizeCommand, [src, '--id', good, '--out', out]);
    expect(r.exited).toBe(false);
    expect(await exists(out)).toBe(true);
  });
});
