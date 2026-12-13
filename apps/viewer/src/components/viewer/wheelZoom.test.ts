/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #2683 - Ctrl/Cmd held gives a finer wheel zoom, QGIS-style.
 *
 * The fixture is a real `WheelEvent` dispatched at a real canvas through a
 * real `Camera`, because every trap in this feature lives in the gap between a
 * hand-rolled event object and the one a browser sends:
 *
 *  - a trackpad pinch arrives as a wheel event with `ctrlKey: true` and
 *    `deltaMode: 0` and no key ever pressed, so a naive `e.ctrlKey` test
 *    silently rewrites pinch-zoom;
 *  - Ctrl+wheel is the browser's page-zoom shortcut, so the handler has to
 *    cancel the default or the whole page zooms instead of the model.
 *
 * The assertions are at the camera level (how far the camera actually moved),
 * not at the delta level, so a change that scales the delta but never reaches
 * the camera cannot pass.
 */

import '../../test/setup-dom.js';

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert';

import { Camera } from '@ifc-lite/renderer';

import {
  applyWheelZoomStep,
  createFineZoomModifierTracker,
  isFineZoomWheel,
  wheelZoomInput,
  FINE_ZOOM_STEP_FACTOR,
} from './wheelZoom.js';

/** One ordinary mouse-wheel notch, as Chrome sends it. */
const NOTCH_DELTA_Y = 120;

/**
 * An 800 x 600 CSS-px canvas whose drawing buffer is `pixelRatio` times that,
 * as the renderer sizes it (#5383). happy-dom does no layout, so the CSS box
 * is stubbed; without it `getBoundingClientRect()` is 0 x 0.
 */
function makeCanvas(pixelRatio = 1): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 800 * pixelRatio;
  canvas.height = 600 * pixelRatio;
  canvas.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 });
  document.body.appendChild(canvas);
  return canvas;
}

/**
 * A wheel event as a browser dispatches it: a real `WheelEvent`, cancelable,
 * with `deltaMode` set and the modifier flags a pinch or a held key carries.
 *
 * The `defineProperties` is load-bearing, not decoration. happy-dom's
 * `WheelEvent` constructor implements only the delta half of the init dict and
 * drops the `MouseEvent` half: `new WheelEvent('wheel', { ctrlKey: true,
 * clientX: 400 })` comes back with `ctrlKey === undefined` and
 * `clientX === undefined`. Without this, every assertion about the modifier
 * would run against an event that never had one - the tests would pass while
 * testing nothing, which is the exact failure they exist to catch. The
 * fixture-integrity test below keeps that honest.
 */
