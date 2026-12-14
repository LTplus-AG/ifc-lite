/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `MeasurementOverlays` is a `React.memo` with a hand-written comparator
 * (`measurementOverlaysPropsEqual`). A field the comparator forgets leaves a
 * stale overlay on screen while the store has moved on, and nothing in a
 * one-shot render test notices. These tests mount the real component, then
 * re-render it with one compared field changed at a time and count renders
 * through `projectToScreen` (the snapped edge is re-projected on every render).
 * Equal values in fresh objects must not re-render. The same mounted overlay
 * also pins what the extracted pieces draw, and where the snap indicator sits.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SnapType } from '@ifc-lite/renderer/core';
import { render, renderCommits, cleanup } from '@/test/render.js';
import type { MeasurePoint } from '@/store/types';
import { MeasurementOverlays, type MeasurementOverlaysProps } from './MeasurementVisuals.js';

const point = (x: number, screenX: number): MeasurePoint => ({ x, y: 1, z: 2, screenX, screenY: 20 });

let projections = 0;
const project: NonNullable<MeasurementOverlaysProps['projectToScreen']> = (p) => {
  projections += 1;
  return { x: p.x * 10, y: p.y * 10 };
};

/** Fresh objects on every call, so only VALUE changes can distinguish props. */
function base(): MeasurementOverlaysProps {
  return {
    measurements: [{ id: 'm1', start: point(0, 10), end: point(3, 40), distance: 3 }],
    pending: { screenX: 5, screenY: 6 },
    activeMeasurement: { start: point(1, 15), current: point(2, 25), distance: 1 },
    snapTarget: { type: SnapType.VERTEX, position: { x: 1, y: 2, z: 3 }, expressId: 7, confidence: 1 },
    snapVisualization: {
      edgeLine3D: { v0: { x: 0, y: 0, z: 0 }, v1: { x: 1, y: 0, z: 0 } },
      slidingDot: { t: 0.5 },
      cornerRings: { atStart: true, valence: 3 },
      planeIndicator: { x: 30, y: 40, normal: { x: 0, y: 0, z: 1 } },
    },
    hoverPosition: { x: 11, y: 12 },
    projectToScreen: project,
    constraintEdge: {
      axes: { axis1: { x: 1, y: 0, z: 0 }, axis2: { x: 0, y: 1, z: 0 }, axis3: { x: 0, y: 0, z: 1 } },
      colors: { axis1: 'red', axis2: 'green', axis3: 'blue' },
      activeAxis: 'axis1',
    },
    unitDisplayOverrides: { length: 'mm' },
    activePolyline: { points: [point(0, 1), point(1, 2), point(2, 3)] },
    polylineMeasurements: [{ id: 'p1', points: [point(0, 1), point(4, 9)], closed: false, length: 4 }],
  };
}

/** Mount `base()`, re-render with `next`, and return how many projections the re-render made. */
function projectionsOnRerender(next: MeasurementOverlaysProps): number {
  const { rerender } = renderCommits(<MeasurementOverlays {...base()} />, () => null);
  projections = 0;
  rerender(<MeasurementOverlays {...next} />);
  return projections;
}

const changes: Array<[string, (p: MeasurementOverlaysProps) => void]> = [
  ['a measurement id', (p) => { p.measurements[0].id = 'm2'; }],
  ['a measurement count', (p) => { p.measurements.push({ id: 'm9', start: point(0, 1), end: point(1, 2), distance: 1 }); }],
  ['a measurement start screen x', (p) => { p.measurements[0].start.screenX = 99; }],
  ['a measurement end screen y', (p) => { p.measurements[0].end.screenY = 99; }],
  ['a measurement start world z (same pixel)', (p) => { p.measurements[0].start.z = 99; }],
  ['a measurement end world x (same pixel)', (p) => { p.measurements[0].end.x = 99; }],
  ['the live measurement appearing/disappearing', (p) => { p.activeMeasurement = null; }],
  ['the live measurement current screen x', (p) => { p.activeMeasurement!.current.screenX = 99; }],
  ['the live measurement start screen y', (p) => { p.activeMeasurement!.start.screenY = 99; }],
  ['the live measurement current world z', (p) => { p.activeMeasurement!.current.z = 99; }],
  ['the live measurement start world y', (p) => { p.activeMeasurement!.start.y = 99; }],
  ['the snap target appearing/disappearing', (p) => { p.snapTarget = null; }],
  ['the snap target type', (p) => { p.snapTarget!.type = SnapType.EDGE; }],
  ['the snap target position', (p) => { p.snapTarget!.position.z = 99; }],
  ['the snap visualization appearing/disappearing', (p) => { p.snapVisualization = null; }],
  ['the snapped edge appearing/disappearing', (p) => { p.snapVisualization!.edgeLine3D = undefined; }],
  ['the snapped edge', (p) => { p.snapVisualization!.edgeLine3D!.v1.z = 99; }],
  ['the sliding dot appearing/disappearing', (p) => { p.snapVisualization!.slidingDot = undefined; }],
  ['the sliding dot', (p) => { p.snapVisualization!.slidingDot!.t = 0.75; }],
  ['the corner rings appearing/disappearing', (p) => { p.snapVisualization!.cornerRings = undefined; }],
  ['the corner ring end', (p) => { p.snapVisualization!.cornerRings!.atStart = false; }],
  ['the corner ring valence', (p) => { p.snapVisualization!.cornerRings!.valence = 4; }],
  ['the plane indicator appearing/disappearing', (p) => { p.snapVisualization!.planeIndicator = undefined; }],
  ['the plane indicator', (p) => { p.snapVisualization!.planeIndicator!.y = 99; }],
  ['the projector', (p) => { p.projectToScreen = (q) => project(q); }],
  ['the hover position', (p) => { p.hoverPosition = { x: 99, y: 12 }; }],
  ['the pending point', (p) => { p.pending = { screenX: 5, screenY: 99 }; }],
  ['the constraint edge appearing/disappearing', (p) => { p.constraintEdge = null; }],
  ['the active constraint axis', (p) => { p.constraintEdge!.activeAxis = 'axis2'; }],
  ['the active polyline appearing/disappearing', (p) => { p.activePolyline = null; }],
  ['an active polyline point count', (p) => { p.activePolyline!.points.push(point(3, 4)); }],
  ['an inner active polyline point (screen)', (p) => { p.activePolyline!.points[1].screenX = 99; }],
  ['an inner active polyline point (world)', (p) => { p.activePolyline!.points[1].z = 99; }],
  ['a finished polyline count', (p) => { p.polylineMeasurements!.push({ id: 'p9', points: [point(0, 1), point(1, 2)], closed: false, length: 1 }); }],
  ['a finished polyline point count', (p) => { p.polylineMeasurements![0].points.push(point(5, 12)); }],
  ['a finished polyline id', (p) => { p.polylineMeasurements![0].id = 'p2'; }],
  ['a finished polyline reprojection', (p) => { p.polylineMeasurements![0].points[1].screenY = 99; }],
  ['a finished polyline world point', (p) => { p.polylineMeasurements![0].points[0].x = 99; }],
  ['a unit display override value', (p) => { p.unitDisplayOverrides = { length: 'm' }; }],
  ['a unit display override key', (p) => { p.unitDisplayOverrides = { length: 'mm', area: 'm2' }; }],
];

