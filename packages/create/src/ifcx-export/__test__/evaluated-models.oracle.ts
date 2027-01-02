/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Procedural records, the meshes a bake stores for them, and an evaluator that returns them. */

import type { DefinitionEvaluator, IfcxFile } from '@ifc-lite/ifcx';
import { baked, model, moved, node, PROJECT } from './ifcx-models.oracle.js';

type Records = Record<string, unknown>[];
const SOURCE = `sha256-${'1'.repeat(64)}`;
const DEFINITION = { id: 'example.org/thing', version: '1.0.0', language: 'ifcx-param/1.0', inputs: {} };

export const block = { record: 'extrude', path: '#/representations/0/ops/0', frames: [{ origin: [0, 0, 5] }], block: { x: [1, 2], y: [0, 3], z: [4, 6] } };
export const cut = { record: 'boolean', path: '#/representations/0/ops/1', frames: [], operation: 'difference', operands: [block, block] };
export const bend = {
  record: 'revolve', path: '#/representations/0/ops/2', frames: [{ origin: [0, 0, 1], axis: [0, -1, 0], refDirection: [1, 0, 0] }],
  profile: { profile: 'polygon', points: [[1, 0], [2, 0], [2, 1]] }, angle: Math.PI / 2,
};

/** What a bake stores for `block`: the outline at both levels. */
export const BLOCK_MESH = {
  points: [9, 11].flatMap(z => [[1, 0, z], [2, 0, z], [2, 3, z], [1, 3, z]]),
  faceVertexIndices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
};
/** The meshes one after the other, as a bake puts those of several solids. */
export const joined = (...meshes: (typeof BLOCK_MESH)[]): typeof BLOCK_MESH => meshes.reduce((all, { points, faceVertexIndices }) => ({
  points: [...all.points, ...points], faceVertexIndices: [...all.faceVertexIndices, ...faceVertexIndices.map(i => i + all.points.length)],
}));

/** Walls of one type with this body, one at each of the transforms. */
export function walls(body: unknown, transforms = [moved(0, 0, 0)], sourceHash = SOURCE): IfcxFile {
  const file = baked(model([
    node(PROJECT, 'IfcProject', { children: { Level: 'storey' } }),
    node('storey', 'IfcBuildingStorey', { children: Object.fromEntries(transforms.map((_, i) => [`W${i}`, `w${i}`])) }),
    node('type', 'IfcWallType'),
    ...transforms.map((transform, i) => node(`w${i}`, 'IfcWall', { transform, inherits: { wallType: 'type' }, attributes: { 'usd::usdgeom::mesh': body } })),
  ]), { type: DEFINITION });
  for (const { attributes } of file.data) {
    const record = attributes?.['ifcxparam::derived'] as Record<string, unknown> | undefined;
    if (record) record.sourceHash = sourceHash;
  }
  return file;
}

export const evaluatorOf = (...body: Records): DefinitionEvaluator => ({
  evaluate: async () => ({ status: 'ok', sourceHash: SOURCE, records: { representations: { Body: body } }, sharedChildren: {} }),
});
