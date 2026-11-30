/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export tools create the output file's missing parent directories instead of
 * failing with a raw ENOENT. The path is still validated against the allowed
 * roots first, so nothing is created outside them.
 */

import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ToolContext } from './context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from './context.js';
import { fullScope } from './auth/scope.js';
import { loadIfcModel } from './loader.js';
import { exportTools } from './tools/export.js';
import { writeTransformOutput } from './tools/transform-schema.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ0000000000000000',$,'Proj',$,$,$,$,$,$);
#72= IFCWALL('WALA0000000000000000',$,'Wall A',$,$,$,$,'tagA',$);
ENDSEC;
END-ISO-10303-21;
`;

let tmp: string;
let outside: string;
let ctx: ToolContext;

const run = (name: string, input: Record<string, unknown>) => {
  const tool = exportTools.find((t) => t.name === name);
  if (!tool) throw new Error(`${name} not registered`);
  return tool.handler(input, ctx);
};

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'mcp-export-dir-')));
  outside = await realpath(await mkdtemp(join(tmpdir(), 'mcp-export-outside-')));
  await writeFile(join(tmp, 'm.ifc'), MODEL);
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  ctx.registry.add(await loadIfcModel(join(tmp, 'm.ifc'), { modelId: 'm' }));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('export into a directory that does not exist yet', () => {
  it.each([
    ['export_ifc', 'a/b/out.ifc'],
    ['export_csv', 'c/out.csv'],
    ['export_json', 'd/e/out.json'],
  ])('%s creates the parent directories', async (name, rel) => {
    const filePath = join(tmp, rel);
    const result = await run(name, { file_path: filePath });
    expect(result.isError).toBeUndefined();
    expect((await readFile(filePath)).length).toBeGreaterThan(0);
  });

  it('still refuses a path outside the allowed roots and creates nothing there', async () => {
    const filePath = join(outside, 'new-dir', 'out.ifc');
    await expect(run('export_ifc', { file_path: filePath })).rejects.toThrow();
    await expect(stat(join(outside, 'new-dir'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('transform writer creates both the primary and the sidecar directory', async () => {
    const primary = join(tmp, 't', 'out.ifc');
    const sidecar = join(tmp, 'maps', 'deep', 'out.json');
    await writeTransformOutput(ctx, [], primary, new TextEncoder().encode('ifc'), {
      path: sidecar, argument: 'map_path', data: '{}',
    });
    expect(await readFile(primary, 'utf-8')).toBe('ifc');
    expect(await readFile(sidecar, 'utf-8')).toBe('{}');
  });
});
