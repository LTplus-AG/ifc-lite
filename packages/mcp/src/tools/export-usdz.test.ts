/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readUsdzArchive } from '@ifc-lite/export';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { loadIfcModel } from '../loader.js';
import { validateInput } from '../validate.js';
import { exportTools } from './export.js';

const wasm = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const wall = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));

let root: string;
let ctx: ToolContext;

beforeAll(async () => {
  if (!existsSync(wasm)) return;
  const runtime = await import('@ifc-lite/wasm');
  runtime.initSync({ module: readFileSync(wasm) });
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-usdz-')));
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [root] },
  };
});

afterEach(async () => {
  for (const model of ctx.registry.list()) model.backend.dispose();
  await rm(root, { recursive: true, force: true });
});

describe('MCP export_usdz tool', () => {
  it('validates input schema and rejects invalid options cleanly', () => {
    const usdzTool = exportTools.find((t) => t.name === 'export_usdz')!;
    expect(usdzTool).toBeDefined();

    expect(validateInput(usdzTool.inputSchema, { file_path: 'out.usdz', units: 'centimeters', up_axis: 'Y' }).valid).toBe(true);
    expect(validateInput(usdzTool.inputSchema, { file_path: 'out.usdz', units: 'feet' }).valid).toBe(false);
    expect(validateInput(usdzTool.inputSchema, { file_path: 'out.usdz', up_axis: 'X' }).valid).toBe(false);
  });

  it.skipIf(!existsSync(wasm))('exports a phone-ready 64-byte-aligned USDZ archive', async () => {
    ctx.registry.add(await loadIfcModel(wall));
    const tool = exportTools.find((t) => t.name === 'export_usdz')!;
    const filePath = join(root, 'wall.usdz');
    const res = await tool.handler({ file_path: filePath, units: 'centimeters', up_axis: 'Y' }, ctx);

    const bytes = new Uint8Array(await readFile(filePath));
    expect(res.structuredContent).toMatchObject({
      filePath,
      bytes: bytes.byteLength,
      units: 'centimeters',
      metersPerUnit: 0.01,
      upAxis: 'Y',
    });

    const { report } = readUsdzArchive(bytes);
    expect(report.valid).toBe(true);
    expect(report.upAxis).toBe('Y');
    expect(report.metersPerUnit).toBe(0.01);
    expect(report.entries.every((e) => e.aligned64 && e.compressionMethod === 0)).toBe(true);
  });
});
