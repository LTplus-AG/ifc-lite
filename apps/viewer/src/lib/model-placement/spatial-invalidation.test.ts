/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { measurementsAdapter } from '@/lib/assistant/adapters/measurements';
import { createPreviewAnalysis } from './preview-analysis';
import { placementMoved, staleMeasurementIds } from './spatial-invalidation';

const pt = (x: number, y = 0, z = 0) => ({ x, y, z, screenX: x * 10, screenY: y * 10 });

function recordDistance(x1: number, x2: number): string {
  const s = useViewerStore.getState();
  s.startMeasurement(pt(x1));
  s.updateMeasurement(pt(x2));
  s.finalizeMeasurement();
  return useViewerStore.getState().measurements.at(-1)!.id;
}

function recordAllKinds(): { distanceId: string; polylineId: string; angleId: string; radiusId: string; pointId: string } {
  const distanceId = recordDistance(1, 4);
  const s = useViewerStore.getState();
  s.setMeasureMode('polyline');
  s.startPolyline(pt(0));
  s.addPolylinePoint(pt(2));
  s.finishPolyline(false);
  const polylineId = useViewerStore.getState().polylineMeasurements.at(-1)!.id;

  s.setMeasureMode('angle');
  s.addAnglePick({ kind: 'points', point: pt(1, 0, 0) });
  s.addAnglePick({ kind: 'points', point: pt(0, 0, 0) });
  s.addAnglePick({ kind: 'points', point: pt(0, 1, 0) });
  const angleId = useViewerStore.getState().angleMeasurements.at(-1)!.id;

  s.setMeasureMode('radius');
  s.startRadius(pt(1, 0, 0));
  s.addRadiusPoint(pt(0, 1, 0));
  s.addRadiusPoint(pt(-1, 0, 0));
  s.finishRadius();
  const radiusId = useViewerStore.getState().radiusMeasurements.at(-1)!.id;

  s.setMeasureMode('point');
  s.placeMeasurePoint(pt(3, 4, 5));
  const pointId = useViewerStore.getState().measurePointLast!.id;
  return { distanceId, polylineId, angleId, radiusId, pointId };
}

function readDistanceSummary(summary: unknown): { count: number; stale: number; currentTotal: number | null } {
  assert.ok(typeof summary === 'object' && summary !== null && 'byKind' in summary);
  const byKind = (summary as { byKind: { distance: { count: number; stale: number; currentTotal: number | null } } }).byKind;
  return byKind.distance;
}

