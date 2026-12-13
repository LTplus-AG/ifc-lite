/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { activate, advance, cleanup, click, press, render } from '@/test/render.js';
import { installLayout } from '@/test/dom-layout.js';
import { resetFeaturesForTest } from '@/lib/features';
import { markLoadIntent, resetLoadIntentForTests } from '@/lib/load-intent';
import { patchTourState, resetTourState } from '@/lib/tours/tour-store';
import { ViewportWelcome } from '@/components/viewer/welcome/ViewportWelcome.js';

let restoreLayout: (() => void) | undefined;
let now = 0;

beforeEach(() => {
  now = Date.parse('2027-01-12T00:00:00Z');
  mock.method(Date, 'now', () => now);
});

afterEach(() => {
  cleanup();
  restoreLayout?.();
  restoreLayout = undefined;
  resetLoadIntentForTests();
  resetTourState();
  resetFeaturesForTest();
  localStorage.clear();
  mock.restoreAll();
});

function welcome() {
  return render(<ViewportWelcome webgpu={{ supported: true, checking: false }} onOpenClick={markLoadIntent}
    onStartBlank={() => {}} recentFiles={[]} loadFile={() => Promise.resolve()} />);
}

const filmButtons = () => Array.from(document.querySelectorAll('button'))
  .filter(button => button.textContent?.startsWith('Year one'));
const trigger = () => filmButtons()[0] ?? null;
const media = () => document.querySelector('video, source, track, [src*=".blob.vercel-storage.com"], a[href$=".mp4"]');

function start() {
  const button = trigger();
  assert.ok(button);
  activate(button);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  const video = dialog?.querySelector('video');
  assert.ok(dialog && video);
  const sources = video.querySelectorAll<HTMLSourceElement>('source[src]');
  assert.equal(sources.length, 2);
  const assertReleased = () => {
    assert.equal(video.paused, true);
    assert.equal(video.hasAttribute('src'), false);
    for (const source of sources) assert.equal(source.hasAttribute('src'), false);
  };
  return { button, dialog, video, sources, assertReleased };
}

it('offers the film only during its UTC window, including all of 28 February (#13336)', () => {
  for (const [date, offered] of [
    ['2026-12-11T23:59:59.999Z', false],
    ['2026-12-12T00:00:00Z', true],
    ['2027-02-28T23:59:59.999Z', true],
    ['2027-03-01T00:00:00Z', false],
  ] as const) {
    now = Date.parse(date);
    welcome();
    assert.equal(Boolean(trigger()), offered, date);
    assert.equal(media(), null);
    cleanup();
  }
});

for (const id of ['promo.year-one-film', 'help.product-links', 'privacy.third-party']) {
  it(`omits the invitation with ${id} off`, () => {
    resetFeaturesForTest({ default: 'all', disable: [id] });
    welcome();
    assert.equal(trigger(), null);
    assert.equal(media(), null);
  });
}

it('remembers dismissal across layouts without dismissing the tour', () => {
  const chip = welcome();
  assert.ok(trigger());
  const dismiss = chip.querySelector('button[aria-label^="Skip the disco"]');
  assert.ok(dismiss);
  click(dismiss);
  assert.equal(trigger(), null);
  cleanup();
  restoreLayout = installLayout();
  const desktop = welcome();
  assert.equal(trigger(), null);
  assert.ok(desktop.querySelector('[data-welcome-learn-line] button'));
});

for (const wide of [true, false]) {
  it(`mounts media only after activating the ${wide ? 'callout' : 'chip'} and stops on file intent`, () => {
    if (wide) restoreLayout = installLayout();
    const root = welcome();
    assert.ok(root.querySelector(wide ? '[data-welcome-mark]' : '[data-welcome-flat-mark]'));
    // #13336: both layouts must expose the visible title and duration as the button name.
    const buttons = filmButtons();
    assert.equal(buttons.length, 1);
    const [button] = buttons;
    assert.equal(button.textContent, 'Year one 2:59');
    assert.equal(button.matches('[aria-label], [aria-labelledby]'), false);
    const hint = button.getAttribute('aria-describedby');
    assert.ok(hint);
    assert.equal(document.getElementById(hint)?.textContent, 'Plays with sound.');
    assert.equal(media(), null);
    const { dialog, video, sources, assertReleased } = start();
    assert.equal(video.paused, false);
    assert.ok(video.controls);
    assert.equal(video.preload, 'none');
    assert.match(sources[0].type, /av01/);
    assert.match(sources[1].type, /avc1/);
    const track = video.querySelector('track[kind="captions"][srclang="en"]');
    assert.ok(track && !track.hasAttribute('default'));
    assert.equal(dialog.querySelector('a[href*="-4k-"]')?.textContent, 'Watch in 4K (550 MB)');
    act(markLoadIntent);
    assertReleased();
    assert.equal(media(), null);
    assert.equal(trigger(), null);
    assert.equal(dialog.isConnected, false);
  });
}

it('keeps the 4K link available and reports failure only after the last source fails', () => {
  welcome();
  const { dialog, video } = start();
  const sources = video.querySelectorAll('source');
  act(() => { sources[0].dispatchEvent(new Event('error')); });
  assert.equal(dialog.querySelector('output'), null);
  act(() => { sources[1].dispatchEvent(new Event('error')); });
  assert.match(dialog.querySelector('output')?.textContent ?? '', /couldn’t load/);
  assert.ok(dialog.querySelector('a[href*="-4k-"]'));
});

it('moves focus into the lightbox, wraps Tab and returns focus on Escape', async () => {
  welcome();
  const { button, dialog, assertReleased } = start();
  const close = dialog.querySelector('button');
  const link = dialog.querySelector('a');
  assert.ok(close && link);
  assert.equal(document.activeElement, close);
  press(close, 'Tab', { shiftKey: true });
  assert.equal(document.activeElement, link);
  press(link, 'Tab');
  assert.equal(document.activeElement, close);
  press(close, 'Escape');
  await advance(5); // Radix restores focus after unmount.
  assert.equal(dialog.isConnected, false);
  assertReleased();
  assert.equal(document.activeElement, button);
  const reopened = start();
  assert.equal(reopened.video.paused, false);
});

it('stays out of an open that started before the welcome screen mounted', () => {
  markLoadIntent();
  welcome();
  assert.equal(trigger(), null);
});

it('never resumes playback behind or after the welcome tour', () => {
  welcome();
  const { video, assertReleased } = start();
  act(() => patchTourState({ status: 'running', tourId: 'welcome' }));
  assert.equal(trigger(), null);
  assert.equal(video.isConnected, false);
  assertReleased();
  act(resetTourState);
  assert.ok(trigger());
  assert.equal(media(), null);
});
