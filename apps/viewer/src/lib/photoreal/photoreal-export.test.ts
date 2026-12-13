/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { ViewerCameraSnapshot } from './photoreal-camera.js';
import { photorealExportRequest } from './photoreal-export.js';
import { DEFAULT_PHOTOREAL_SETTINGS } from './photoreal-settings.js';
import { queueBehindStill, type PhotorealWorkerCommand } from './photoreal-worker-protocol.js';

const base = {
  camera: {} as ViewerCameraSnapshot,
  sun: [0, 0, 1] as [number, number, number],
  settings: DEFAULT_PHOTOREAL_SETTINGS,
  size: { width: 64, height: 64 },
};

it('a still without alpha is opaque, whatever the viewport clears to (#12437)', () => {
  const backdrop = (clearColor: readonly number[] | undefined, alpha = false) =>
    photorealExportRequest({ ...base, alpha, clearColor }).backdrop;
  assert.equal(backdrop([0.2, 0.4, 0.6, 1]), 'rgba(51,102,153,1)');
  assert.equal(backdrop([0, 0, 0, 0]), 'rgba(0,0,0,1)', 'a world overlay clears transparent');
  assert.equal(backdrop(undefined), 'rgba(255,255,255,1)');
  assert.equal(backdrop([0.2, 0.4, 0.6, 1], true), null, 'alpha keeps the traced transparency');
  assert.equal(photorealExportRequest({ ...base, settings: { ...DEFAULT_PHOTOREAL_SETTINGS, background: 'sky' }, alpha: false, clearColor: [1, 1, 1, 1] }).backdrop, null);
});

it('keeps one of each command behind a still, and what a queued still must see (#12437)', () => {
  const scene = (n: number) => ({ type: 'scene', scene: { pieces: n, groups: [] } }) as unknown as PhotorealWorkerCommand;
  const run = (revision: number) => ({ type: 'run', view: { revision } }) as unknown as PhotorealWorkerCommand;
  const still = (id: number) => ({ type: 'export', request: { id } }) as unknown as PhotorealWorkerCommand;
  const queued: PhotorealWorkerCommand[] = [];
  for (const command of [scene(1), run(1), { type: 'pause' } as const, scene(2), run(2), still(7), scene(3), still(8), scene(4), scene(5)]) {
    queueBehindStill(queued, command);
  }
  assert.deepEqual(queued, [{ type: 'pause' }, scene(2), run(2), still(7), scene(3), still(8), scene(5)]);
  // Cancelling still 8 merges its segment with the one before.
  queued.splice(queued.findIndex((command) => command.type === 'export' && command.request.id === 8), 1);
  queueBehindStill(queued, scene(6));
  assert.deepEqual(queued, [{ type: 'pause' }, scene(2), run(2), still(7), scene(6)]);
});

it('merges a dropped scene delta into the later scene that retains its groups (#12593)', () => {
  const payload: Record<string, number[]> = { a: [1, 2, 3], b: [4, 5, 6] };
  const fresh = (id: string) => ({ id, triangles: 1, bounds: null, positions: new Float32Array(payload[id]) });
  const kept = (id: string) => ({ id, triangles: 1, bounds: null });
  const scene = (...groups: object[]) => ({ type: 'scene', scene: { pieces: groups.length, groups } }) as unknown as PhotorealWorkerCommand;
  const queued: PhotorealWorkerCommand[] = [];
  queueBehindStill(queued, scene(fresh('a'), kept('held')));
  queueBehindStill(queued, scene(kept('a'), fresh('b'), kept('held')));
  assert.equal(queued.length, 1);
  const merged = queued[0];
  assert.ok(merged.type === 'scene');
  assert.deepEqual(merged.scene.groups, [fresh('a'), fresh('b'), kept('held')], 'a stays fresh, the worker-held group stays retained');
});

it('a video is opaque even where a still would keep alpha (#12438)', () => {
  const animation = { cameras: [], fps: 30 };
  const request = photorealExportRequest({ ...base, alpha: true, clearColor: [0, 0, 0, 0], animation });
  assert.equal(request.backdrop, 'rgba(0,0,0,1)');
  assert.equal(request.animation, animation);
  assert.ok(!('animation' in photorealExportRequest({ ...base, alpha: false, clearColor: undefined })), 'a still carries no animation');
});

it('MP4 background overrides only the backdrop, preserving HDRI lighting and the live view (#12438)', () => {
  for (const background of ['sky', 'viewer'] as const) {
    const live = background === 'sky' ? 'viewer' : 'sky';
    const settings = { ...base.settings, environment: 'hdri' as const, background: live } satisfies typeof base.settings;
    const request = photorealExportRequest({
      ...base, settings, alpha: false, clearColor: [0.2, 0.4, 0.6, 1],
      animation: { cameras: [base.camera], fps: 30, background },
    });
    assert.equal(request.backdrop, background === 'sky' ? null : 'rgba(51,102,153,1)');
    assert.deepEqual(request.view.settings, { ...settings, background });
    assert.equal(settings.background, live);
  }
});
