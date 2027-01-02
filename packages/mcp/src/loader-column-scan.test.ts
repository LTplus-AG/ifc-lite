/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The MCP server reads a large file's records as number columns from the WASM engine.
 * The model and the warnings are those of the parser's own tokenizer, which
 * reads small files, files the columns refuse, and every file when the engine
 * does not start. Skipped when the WASM runtime is not built.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIfcModelFromBytes } from './loader.js';

const COLUMN_SCAN_MIN_BYTES = 2 * 1024 * 1024;

const engine = vi.hoisted(() => ({ starts: true }));
vi.mock('@ifc-lite/wasm', async (original) => {
  const real = await original<typeof import('@ifc-lite/wasm')>();
  return { ...real, initSync: (...input: Parameters<typeof real.initSync>) => {
    if (!engine.starts) throw new Error('no WebAssembly here');
    return real.initSync(...input);
  } };
});

const require = createRequire(import.meta.url);
const WASM_BUILT = ['@ifc-lite/wasm', '@ifc-lite/wasm/ifc-lite_bg.wasm'].every((id) => {
  try { return existsSync(require.resolve(id)); } catch { return false; }
});

const gid = (n: number) => String(n).padStart(22, '0');
/** Walls with falling ids, so that file order and id order differ. */
function model(bytes: number, damage = ''): Uint8Array {
  const walls: string[] = [];
  const count = Math.ceil(bytes / 40_000);
  for (let id = count + 10; id > 10; id--) walls.push(`#${id}=IFCWALL('${gid(id)}',$,'W${id}','${'x'.repeat(39_950)}',$,$,$,$,$);`);
  return new TextEncoder().encode([
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('a','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    `#1=IFCPROJECT('${gid(1)}',$,'P',$,$,$,$,$,#3);`, '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#3=IFCUNITASSIGNMENT((#2));',
    ...walls, `#5=IFCWALL('${gid(5)}',$,'last',$,$,$,$,$,$)${damage ? '' : ';'}`, 'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n'));
}
const facts = (store: IfcDataStore) => ({
  byId: [...store.entityIndex.byId.entries()], byType: [...store.entityIndex.byType], table: [...store.entities.expressId],
  names: [...store.entities.expressId].map((id) => store.entities.getName(id)), count: store.entityCount, size: store.fileSize,
});
async function byTokenizer(bytes: Uint8Array) {
  const store = await new IfcParser().parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
  return { ...facts(store), size: bytes.byteLength };
}
async function engineSpies() {
  const { IfcAPI } = await import('@ifc-lite/wasm');
  return { scan: vi.spyOn(IfcAPI.prototype, 'scanEntityIndexShard'), free: vi.spyOn(IfcAPI.prototype, 'free') };
}
function output(): string[] {
  const lines: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((chunk) => {
      const text = String(chunk);
      if (!/^\(node:\d+\) ExperimentalWarning:/.test(text)) lines.push(text);
      return true;
    });
  }
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
  engine.starts = true;
});

describe.skipIf(!WASM_BUILT)('the MCP server reads a large file through the column scan', () => {
  it('gives the tokenizer\'s model, in file order, and frees the engine', async () => {
    const { scan, free } = await engineSpies();
    const lines = output();
    const bytes = model(COLUMN_SCAN_MIN_BYTES);
    const { store, scanWarnings } = await loadIfcModelFromBytes(bytes, 'large.ifc');
    expect(scanWarnings).toBeUndefined();
    expect(scan).toHaveBeenCalled();
    expect(free).toHaveBeenCalledTimes(1);
    expect(facts(store)).toEqual(await byTokenizer(bytes));
    expect(store.entityIndex.byType.get('IFCWALL')?.at(-1)).toBe(5);
    expect(lines).toEqual([]);
  });

  it('does not start the engine for a small file', async () => {
    const { scan } = await engineSpies();
    await loadIfcModelFromBytes(model(4000), 'small.ifc');
    expect(scan).not.toHaveBeenCalled();
  });

  it('carries one warning, as before, about a record the scan drops', async () => {
    const { scan, free } = await engineSpies();
    const lines = output();
    const bytes = model(COLUMN_SCAN_MIN_BYTES, 'no semicolon');
    const { store, scanWarnings } = await loadIfcModelFromBytes(bytes, 'short.ifc');
    expect(scan).toHaveBeenCalled();
    expect(free).toHaveBeenCalledTimes(1);
    expect(scanWarnings).toEqual([expect.stringMatching(/^scan: dropped a record with no terminating ';'/)]);
    expect(lines).toEqual([]);
    expect(facts(store)).toEqual(await byTokenizer(bytes));
  });

  it('reads the file without the engine when that does not start', async () => {
    engine.starts = false;
    const { scan } = await engineSpies();
    const lines = output();
    const bytes = model(COLUMN_SCAN_MIN_BYTES);
    expect(facts((await loadIfcModelFromBytes(bytes, 'large.ifc')).store)).toEqual(await byTokenizer(bytes));
    expect(scan).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });
});
