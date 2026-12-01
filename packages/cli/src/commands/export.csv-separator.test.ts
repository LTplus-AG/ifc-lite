/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite export --format csv --separator <sep>` must write a file an
 * independent CSV parser can split. A shell hands `--separator '\t'` over as
 * backslash + `t`, which used to become the file's two-character "delimiter":
 * Python's `csv.reader(f, delimiter='\t')` then saw ONE column per row. A
 * separator that is not a single character, or that is a quote or a line
 * break, is refused instead of producing a file nothing can read.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { exportCommand } from './export.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_IFC = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');

class ProcessExited extends Error {}

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function run(args: string[]): Promise<{ out: string | null; stderr: string; exited: boolean }> {
  const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-csv-separator-'));
  dirs.push(dir);
  const out = join(dir, 'out.csv');
  let stderr = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation((() => { throw new ProcessExited(); }) as never);
  try {
    await exportCommand([SAMPLE_IFC, ...(args.includes('--format') ? [] : ['--format', 'csv']), '--type', 'IfcWall', ...args, '--out', out]);
  } catch (e) {
    if (!(e instanceof ProcessExited)) throw e;
    return { out: existsSync(out) ? readFileSync(out, 'utf8') : null, stderr, exited: true };
  }
  return { out: readFileSync(out, 'utf8'), stderr, exited: false };
}

// `--columns Name` goes through bim.export.csv(); a Pset path goes through the
// CLI's own writer. Both read `--separator`.
const COLUMN_PATHS = [
  ['native columns', 'Name,GlobalId'],
  ['custom columns', 'Name,Pset_WallCommon.IsExternal'],
] as const;

describe.each(COLUMN_PATHS)('export --format csv --separator, %s', (_label, columns) => {
  it('reads backslash-t as a TAB, so a TSV has one tab between the cells', async () => {
    const { out } = await run(['--columns', columns, '--separator', '\\t']);
    const header = out!.split('\n')[0];
    expect(header.split('\t')).toHaveLength(2);
    expect(header).not.toContain('\\');
  });

  it('keeps a real tab character and a semicolon as given', async () => {
    for (const sep of ['\t', ';']) {
      const { out } = await run(['--columns', columns, '--separator', sep]);
      expect(out!.split('\n')[0].split(sep)).toHaveLength(2);
    }
  });

  it.each([['""', ''], ['multi-character', '||'], ['a quote', '"'], ['a newline', '\n']])(
    'refuses %s as a separator instead of writing an unreadable file',
    async (_name, sep) => {
      const { out, stderr, exited } = await run(['--columns', columns, '--separator', sep]);
      expect(exited).toBe(true);
      expect(out).toBeNull();
      expect(stderr).toMatch(/Invalid CSV separator/);
    },
  );
});

it('a format that has no separator still ignores the flag', async () => {
  const { out, exited } = await run(['--format', 'json', '--separator', '||']);
  expect(exited).toBe(false);
  expect(Array.isArray(JSON.parse(out!))).toBe(true);
});
