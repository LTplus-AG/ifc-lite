/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACE_WORDS } from './overlay-shader.js';
import { overlayColourAttachment, prepareOverlay } from './overlay.js';
import type { Study } from './types.js';

test('#13856 transparent draws can load the scene after the solar pass resolves', () => {
  const scene = {}, resolved = {};
  for (const target of [resolved, undefined]) {
    const attachment = overlayColourAttachment(scene, target);
    assert.equal(attachment.view, scene);
    assert.equal(attachment.resolveTarget, target);
    assert.equal(attachment.loadOp, 'load');
    assert.equal(attachment.storeOp, 'store');
  }
});

test('#14190 each heatmap face uses its own cell size, as picking and reports do', () => {
  const face = {
    key: 'a', id: 1, model: 'm', guid: '', name: '', origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0],
    width: 1, height: 1, nx: 2, ny: 2, cellSize: 0.5, areas: [0.25, 0.25, 0.25, 0.25],
    triangles: [0, 0, 1, 0, 1, 1], values: { hours: [1, 1, 1, 1], shadow: [0, 0, 0, 0] },
  } satisfies Study['faces'][number];
  const study: Study = {
    version: 1, name: '', created: '', fingerprint: '', models: [], viewpoint: null, metric: 'hours', active: 'a',
    options: { year: 2026, month: 0, step: 1, minutes: 30, site: { latitude: 47, longitude: 8, zone: 'Europe/Zurich', north: [0, 0, -1], east: [1, 0, 0] } },
    faces: [face, { ...face, key: 'b', nx: 1, ny: 1, cellSize: undefined, areas: [1], values: { hours: [1], shadow: [0] } }],
    spec: { width: 1, height: 1, watts: 1, count: 0, margin: 0, gap: 0 }, placements: [], pinned: [], excluded: [],
  };
  const { faceData } = prepareOverlay(study, [0, 1], false);
  assert.equal(faceData[7], 0.5);
  assert.equal(faceData[FACE_WORDS + 7], 1, 'older faces fall back to the study step');
});