function wheelEvent(init: { ctrlKey?: boolean; metaKey?: boolean; deltaY?: number; deltaMode?: number } = {}): WheelEvent {
  const e = new WheelEvent('wheel', {
    deltaY: init.deltaY ?? NOTCH_DELTA_Y,
    deltaMode: init.deltaMode ?? 0, // WheelEvent.DOM_DELTA_PIXEL
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperties(e, {
    ctrlKey: { value: init.ctrlKey ?? false, configurable: true },
    metaKey: { value: init.metaKey ?? false, configurable: true },
    // Canvas centre: the cursor anchor then contributes no lateral drift, so
    // the modified and unmodified runs differ only in step size.
    clientX: { value: 400, configurable: true },
    clientY: { value: 300, configurable: true },
  });
  return e;
}

/** Camera travel and distance change produced by one wheel event, applied as one step. */
function zoomOnce(e: WheelEvent, opts: { fineModifierHeld: boolean }): { travel: number; distanceDelta: number } {
  const canvas = makeCanvas();
  const camera = new Camera();
  const before = { ...camera.getPosition() };
  const distanceBefore = camera.getDistance();

  applyWheelZoomStep(wheelZoomInput(e, opts.fineModifierHeld, 1).px, e, { camera, canvas, fastZoom: false });

  const after = camera.getPosition();
  return {
    travel: Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z),
    distanceDelta: Math.abs(camera.getDistance() - distanceBefore),
  };
}

describe('wheel zoom - the fine-step modifier (#2683)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('has a fixture that carries what a browser actually dispatches', () => {
    // If this drifts, every modifier assertion below silently stops testing
    // the modifier. happy-dom already dropped these once.
    const e = wheelEvent({ ctrlKey: true });
    assert.strictEqual(e.deltaY, NOTCH_DELTA_Y, 'a notch must have a delta');
    assert.strictEqual(e.deltaMode, 0, 'deltaMode must exist and be pixel mode');
    assert.strictEqual(e.ctrlKey, true, 'a pinch/ctrl wheel event carries ctrlKey');
    assert.strictEqual(e.metaKey, false);
    assert.strictEqual(e.clientX, 400, 'the cursor anchor needs client coordinates');
    assert.strictEqual(e.clientY, 300);
    assert.strictEqual(e.cancelable, true, 'preventDefault is only observable on a cancelable event');
    assert.strictEqual(wheelEvent().ctrlKey, false, 'the unmodified fixture must be unmodified');
  });

  it('moves the camera LESS for the same deltaY when the modifier is held', () => {
    const plain = zoomOnce(wheelEvent(), { fineModifierHeld: false });
    const fine = zoomOnce(wheelEvent({ ctrlKey: true }), { fineModifierHeld: true });

    assert.ok(plain.travel > 0, 'the unmodified notch must move the camera at all');
    assert.ok(fine.travel > 0, 'the fine notch must still move the camera - finer, not dead');
    assert.ok(
      fine.travel < plain.travel,
      `fine travel ${fine.travel} should be smaller than plain travel ${plain.travel}`,
    );
    assert.ok(
      fine.distanceDelta < plain.distanceDelta,
      `fine distance delta ${fine.distanceDelta} should be smaller than plain ${plain.distanceDelta}`,
    );
    // Not merely "smaller": a step the user can feel as finer. The renderer
    // clamps a 120px notch at MAX_ZOOM_DELTA, so the observed ratio is wider
    // than FINE_ZOOM_STEP_FACTOR itself; half is a floor either way.
    assert.ok(
      fine.travel < plain.travel * 0.5,
      `fine travel ${fine.travel} should be well under half of ${plain.travel}`,
    );
  });

  it('applies a step as exactly the camera zoom at the cursor', () => {
    // The reference is the camera call itself: the step's travel straight
    // into camera.zoom with the same cursor anchor.
    const canvas = makeCanvas();
    const reference = new Camera();
    reference.zoom(NOTCH_DELTA_Y, false, 400, 300, canvas.width, canvas.height, false);

    const subject = new Camera();
    applyWheelZoomStep(NOTCH_DELTA_Y, wheelEvent(), { camera: subject, canvas, fastZoom: false });

    assert.deepStrictEqual(subject.getPosition(), reference.getPosition());
    assert.deepStrictEqual(subject.getTarget(), reference.getTarget());
    assert.strictEqual(subject.getDistance(), reference.getDistance());
  });

  it('anchors at the cursor on a HiDPI canvas, in CSS px on both sides (#5383)', () => {
    // Off-centre cursor, so a wrong extent visibly moves the anchor. The
    // reference is the anchor the user pointed at: CSS cursor over CSS box.
    const e = wheelEvent();
    Object.defineProperties(e, {
      clientX: { value: 700, configurable: true },
      clientY: { value: 100, configurable: true },
    });
    const reference = new Camera();
    reference.zoom(NOTCH_DELTA_Y, false, 700, 100, 800, 600, false);

    const subject = new Camera();
    applyWheelZoomStep(NOTCH_DELTA_Y, e, { camera: subject, canvas: makeCanvas(2), fastZoom: false });

    assert.deepStrictEqual(subject.getTarget(), reference.getTarget());
    assert.deepStrictEqual(subject.getPosition(), reference.getPosition());
  });

  it('treats a trackpad pinch (synthesised ctrlKey, no key pressed) as a normal-speed zoom', () => {
    // macOS, and Chromium precision touchpads elsewhere, send exactly this.
    const pinch = zoomOnce(wheelEvent({ ctrlKey: true }), { fineModifierHeld: false });
    const plain = zoomOnce(wheelEvent(), { fineModifierHeld: false });

    assert.strictEqual(pinch.travel, plain.travel, 'a pinch must not be slowed to the fine step');
  });

  it('applies a pinch at once and eases a notch (#9507)', () => {
    // A pinch already streams at frame rate; easing it would only add lag.
    assert.strictEqual(wheelZoomInput(wheelEvent({ ctrlKey: true }), false, 1).eased, false);
    assert.strictEqual(wheelZoomInput(wheelEvent(), false, 1).eased, true);
    // A held Ctrl is the fine modifier on a real notch, so it still eases.
    assert.strictEqual(wheelZoomInput(wheelEvent({ ctrlKey: true }), true, 1).eased, true);
    // Small trackpad / smooth-wheel deltas are continuous input.
    assert.strictEqual(wheelZoomInput(wheelEvent({ deltaY: 6 }), false, 1).eased, false);
  });

  it('reads a Firefox line-mode notch as the same travel as a pixel-mode notch (#9507)', () => {
    const line = wheelZoomInput(wheelEvent({ deltaY: 3, deltaMode: 1 }), false, 1);
    const pixel = wheelZoomInput(wheelEvent({ deltaY: 100 }), false, 1);
    assert.ok(Math.abs(line.px - pixel.px) < 1e-9, `line ${line.px} vs pixel ${pixel.px}`);
    assert.strictEqual(line.eased, true, 'a line-mode notch is a notch');
  });

  it('scales the travel by the sensitivity setting (#9507)', () => {
    const normal = wheelZoomInput(wheelEvent(), false, 1).px;
    assert.strictEqual(wheelZoomInput(wheelEvent(), false, 2).px, normal * 2);
    assert.strictEqual(wheelZoomInput(wheelEvent(), false, 0.5).px, normal * 0.5);
  });

  it('ignores a stale held-flag when the wheel event says the key is up', () => {
    // Focus can be lost with Ctrl down, stranding the flag; the wheel event
    // still reports the truth, and both halves are required.
    assert.strictEqual(isFineZoomWheel({ ctrlKey: false, metaKey: false }, true), false);
    assert.strictEqual(isFineZoomWheel({ ctrlKey: true, metaKey: false }, true), true);
    assert.strictEqual(isFineZoomWheel({ ctrlKey: false, metaKey: true }, true), true);
    assert.strictEqual(isFineZoomWheel({ ctrlKey: true, metaKey: false }, false), false);
  });

  it('scales the delta by the fine factor and leaves it alone otherwise', () => {
    // A 120 px notch counts as one 100 px camera notch, as the camera's own cap made it (#9507).
    assert.strictEqual(
      wheelZoomInput({ deltaY: NOTCH_DELTA_Y, deltaMode: 0, ctrlKey: true, metaKey: false }, true, 1).px,
      100 * FINE_ZOOM_STEP_FACTOR,
    );
    assert.strictEqual(
      wheelZoomInput({ deltaY: NOTCH_DELTA_Y, deltaMode: 0, ctrlKey: false, metaKey: false }, false, 1).px,
      100,
    );
    // Continuous input passes through, up to the same one-notch cap per event.
    assert.strictEqual(
      wheelZoomInput({ deltaY: 30, deltaMode: 0, ctrlKey: false, metaKey: false }, false, 1).px,
      30,
    );
    assert.strictEqual(
      wheelZoomInput({ deltaY: 300, deltaMode: 0, ctrlKey: true, metaKey: false }, false, 1).px,
      100,
    );
    assert.ok(FINE_ZOOM_STEP_FACTOR > 0 && FINE_ZOOM_STEP_FACTOR < 1, 'finer, not faster and not dead');
  });
});

