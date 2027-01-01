/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16107: `model_simplify` wrote the elements of a model far from the origin to the wrong place. Real engine. */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { farModel, isReplaced, largestGap, stepVertices, wallId, type FarProject } from '../../../export/src/__fixtures__/far-model.js';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { meshTransformTools } from './transform-mesh.js';

const available = existsSync(new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
if (!available) console.warn('simplify-far tests need the engine: pnpm build:wasm');

let dir: string;
beforeEach(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'mcp-simplify-far-'))); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it.skipIf(!available).each<[string, FarProject]>([
  ['moved by the engine', { site: [2_600_000, 1_200_000, 400], unit: 0.001, walls: [[0, 0, 0], [10, 0, 0], [0, 10, 3]] }],
  ['moved by the JS side', { site: [0, 0, 0], walls: [[20_000, 20, 30], [0, 20, 30], [10, 20, 30], [20, 20, 30]] }],
])('#16107 model_simplify keeps elements in place in a model %s', async (_name, project) => {
  const source = farModel([project]);
  const model = await loadIfcModelFromBytes(source, 'far.ifc', 'far');
  const ctx: ToolContext = {
    registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS,
    log: SILENT_LOGGER, signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [dir] },
  };
  ctx.registry.add(model);
  try {
    const output = join(dir, 'light.ifc');
    const tool = meshTransformTools.find((t) => t.name === 'model_simplify')!;
    await tool.handler({ model_id: 'far', file_path: output, express_ids: [wallId(0, 0)] }, ctx);
    const written = await readFile(output);
    project.walls.forEach((_, w) => {
      const id = wallId(0, w);
      expect(isReplaced(written, id), `#${id} replaced`).toBe(w === 0);
      expect(largestGap(stepVertices(written, id, project.unit), stepVertices(source, id, project.unit)), `#${id} moved (m)`).toBeLessThan(1e-4);
    });
  } finally {
    model.backend.dispose();
  }
});
