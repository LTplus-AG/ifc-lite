/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseRadianceBundle } from '@ifc-lite/export';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { loadIfcModel } from '../loader.js';
import { validateInput } from '../validate.js';
import { exportTools } from './export.js';

const wasm = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const building = fileURLToPath(
  new URL('../../../../apps/viewer/public/samples/building-architecture.ifc', import.meta.url),
);

let root: string;
let ctx: ToolContext;

beforeAll(async () => {
  if (!existsSync(wasm)) return;
  const runtime = await import('@ifc-lite/wasm');
  runtime.initSync({ module: readFileSync(wasm) });
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-radiance-')));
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

describe('MCP export_radiance tool', () => {
  it('validates input schema and rejects bad options cleanly', () => {
    const radTool = exportTools.find((t) => t.name === 'export_radiance')!;
    expect(radTool).toBeDefined();

    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', sky_type: 'cie-clear' }).valid).toBe(true);
    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', sky_type: 'bad-sky' }).valid).toBe(false);
    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', sky_type: 'cie-intermediate' }).valid).toBe(false);
    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', turbidity: 9 }).valid).toBe(false);
    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', horizontal_illuminance: 0 }).valid).toBe(false);
    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', sky_type: 'uniform', horizontal_illuminance: 10000 }).valid).toBe(true);
    expect(validateInput(radTool.inputSchema, { file_path: 'out.zip', latitude: 120 }).valid).toBe(false);
  });

  it.skipIf(!existsSync(wasm))('exports a Radiance daylight ZIP bundle and validates contents on reopen', async () => {
    ctx.registry.add(await loadIfcModel(building));
    const tool = exportTools.find((t) => t.name === 'export_radiance')!;
    const filePath = join(root, 'daylight.zip');
    const res = await tool.handler(
      {
        file_path: filePath,
        latitude: 47.3769,
        longitude: 8.5417,
        date: '2026-06-21T12:00:00Z',
        grid_spacing: 1.0,
      },
      ctx,
    );

    const bytes = new Uint8Array(await readFile(filePath));
    expect(res.structuredContent).toMatchObject({ filePath, bytes: bytes.byteLength });
    const parsed = parseRadianceBundle(bytes);
    expect(parsed.materials.length).toBeGreaterThan(0);
    expect(Object.keys(parsed.grids).length).toBeGreaterThan(0);
  });
});