describe('fine-zoom modifier tracker - real key presses only (#2683)', () => {
  it('opens on a Ctrl keydown and closes on its keyup', () => {
    const tracker = createFineZoomModifierTracker(window);
    try {
      assert.strictEqual(tracker.isHeld(), false, 'starts closed');

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
      assert.strictEqual(tracker.isHeld(), true);

      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', ctrlKey: false }));
      assert.strictEqual(tracker.isHeld(), false);
    } finally {
      tracker.dispose();
    }
  });

  it('still sees the key when a focused editor stops it from bubbling', () => {
    // `TextAnnotationEditor.tsx:63` calls `e.stopPropagation()` on every
    // keydown so the canvas does not act on typing. A bubble-phase listener on
    // `window` would never observe the Ctrl press while that editor has focus,
    // and the next wheel gesture over the canvas would silently take the
    // normal step. Capture runs window-first, before any child can stop it.
    const editor = document.createElement('textarea');
    document.body.appendChild(editor);
    const swallow = (e: Event) => e.stopPropagation();
    editor.addEventListener('keydown', swallow);
    editor.addEventListener('keyup', swallow);

    const tracker = createFineZoomModifierTracker(window);
    try {
      editor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }),
      );
      assert.strictEqual(
        tracker.isHeld(),
        true,
        'a focused editor swallowing keydown must not disable the fine-zoom modifier',
      );

      editor.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Control', ctrlKey: false, bubbles: true }),
      );
      assert.strictEqual(tracker.isHeld(), false, 'and the release must still be seen');
    } finally {
      tracker.dispose();
      editor.remove();
    }
  });

  it('accepts Cmd on macOS keyboards', () => {
    const tracker = createFineZoomModifierTracker(window);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta', metaKey: true }));
      assert.strictEqual(tracker.isHeld(), true);
    } finally {
      tracker.dispose();
    }
  });

  it('stays closed for a pinch, which fires no keyboard event at all', () => {
    const canvas = makeCanvas();
    const tracker = createFineZoomModifierTracker(window);
    try {
      canvas.dispatchEvent(wheelEvent({ ctrlKey: true }));
      assert.strictEqual(tracker.isHeld(), false, 'a wheel event must never open the gate');
    } finally {
      tracker.dispose();
    }
  });

  it('resets when the window loses focus with the key down', () => {
    const tracker = createFineZoomModifierTracker(window);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
      assert.strictEqual(tracker.isHeld(), true);

      window.dispatchEvent(new Event('blur'));
      assert.strictEqual(tracker.isHeld(), false);
    } finally {
      tracker.dispose();
    }
  });

  it('stops listening after dispose', () => {
    const tracker = createFineZoomModifierTracker(window);
    tracker.dispose();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
    assert.strictEqual(tracker.isHeld(), false);
  });
});

