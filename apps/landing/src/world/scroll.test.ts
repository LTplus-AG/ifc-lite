/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ScrollDriver } from './scroll.js';

/** As much of a browser as the driver asks for. The scroll event comes when we say so, as it does with the next frame. */
const page = new EventTarget();
const browser: Record<string, unknown> = {
  window: globalThis,
  history: { scrollRestoration: 'auto' },
  innerWidth: 1440,
  innerHeight: 900,
  scrollY: 0,
  scrollTo: ({ top }: { top: number }) => { browser.scrollY = top; Object.assign(globalThis, { scrollY: top }); },
  addEventListener: page.addEventListener.bind(page),
};
const before = new Map(Object.keys(browser).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
after(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});

function driver(): { scroll: ScrollDriver; hands: () => number } {
  let hands = 0;
  const track = { style: {}, getBoundingClientRect: () => ({ top: -scrollY }) };
  const nothing = (): void => undefined;
  const scroll = new ScrollDriver(track as unknown as HTMLElement, [], 0, { onInput: () => { hands += 1; }, onRelocate: nothing, onScroll: nothing, onJump: nothing });
  return { scroll, hands: () => hands };
}

test('the jump a link makes by itself just before a flight does not stop the flight', () => {
  const { scroll, hands } = driver();
  scrollTo({ top: scrollY + 700 });
  scroll.hold(true);
  page.dispatchEvent(new Event('scroll'));
  assert.equal(hands(), 0);
  scroll.dispose();
});

test('dragging the scrollbar, which makes no input event, stops a flight that a changed address began', () => {
  const { scroll, hands } = driver();
  scrollTo({ top: scrollY + 700 });
  scroll.hold(true);
  page.dispatchEvent(new Event('scroll'));
  scroll.scrollTo(0.2);
  page.dispatchEvent(new Event('scroll'));
  assert.equal(hands(), 0);
  scrollTo({ top: scrollY + 60 });
  page.dispatchEvent(new Event('scroll'));
  assert.equal(hands(), 1);
  scroll.dispose();
});

test('dragging it in the very frame the flight begins stops it too', () => {
  const { scroll, hands } = driver();
  scrollTo({ top: scrollY + 700 });
  scroll.hold(true);
  scrollTo({ top: scrollY + 60 });
  page.dispatchEvent(new Event('scroll'));
  assert.equal(hands(), 1);
  scroll.dispose();
});

test('wheel, touch and key stop a flight at once', () => {
  for (const type of ['wheel', 'touchstart', 'keydown']) {
    const { scroll, hands } = driver();
    scroll.hold(true);
    page.dispatchEvent(new Event(type));
    assert.equal(hands(), 1, type);
    scroll.dispose();
  }
});

test('a hand that scrolls during a flight stops it', () => {
  const { scroll, hands } = driver();
  scroll.hold(true);
  scroll.scrollTo(0.4);
  page.dispatchEvent(new Event('scroll'));
  assert.equal(hands(), 0, 'the flight took itself for a hand');
  scrollTo({ top: scrollY + 60 });
  page.dispatchEvent(new Event('scroll'));
  assert.equal(hands(), 1);
  scroll.hold(false);
  scroll.dispose();
});