describe('MeasurementOverlays memo comparator', () => {
  afterEach(() => { cleanup(); });

  it('equal values in fresh objects do not re-render', () => {
    assert.equal(projectionsOnRerender(base()), 0);
  });

  for (const [label, change] of changes) {
    it(`re-renders when ${label} changes`, () => {
      const next = base();
      change(next);
      assert.ok(projectionsOnRerender(next) > 0, `${label} must invalidate the memo`);
    });
  }

  it('draws the extracted snap, edge, plane and constraint overlays', () => {
    const container = render(<MeasurementOverlays {...base()} />);
    assert.equal(container.querySelector('svg[data-snap-kind]')?.getAttribute('data-snap-kind'), SnapType.VERTEX);
    const lines = [...container.querySelectorAll('line')];
    assert.ok(lines.some((l) => l.getAttribute('stroke') === 'red' && l.getAttribute('stroke-width') === '3'),
      'the locked constraint axis is drawn solid and wide');
    assert.ok(lines.some((l) => l.getAttribute('x1') === '0' && l.getAttribute('x2') === '10'),
      'the snapped edge is drawn between its projected endpoints');
    assert.ok(lines.some((l) => l.getAttribute('x1') === '10' && l.getAttribute('x2') === '50'),
      'the plane indicator cross is drawn around its centre');
  });

  describe('snap indicator position', () => {
    /** Centre of the snap glyph's ring, as rendered. */
    const indicatorAt = (props: MeasurementOverlaysProps) => {
      const container = render(<MeasurementOverlays {...props} />);
      const ring = container.querySelector('svg[data-snap-kind] circle');
      assert.ok(ring, 'the snap indicator renders');
      return { x: Number(ring.getAttribute('cx')), y: Number(ring.getAttribute('cy')) };
    };

    it('follows the live measurement while one is active', () => {
      const props = base();
      // A y the projected snap point (y = 20) does not share, so both axes discriminate.
      props.activeMeasurement!.current.screenY = 33;
      assert.deepEqual(indicatorAt(props), { x: 25, y: 33 });
    });

    it('sits at the projected snap point when no measurement is active', () => {
      const props = base();
      props.activeMeasurement = null;
      // Snap target (1, 2, 3) through `project`, not the hover position (11, 12).
      assert.deepEqual(indicatorAt(props), { x: 10, y: 20 });
    });

    it('falls back to the hover position when the snap point cannot be projected', () => {
      const props = base();
      props.activeMeasurement = null;
      props.projectToScreen = () => null;
      assert.deepEqual(indicatorAt(props), { x: 11, y: 12 });
    });

    it('falls back to the hover position when there is no projector', () => {
      const props = base();
      props.activeMeasurement = null;
      props.projectToScreen = undefined;
      assert.deepEqual(indicatorAt(props), { x: 11, y: 12 });
    });

    it('hides the indicator when nothing places it', () => {
      const props = base();
      props.activeMeasurement = null;
      props.projectToScreen = () => null;
      props.hoverPosition = null;
      const container = render(<MeasurementOverlays {...props} />);
      assert.equal(container.querySelectorAll('svg[data-snap-kind]').length, 0, 'no snap glyph is drawn');
    });
  });
});
