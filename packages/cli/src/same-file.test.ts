// SPDX-License-Identifier: MPL-2.0
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isSameFile } from './same-file.js';

// Exercise folding and access failures on every CI host, including root on
// Linux. Only the lookups below vary. The actual candidate files stay absent.
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    mkdtempSync: vi.fn(fs.mkdtempSync),
    statSync(path: string, options: import('node:fs').StatOptions) {
      const folded = path.normalize('NFC').replace(/LONGFI~1\.IFC$/, 'Longfilename.ifc')
        .replace(/MODEL\.IFC$/, 'model.ifc').replace(/REPORT\.JSON$/, 'report.json');
      return fs.statSync(folded, options);
    },
  };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ifc-short-'));
  vi.mocked(mkdtempSync).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it.each(['EACCES', 'EPERM', 'EROFS'])('leaves unrelated Unicode names distinct when the probe fails with %s (#13789)', code => {
  vi.mocked(mkdtempSync).mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
  expect(isSameFile(join(dir, 'Gebäude.glb'), join(dir, 'Gebäude.lod1.json'))).toBe(false);
  expect(mkdtempSync).toHaveBeenCalledOnce();
});

it.each(['EACCES', 'EPERM'])('protects potential NTFS aliases when subdirectory creation fails with %s (#13789)', code => {
  const model = join(dir, 'Longfilename.ifc');
  const short = join(dir, 'LONGFI~1.IFC');
  for (const [a, b] of [[model, short], [short, model]] as const) {
    vi.mocked(mkdtempSync).mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
    expect(isSameFile(a, b)).toBe(true);
  }
  for (const [name, expected] of [['report', true], ['other.json', false]] as const) {
    vi.mocked(mkdtempSync).mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
    expect(isSameFile(join(dir, 'report.'), join(dir, name))).toBe(expected);
  }
  expect(readdirSync(dir)).toEqual([]);
});

it('keeps distinct DOS extensions separate on a volume generating short names (#13789)', () => {
  const model = join(dir, 'Longfilename.ifc');
  const map = join(dir, 'REPORT~1.MAP');
  expect(isSameFile(model, map)).toBe(false);
  expect(isSameFile(map, model)).toBe(false);
  expect(isSameFile(join(dir, 'Longfilename.ifcxml'), join(dir, 'LONGFI~2.IFC'))).toBe(true);
  expect(isSameFile(join(dir, 'foo~1.glb'), join(dir, 'foo~1.lod1.json'))).toBe(false);
  expect(isSameFile(join(dir, 'out~1.csv'), join(dir, 'out~2.csv'))).toBe(false);
});

it.each([
  ['model~202601.ifc', 'model~202602.ifc'],
  ['Longfilename.ifc', 'LONGFI~100.IFC'],
  ['Longfilename.ifc', 'LONGFI~0.IFC'],
  ['Longfilename.ifc', 'LONG F~1.IFC'],
  ['Longfilename.ifc', 'REPORT~1.IFC'],
  ['out$1~1.csv', 'out$1~2.csv'],
])('does not treat %s and %s as a possible DOS alias pair (#13789)', (first, second) => {
  const a = join(dir, first);
  const b = join(dir, second);
  expect(isSameFile(a, b)).toBe(false);
  expect(isSameFile(b, a)).toBe(false);
  expect(mkdtempSync).not.toHaveBeenCalled();
});

it('resolves an existing case variant without writing to its directory (#13789)', () => {
  const model = join(dir, 'model.ifc');
  writeFileSync(model, 'source');
  expect(isSameFile(model, join(dir, 'MODEL.IFC'))).toBe(true);
  expect(mkdtempSync).not.toHaveBeenCalled();
});

it('prevents pending case and Unicode collisions on a folding volume (#13789)', () => {
  expect(isSameFile(join(dir, 'report.json'), join(dir, 'REPORT.JSON'))).toBe(true);
  expect(isSameFile(join(dir, 'é.json'), join(dir, 'e\u0301.json'))).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});

it.each(['LONGFI~1.IFC', 'LONGFI~2.IFC'])('protects both output orders against generated %s (#13789)', name => {
  const model = join(dir, 'Longfilename.ifc');
  const map = join(dir, name);
  expect(isSameFile(model, map)).toBe(true);
  expect(isSameFile(map, model)).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});
