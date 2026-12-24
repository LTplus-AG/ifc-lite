/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Hand } from './hand.js';

/** As much of a browser as the hand asks for. */
const page = new EventTarget();
const browser: Record<string, unknown> = {
  addEventListener: page.addEventListener.bind(page),
  document: { documentElement: new EventTarget() },
  getSelection: () => null,
};
const before = new Map(Object.keys(browser).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
after(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** Presses in the middle of the picture, moves there by the steps given, and says how far the camera has turned and what counted as a tap. */
function drag(pointerType: 'mouse' | 'touch', steps: readonly [number, number][], end: 'pointerup' | 'pointercancel' = 'pointercancel') {
  const canvas = { style: {}, dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }) };
  let taps = 0;
  const nothing = (): void => undefined;
  const hand = new Hand(canvas as unknown as HTMLCanvasElement, [page], { onMove: nothing, onClick: nothing, onTap: () => { taps += 1; } });
  const send = (type: string, x: number, y: number): void => {
    page.dispatchEvent(Object.assign(new Event(type), { isPrimary: true, button: 0, pointerId: 1, pointerType, clientX: 195 + x, clientY: 600 + y }));
  };
  send('pointerdown', 0, 0);
  for (const [x, y] of steps) send('pointermove', x, y);
  const turned = hand.orbit;
  const { dragging } = hand;
  const [x, y] = steps[steps.length - 1];
  send(end, x, y);
  hand.dispose();
  return { turned, dragging, taps };
}

test('a finger that scrolls does not turn the camera, however fast it is', () => {
  const { turned, dragging } = drag('touch', [[3, -180], [6, -420]]);
  assert.deepEqual([turned.azimuth, turned.elevation, dragging], [0, 0, false]);
});

test('a quick swipe over the page is no tap, even when the browser never takes it over', () => {
  assert.equal(drag('touch', [[3, -180]], 'pointerup').taps, 0);
  assert.equal(drag('touch', [[1, -2]], 'pointerup').taps, 1);
});

test('a finger that moves sideways turns the camera both ways', () => {
  const { turned, dragging } = drag('touch', [[-40, 5], [-60, 90]]);
  assert.ok(turned.azimuth > 5 && turned.elevation > 5 && dragging, JSON.stringify(turned));
});

test('a mouse turns the camera from the first direction on', () => {
  assert.ok(drag('mouse', [[0, -60]]).turned.elevation < -3);
});
