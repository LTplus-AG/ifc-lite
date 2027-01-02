/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type GeometryResult } from '@ifc-lite/geometry';
import { clashCommand } from './clash.js';

const BASE_STEP = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);",
  "#10=IFCWALL('0Wall0000000000000000a',$,'Wall A',$,$,$,$,$,$);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('clashCommand unread/unreadable handling', () => {
  it('exits 2 on unreadable ambiguous STEP input without meshing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-clash-bad-'));
    dirs.push(dir);
    const file = join(dir, 'bad.ifc');
    writeFileSync(file, BASE_STEP.replace('DATA;', 'DATA;\n/*\0*/'));

    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((c) => { chunks.push(String(c)); return true; });
    const processSpy = vi.spyOn(GeometryProcessor.prototype, 'process');

    await clashCommand([file, '--json']);
    expect(process.exitCode).toBe(2);
    expect(JSON.parse(chunks.join('')).error).toContain('NOT EVALUATED');
    expect(processSpy).not.toHaveBeenCalled();
  });

  it('runs clash detection gently on unread records, attaches notEvaluated, and exits 2 when 0 clashes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-clash-unread-'));
    dirs.push(dir);
    const file = join(dir, 'unread.ifc');
    writeFileSync(file, BASE_STEP.replace('DATA;', "DATA;\n#999999999999=IFCDOOR('0Door0000000000000000a',$,'D',$,$,$,$,$,$);"));

    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'process').mockResolvedValue({
      meshes: [{
        expressId: 10,
        ifcType: 'IfcWall',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [1, 1, 1, 1],
      }],
    } as unknown as GeometryResult);
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);

    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((c) => { chunks.push(String(c)); return true; });

    await clashCommand([file, '--json']);
    expect(process.exitCode).toBe(2);
    const parsed = JSON.parse(chunks.join(''));
    expect(parsed.summary.total).toBe(0);
    expect(parsed.notEvaluated).toEqual([expect.objectContaining({ expressId: 999999999999 })]);
  });
});
