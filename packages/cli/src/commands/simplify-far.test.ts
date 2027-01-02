/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16107: `ifc-lite simplify` wrote the elements of a model far from the origin to the wrong place. Real engine. */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { farModel, isReplaced, largestGap, stepVertices, wallId, type FarProject } from '../../../export/src/__fixtures__/far-model.js';
import { simplifyCommand } from './simplify.js';

const available = existsSync(fileURLToPath(new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url)));
if (!available) console.warn('simplify-far tests need the engine: pnpm build:wasm');

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'ifc-lite-simplify-far-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

it.skipIf(!available).each<[string, FarProject]>([
  ['moved by the engine', { site: [2_600_000, 1_200_000, 400], unit: 0.001, walls: [[0, 0, 0], [10, 0, 0], [0, 10, 3]] }],
  ['moved by the JS side', { site: [0, 0, 0], walls: [[20_000, 20, 30], [0, 20, 30], [10, 20, 30], [20, 20, 30]] }],
])('#16107 simplify keeps elements in place in a model %s', async (_name, project) => {
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const input = join(dir, 'far.ifc');
  const output = join(dir, 'light.ifc');
  const source = farModel([project]);
  await writeFile(input, source);
  await simplifyCommand([input, '--out', output, '--ids', String(wallId(0, 0))]);
  const written = await readFile(output);
  project.walls.forEach((_, w) => {
    const id = wallId(0, w);
    expect(isReplaced(written, id), `#${id} replaced`).toBe(w === 0);
    expect(largestGap(stepVertices(written, id, project.unit), stepVertices(source, id, project.unit)), `#${id} moved (m)`).toBeLessThan(1e-4);
  });
});
