// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { inspectGaussianAdmission } from './gaussianAdmission.js';

const GAUSSIAN_FIELDS = [
  'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
  'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
];

it('does not truncate PLY admission header at end_header inside a comment (#15600)', async () => {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment end_header follows',
    'element vertex 1',
    ...GAUSSIAN_FIELDS.map(name => `property float ${name}`),
    'end_header',
    '',
  ].join('\n');
  const file = new File([header, new Uint8Array(GAUSSIAN_FIELDS.length * 4)], 'capture.ply');
  const head = await file.slice(0, 4096).arrayBuffer();
  assert.deepEqual(await inspectGaussianAdmission(file, head), {
    kind: 'capture',
    format: 'gaussian-ply',
    count: 1,
    shDegree: 0,
  });
});
