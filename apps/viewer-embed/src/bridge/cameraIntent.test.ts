/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14917: a load that a newer one replaced rejects. A camera pose that the host sent meanwhile still
 * belongs to the model that arrived, so the first framing must keep it, whichever load ends last.
 */
import { describe, expect, it, vi } from 'vitest';
import type { GeometryResult } from '@ifc-lite/geometry';
import { aroundDestructiveLoad, hostPoseAppliedToCurrentModel, offerHostPose } from './cameraIntent.js';

const POSE = { azimuth: 30, elevation: 40 };

function camera() {
  const setCameraRotation = vi.fn();
  let geometryResult: GeometryResult | null = null;
  return {
    setCameraRotation,
    getState: () => ({ pendingCameraRotation: null, setCameraRotation, geometryResult }),
    draw: () => { geometryResult = { meshes: [{}] } as unknown as GeometryResult; },
  };
}

/** A load that ends when the test says so. */
function load(getState: ReturnType<typeof camera>['getState']) {
  let bring!: () => void, fail!: (reason: Error) => void;
  const ended = aroundDestructiveLoad(getState, () => new Promise<void>((resolve, reject) => { bring = resolve; fail = reject; }))
    .then(() => 'model', (error: Error) => error.message);
  return {
    bring: () => { bring(); return ended; },
    fail: (reason: string) => { fail(new Error(reason)); return ended; },
  };
}

describe('a pose sent while loads overlap', () => {
  for (const last of ['the replaced load', 'the load that brings the model']) {
    it(`counts for the model that arrived when ${last} ends last`, async () => {
      const { getState, setCameraRotation } = camera();
      const a = load(getState);
      const posed = offerHostPose(POSE, getState);
      const b = load(getState);
      const endA = async () => expect(await a.fail('replaced')).toBe('replaced');
      const endB = async () => expect(await b.bring()).toBe('model');
      const [first, second] = last === 'the replaced load' ? [endB, endA] : [endA, endB];

      await first();
      expect(setCameraRotation).not.toHaveBeenCalled();
      await second();
      await posed;
      expect(setCameraRotation.mock.calls).toEqual([[POSE]]);
      expect(hostPoseAppliedToCurrentModel()).toBe(true);
    });
  }

  it('is applied, but not to a new model, when the only load fails, also after an earlier load brought one', async () => {
    const { getState, setCameraRotation } = camera();
    await load(getState).bring();

    const only = load(getState);
    const posed = offerHostPose(POSE, getState);
    expect(await only.fail('HTTP 404')).toBe('HTTP 404');
    await posed;
    expect(setCameraRotation.mock.calls).toEqual([[POSE]]);
    expect(hostPoseAppliedToCurrentModel()).toBe(false);
  });

  it('is applied, but not to a new model, when every load that overlaps fails', async () => {
    const { getState, setCameraRotation } = camera();
    const a = load(getState), b = load(getState);
    const posed = offerHostPose(POSE, getState);
    await b.fail('HTTP 404');
    await a.fail('HTTP 404');
    await posed;
    expect(setCameraRotation.mock.calls).toEqual([[POSE]]);
    expect(hostPoseAppliedToCurrentModel()).toBe(false);
  });

  it('counts for a model whose geometry is on screen although its data failed (#14899)', async () => {
    const { getState, setCameraRotation, draw } = camera();
    const only = load(getState);
    const posed = offerHostPose(POSE, getState);
    draw();
    expect(await only.fail('out of memory')).toBe('out of memory');
    await posed;
    expect(setCameraRotation.mock.calls).toEqual([[POSE]]);
    expect(hostPoseAppliedToCurrentModel()).toBe(true);
  });

  it('does not count for the model that stays on screen when the next load fails', async () => {
    const { getState, draw } = camera();
    draw();
    const next = load(getState);
    const posed = offerHostPose(POSE, getState);
    await next.fail('HTTP 404');
    await posed;
    expect(hostPoseAppliedToCurrentModel()).toBe(false);
  });
});