describe('wheel zoom toward the surface under the cursor (#5393)', () => {
  // A thin wall, the plane z = 2, straight under the canvas-centre cursor of a
  // camera at z = 10 looking at the origin: the surface the user zooms at.
  const WALL_Z = 2;

  function rig() {
    const canvas = makeCanvas();
    const camera = new Camera();
    camera.setAspect(800 / 600);
    camera.setPosition(0, 0, 10);
    camera.setTarget(0, 0, 0);
    const picks: Array<[number, number]> = [];
    const pickSurface = (x: number, y: number) => { picks.push([x, y]); return { x: 0, y: 0, z: WALL_Z }; };
    return { canvas, camera, picks, pickSurface };
  }

  /** `n` wheel-in notches at the canvas centre; the camera's z after each. */
  function zoomIn(r: ReturnType<typeof rig>, n: number, withSurface: boolean): number[] {
    const zs: number[] = [];
    for (let i = 0; i < n; i++) {
      applyWheelZoomStep(-NOTCH_DELTA_Y, wheelEvent({ deltaY: -NOTCH_DELTA_Y }), {
        camera: r.camera, canvas: r.canvas, fastZoom: false,
        ...(withSurface ? { pickSurface: r.pickSurface } : {}),
      });
      zs.push(r.camera.getPosition().z);
    }
    return zs;
  }

  it('without a surface pick, repeated notches pass through the wall (the defect)', () => {
    const zs = zoomIn(rig(), 60, false);
    assert.ok(Math.min(...zs) < WALL_Z, `plain zoom never passed the wall: min z ${Math.min(...zs)}`);
  });

  it('with a surface pick, repeated notches approach the wall and never pass it', () => {
    const r = rig();
    const zs = zoomIn(r, 60, true);
    zs.forEach((z, i) => assert.ok(z > WALL_Z, `notch ${i}: camera at z ${z} is at or behind the wall`));
    assert.ok(zs[zs.length - 1] - WALL_Z < 0.1, `60 notches got close to the wall: z ${zs[zs.length - 1]}`);
  });

  it('picks once per gesture, not once per step', () => {
    const r = rig();
    zoomIn(r, 20, true);
    assert.strictEqual(r.picks.length, 1, `picks: ${JSON.stringify(r.picks)}`);
    assert.deepStrictEqual(r.picks[0], [400, 300], 'picked at the cursor, in CSS px');
  });

  it('never picks under fast zoom, which ignores the surface (PR #5461 review)', () => {
    const r = rig();
    for (let i = 0; i < 5; i++) {
      applyWheelZoomStep(-NOTCH_DELTA_Y, wheelEvent({ deltaY: -NOTCH_DELTA_Y }), {
        camera: r.camera, canvas: r.canvas, fastZoom: true, pickSurface: r.pickSurface,
      });
    }
    assert.strictEqual(r.picks.length, 0);
  });

  it('re-picks when anything else moved the camera between notches (PR #5461 review)', () => {
    const r = rig();
    zoomIn(r, 3, true);
    assert.strictEqual(r.picks.length, 1);
    // A fast-zoom dolly (or orbit/pan) within the same gesture window moves the
    // camera off the cached point's ray: the next surface notch must re-pick.
    applyWheelZoomStep(-NOTCH_DELTA_Y, wheelEvent({ deltaY: -NOTCH_DELTA_Y }), {
      camera: r.camera, canvas: r.canvas, fastZoom: true, pickSurface: r.pickSurface,
    });
    zoomIn(r, 1, true);
    assert.strictEqual(r.picks.length, 2, 'a stale point was reused after the camera moved');
  });

  it('re-picks after a look-around that turned the view without moving the camera (PR #5461 review)', () => {
    const r = rig();
    zoomIn(r, 2, true);
    const p = r.camera.getPosition();
    r.camera.setTarget(p.x + 1, p.y, p.z - 1); // same position, new view direction
    zoomIn(r, 1, true);
    assert.strictEqual(r.picks.length, 2, 'a point picked on the old view ray was reused');
  });

  it('re-picks when the cursor moves beyond the gesture slop, or after a pause', () => {
    const r = rig();
    zoomIn(r, 2, true);
    const moved = wheelEvent({ deltaY: -NOTCH_DELTA_Y });
    Object.defineProperty(moved, 'clientX', { value: 410, configurable: true });
    applyWheelZoomStep(-NOTCH_DELTA_Y, moved, { camera: r.camera, canvas: r.canvas, fastZoom: false, pickSurface: r.pickSurface });
    assert.strictEqual(r.picks.length, 2, 'a 10 px cursor move starts a new gesture');
    const realNow = Date.now;
    try {
      const t = realNow();
      Date.now = () => t + 1000; // past the 400 ms idle window
      applyWheelZoomStep(-NOTCH_DELTA_Y, moved, { camera: r.camera, canvas: r.canvas, fastZoom: false, pickSurface: r.pickSurface });
    } finally {
      Date.now = realNow;
    }
    assert.strictEqual(r.picks.length, 3, 'a pause starts a new gesture');
  });

  it('re-picks an off-centre wheel surface hit when FOV or lens shift changes mid-gesture (#13193)', () => {
    for (const [label, mutate] of [
      ['setFOV', (c: Camera) => c.setFOV(Math.PI / 3)],
      ['setLensShift', (c: Camera) => c.setLensShift(0.2, -0.1)],
      ['setProjectionMode', (c: Camera) => c.setProjectionMode('orthographic')],
    ] as const) {
      const r = rig();
      const offCentre = wheelEvent({ deltaY: -NOTCH_DELTA_Y });
      Object.defineProperty(offCentre, 'clientX', { value: 640, configurable: true });
      Object.defineProperty(offCentre, 'clientY', { value: 180, configurable: true });
      applyWheelZoomStep(-NOTCH_DELTA_Y, offCentre, { camera: r.camera, canvas: r.canvas, fastZoom: false, pickSurface: r.pickSurface });
      applyWheelZoomStep(-NOTCH_DELTA_Y, offCentre, { camera: r.camera, canvas: r.canvas, fastZoom: false, pickSurface: r.pickSurface });
      assert.strictEqual(r.picks.length, 1, `${label}: cached pick reused within gesture`);
      mutate(r.camera);
      applyWheelZoomStep(-NOTCH_DELTA_Y, offCentre, { camera: r.camera, canvas: r.canvas, fastZoom: false, pickSurface: r.pickSurface });
      assert.strictEqual(r.picks.length, 2, `${label}: stale off-centre hit reused after projection change`);
    }
  });

  it('never picks when zooming out, which cannot pass through anything', () => {
    const r = rig();
    for (let i = 0; i < 5; i++) {
      applyWheelZoomStep(NOTCH_DELTA_Y, wheelEvent({ deltaY: NOTCH_DELTA_Y }), {
        camera: r.camera, canvas: r.canvas, fastZoom: false, pickSurface: r.pickSurface,
      });
    }
    assert.strictEqual(r.picks.length, 0);
  });
});
