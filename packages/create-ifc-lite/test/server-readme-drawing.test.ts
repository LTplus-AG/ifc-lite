/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing example in the Docker server starter's README, run word for word:
 * it has to draw every element once, in its place, and nothing else (#16103).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { afterAll, expect, it, vi } from 'vitest';
import { makeHall } from './support/hall.js';
import { ALL_IN_PLACE, ElementBoxes, compareWithPlaces } from './support/places.js';

vi.mock('../src/utils/config-fixers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/config-fixers.js')>();
  return { ...actual, getPinnedPackageVersion: () => '1.0.0-test' };
});

import { createServerTemplate } from '../src/templates/server.js';

// Inside this package, so that the example's imports find the installed libraries.
const dir = mkdtempSync(join(import.meta.dirname, '..', 'tmpclaude-starter-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The same mesh as the server sends it. */
const asSent = (m: MeshData) => ({
  express_id: m.expressId, ifc_type: m.ifcType, geometry_class: m.geometryClass, origin: m.origin,
  positions: m.positions, normals: m.normals, indices: m.indices, color: m.color,
});

it('the README example draws every part in its place, and nothing else', async () => {
  createServerTemplate(dir, 'demo-server');
  const blocks = [...readFileSync(join(dir, 'README.md'), 'utf8').matchAll(/```typescript\n(.*?)```/gs)].map((m) => m[1]);
  // @source-text-assertion-ok finds the example in the scaffolder's emitted README in order to run it
  const lines = blocks.find((block) => block.includes('parseParquetStream('))!.split('\n');
  // @source-text-assertion-ok moves the example's imports to the top of the file that runs it
  const isImport = (line: string) => line.startsWith('import ');
  writeFileSync(join(dir, 'example.ts'), [
    ...lines.filter(isImport),
    'export async function run(client: any, renderer: any, ifcBuffer: any) {',
    ...lines.filter((line) => !isImport(line)),
    '}',
  ].join('\n'));
  const { run } = await import(/* @vite-ignore */ pathToFileURL(join(dir, 'example.ts')).href);

  const hall = makeHall();
  const geometry = new GeometryProcessor({ enableInstancing: false });
  await geometry.init();
  const { meshes } = await geometry.process(hall.bytes);
  geometry.dispose();
  expect(meshes.some((m) => m.origin?.some((v) => v !== 0)), 'the hall has to need `origin`').toBe(true);

  const drawn = new ElementBoxes();
  await run(
    { parseParquetStream: async (_file: unknown, onBatch: (batch: unknown) => void) => onBatch({ meshes: meshes.map(asSent) }) },
    {
      addMeshes(batch: MeshData[]) {
        for (const { expressId, positions, indices, origin = [0, 0, 0] } of batch) {
          drawn.addTriangles(expressId, indices.length / 3);
          for (let i = 0; i < positions.length; i += 3) {
            drawn.add(expressId, positions[i] + origin[0], positions[i + 1] + origin[1], positions[i + 2] + origin[2]);
          }
        }
        return { ok: true, value: undefined };
      },
    },
    hall.bytes,
  );
  expect(compareWithPlaces(drawn.boxes, hall.places)).toEqual(ALL_IN_PLACE);
});
