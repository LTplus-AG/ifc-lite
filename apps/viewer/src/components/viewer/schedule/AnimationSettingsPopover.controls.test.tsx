/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render, settle } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { en } from '@/i18n/en';
import { AnimationSettingsPopover } from './AnimationSettingsPopover';
import { DEFAULT_PALETTE } from './schedule-animator';

const initialState = useViewerStore.getState();

afterEach(async () => {
  cleanup();
  useViewerStore.setState(initialState, true);
  await settle();
});

async function openPopover(host: HTMLElement): Promise<Element> {
  const trigger = host.querySelector<HTMLButtonElement>(
    `button[aria-label="${en['schedule.animation.settingsAriaLabel']}"]`,
  );
  assert.ok(trigger, 'Animation settings trigger button renders');
  act(() => {
    trigger.dispatchEvent(
      new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    );
  });
  for (let i = 0; i < 20; i++) {
    const menu = document.body.querySelector('[role="menu"]');
    if (menu) return menu;
    await settle();
  }
  assert.fail('Animation settings dropdown menu failed to open');
}

it('switches Minimal/Phased presets and toggles Hide upcoming products switch', async () => {
  const host = render(<AnimationSettingsPopover animationEnabled={true} onToggleAnimation={() => {}} />);
  await openPopover(host);

  assert.ok(
    document.body.textContent?.includes(en['schedule.animation.switchToPhasedCta']),
    'Minimal preset shows Phased CTA',
  );

  const phasedBtn = [...document.body.querySelectorAll('button[aria-pressed]')].find(
    (b) => b.textContent?.includes(en['schedule.animation.phasedLabel']),
  );
  assert.ok(phasedBtn, 'Phased tile button renders');
  click(phasedBtn);
  await settle();

  assert.equal(useViewerStore.getState().animationSettings.colorizeByTaskType, true);
  assert.equal(phasedBtn.getAttribute('aria-pressed'), 'true');
  assert.ok(
    document.body.textContent?.includes(en['schedule.animation.taskTypePaletteLabel']),
    'Phased preset reveals Task-type palette',
  );
  assert.ok(
    document.body.textContent?.includes(en['schedule.animation.taskType.construction']),
    'Phased palette lists Construction',
  );

  const minimalBtn = [...document.body.querySelectorAll('button[aria-pressed]')].find(
    (b) => b.textContent?.includes(en['schedule.animation.minimalLabel']),
  );
  assert.ok(minimalBtn, 'Minimal tile button renders');
  click(minimalBtn);
  await settle();

  assert.equal(useViewerStore.getState().animationSettings.colorizeByTaskType, false);
  assert.ok(
    document.body.textContent?.includes(en['schedule.animation.switchToPhasedCta']),
    'Switching back to Minimal restores CTA',
  );

  const initialHideUpcoming = useViewerStore.getState().animationSettings.hideBeforePreparation;
  const hideUpcomingLabel = [...document.body.querySelectorAll('label')].find(
    (el) => el.textContent?.includes(en['schedule.animation.hideUpcomingLabel']),
  );
  const switchBtn = hideUpcomingLabel?.querySelector<HTMLButtonElement>('button[role="switch"]');
  assert.ok(switchBtn, 'Hide upcoming products switch renders');
  click(switchBtn);
  await settle();

  assert.equal(
    useViewerStore.getState().animationSettings.hideBeforePreparation,
    !initialHideUpcoming,
  );
});

it('updates palette colour via swatch while preserving alpha and resets entry back to default', async () => {
  act(() => {
    useViewerStore.getState().patchAnimationSettings({ colorizeByTaskType: true });
  });
  await settle();

  const host = render(<AnimationSettingsPopover animationEnabled={true} onToggleAnimation={() => {}} />);
  await openPopover(host);

  const swatchLabel = document.body.querySelector('label[aria-label="Change colour for CONSTRUCTION"]');
  const colorInput = swatchLabel?.querySelector<HTMLInputElement>('input[type="color"]');
  assert.ok(colorInput, 'CONSTRUCTION color swatch input renders');

  const originalAlpha = DEFAULT_PALETTE.CONSTRUCTION[3];
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  assert.ok(setter, 'HTMLInputElement value setter exists');
  act(() => {
    setter.call(colorInput, '#336699');
    colorInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    colorInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  await settle();

  const updated = useViewerStore.getState().animationSettings.palette.CONSTRUCTION;
  assert.ok(Math.abs(updated[0] - 0x33 / 255) < 1e-6);
  assert.ok(Math.abs(updated[1] - 0x66 / 255) < 1e-6);
  assert.ok(Math.abs(updated[2] - 0x99 / 255) < 1e-6);
  assert.ok(Math.abs(updated[3] - originalAlpha) < 1e-6);
  assert.ok(document.body.textContent?.includes('#336699'), 'modified hex code renders');
  assert.ok(document.body.textContent?.includes(en['schedule.animation.modifiedTag']), 'modified tag renders');

  const resetBtn = document.body.querySelector<HTMLButtonElement>(
    'button[aria-label="Reset Construction to default colour"]',
  );
  assert.ok(resetBtn, 'per-entry reset button renders after colour edit');
  click(resetBtn);
  await settle();

  const restored = useViewerStore.getState().animationSettings.palette.CONSTRUCTION;
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(restored[i] - DEFAULT_PALETTE.CONSTRUCTION[i]) < 1e-6);
  }
  assert.equal(document.body.textContent?.includes('#336699'), false);
});