describe('spatial invalidation on model rotation and federation teardown', () => {
  beforeEach(() => {
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
    useViewerStore.getState().addModel(fixtureModel('a', { idOffset: 0 }));
    useViewerStore.getState().addModel(fixtureModel('b', { idOffset: 1000 }));
  });

  afterEach(() => {
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
  });

  it('#15584 detects rotation-only setModelRotation, pivot change, reset, undo, redo, and alignModels', () => {
    const beforeRotate = useViewerStore.getState();
    useViewerStore.getState().setModelRotation(['a'], { angle: Math.PI / 2, pivot: [0, 0, 0] });
    const afterRotate = useViewerStore.getState();
    assert.equal(placementMoved(afterRotate, beforeRotate), true, '90 deg rotation without translation must invalidate');

    // Same angle with a different pivot still changes world vertex positions.
    useViewerStore.getState().setModelRotation(['a'], { angle: Math.PI / 2, pivot: [5, 0, 0] });
    const afterPivot = useViewerStore.getState();
    assert.equal(placementMoved(afterPivot, afterRotate), true, 'pivot shift at non-zero angle must invalidate');

    useViewerStore.getState().undoModelTranslation();
    const afterUndo = useViewerStore.getState();
    assert.equal(placementMoved(afterUndo, afterPivot), true, 'undoing a rotation must invalidate');

    useViewerStore.getState().redoModelTranslation();
    const afterRedo = useViewerStore.getState();
    assert.equal(placementMoved(afterRedo, afterUndo), true, 'redoing a rotation must invalidate');

    useViewerStore.getState().resetModelTranslations(['a']);
    const afterReset = useViewerStore.getState();
    assert.equal(placementMoved(afterReset, afterRedo), true, 'resetting a rotated model must invalidate');

    useViewerStore.getState().alignModels(['a'], {
      heading: Math.PI / 4,
      pivot: [0, 0, 0],
      delta: [0, 0, 0],
      movingPlanLength: 10,
      check: { distance: 0, planRatio: 1, deltaZ: 0 },
    });
    const afterAlign = useViewerStore.getState();
    assert.equal(placementMoved(afterAlign, afterReset), true, 'rotation-only alignModels must invalidate');
  });

  it('#15584 does not report movement for lock toggles or zero-delta preview start', () => {
    const beforeLock = useViewerStore.getState();
    useViewerStore.getState().setModelPositionLocked('a', true);
    assert.equal(placementMoved(useViewerStore.getState(), beforeLock), false);
    useViewerStore.getState().setModelPositionLocked('a', false);

    const beforePreview = useViewerStore.getState();
    useViewerStore.getState().openReposition(['a']);
    assert.equal(placementMoved(useViewerStore.getState(), beforePreview), false);
    useViewerStore.getState().closeReposition();
  });

  it('#15584 clears saved preview analysis when a rotation-only reset commits during preview', () => {
    const renderer = {};
    const previewAnalysis = createPreviewAnalysis();

    // Start with model A rotated 90 deg and a current measurement m1.
    useViewerStore.getState().setModelRotation(['a'], { angle: Math.PI / 2, pivot: [0, 0, 0] });
    const m1 = recordDistance(1, 4);
    const base = useViewerStore.getState();

    // Begin a translation preview (saves `base`) and mark m1 stale during preview.
    useViewerStore.getState().openReposition(['a']);
    const opened = useViewerStore.getState();
    assert.equal(previewAnalysis(opened, base, renderer), null);
    useViewerStore.getState().previewModelTranslation([5, 0, 0]);
    const previewed = useViewerStore.getState();
    assert.equal(previewAnalysis(previewed, opened, renderer), null);
    useViewerStore.setState({ placementStaleMeasurements: staleMeasurementIds(previewed) });

    // Commit a rotation-only reset (translation stays [0,0,0], rotation 90 -> 0).
    // Preview analysis must treat the rotation commit as committed and drop `saved`.
    useViewerStore.getState().resetModelTranslations(['a']);
    const afterReset = useViewerStore.getState();
    assert.equal(previewAnalysis(afterReset, previewed, renderer), null, 'rotation reset must not restore pre-preview analysis');
    assert.equal(afterReset.placementStaleMeasurements.has(m1), true);

    // Undoing back to 90 deg must not resurrect the discarded preview snapshot either.
    useViewerStore.getState().undoModelTranslation();
    const afterUndo = useViewerStore.getState();
    assert.equal(previewAnalysis(afterUndo, afterReset, renderer), null, 'saved snapshot must stay cleared after rotation commit');
  });

  it('#15584 still restores measurements when a translation preview is cancelled without committing', () => {
    const renderer = {};
    const previewAnalysis = createPreviewAnalysis();
    const m1 = recordDistance(1, 4);
    const base = useViewerStore.getState();

    useViewerStore.getState().openReposition(['a']);
    const opened = useViewerStore.getState();
    assert.equal(previewAnalysis(opened, base, renderer), null);
    useViewerStore.getState().previewModelTranslation([5, 0, 0]);
    const previewed = useViewerStore.getState();
    assert.equal(previewAnalysis(previewed, opened, renderer), null);
    useViewerStore.setState({ placementStaleMeasurements: staleMeasurementIds(previewed) });

    useViewerStore.getState().closeReposition();
    const cancelled = useViewerStore.getState();
    const restored = previewAnalysis(cancelled, previewed, renderer);
    assert.ok(restored !== null, 'cancelling an uncommitted preview must restore analysis');
    assert.equal(restored.placementStaleMeasurements?.has(m1), false);
  });

  it('#15585 clears measurements, active gestures, and stale flags on clearAllModels (refresh/realign teardown)', () => {
    const ids = recordAllKinds();
    useViewerStore.getState().setMeasureReferencePoint({ x: 10, y: 20, z: 30 });
    useViewerStore.getState().startMeasurement(pt(0));
    useViewerStore.getState().updateMeasurement(pt(2));
    useViewerStore.setState({ placementStaleMeasurements: new Set([ids.distanceId]) });
    const epochBefore = useViewerStore.getState().measureGestureEpoch;

    useViewerStore.getState().clearAllModels();
    const after = useViewerStore.getState();

    assert.equal(after.measurements.length, 0);
    assert.equal(after.polylineMeasurements.length, 0);
    assert.equal(after.angleMeasurements.length, 0);
    assert.equal(after.radiusMeasurements.length, 0);
    assert.equal(after.measurePointLast, null);
    assert.equal(after.activeMeasurement, null);
    assert.equal(after.measureReferencePoint, null);
    assert.equal(after.placementStaleMeasurements.size, 0);
    assert.ok(after.measureGestureEpoch > epochBefore, 'gesture epoch must advance on full teardown');

    const capture = measurementsAdapter.capture(after, 10);
    assert.equal(capture.availability, 'unavailable');
    assert.equal(capture.totalRows, 0);
  });

  it('#15585 marks measurements stale and cancels active gestures when removing an unplaced model', () => {
    assert.equal(useViewerStore.getState().modelPlacement.placements.size, 0, 'sanity: models start unplaced');
    const ids = recordAllKinds();
    useViewerStore.getState().startMeasurement(pt(1));
    useViewerStore.getState().updateMeasurement(pt(6));
    const epochBefore = useViewerStore.getState().measureGestureEpoch;

    useViewerStore.getState().removeModel('b');
    const after = useViewerStore.getState();

    assert.equal(after.measurements.length, 1, 'historical distance measurement stays listed');
    assert.equal(after.placementStaleMeasurements.has(ids.distanceId), true);
    assert.equal(after.placementStaleMeasurements.has(ids.polylineId), true);
    assert.equal(after.placementStaleMeasurements.has(ids.angleId), true);
    assert.equal(after.placementStaleMeasurements.has(ids.radiusId), true);
    assert.equal(after.placementStaleMeasurements.has(ids.pointId), true);
    assert.equal(after.activeMeasurement, null, 'active measurement gesture must cancel on model removal');
    assert.ok(after.measureGestureEpoch > epochBefore, 'gesture epoch must advance on model removal');

    const capture = measurementsAdapter.capture(after, 10);
    assert.equal(capture.availability, 'available');
    assert.deepEqual(readDistanceSummary(capture.summary), { count: 1, stale: 1, unit: 'm', currentTotal: 0 });
  });

  it('#15585 ignores removing an unknown model id without staling measurements or cancelling gestures', () => {
    const id = recordDistance(1, 4);
    useViewerStore.getState().startMeasurement(pt(1));
    const epochBefore = useViewerStore.getState().measureGestureEpoch;

    useViewerStore.getState().removeModel('not-loaded');
    const after = useViewerStore.getState();

    assert.equal(after.placementStaleMeasurements.has(id), false);
    assert.ok(after.activeMeasurement !== null);
    assert.equal(after.measureGestureEpoch, epochBefore);
  });
});
