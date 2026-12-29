/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The capability grants of an extension are `Checkbox` primitives (#13381):
 * one Space press is one toggle, cancelled at keydown so the browser does not
 * toggle a second time. A bare checkbox input handles no key itself, so this
 * DOM would leave it unchanged. Both tests follow the key to what is granted.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act } from 'react';
import type { AuthoringPlan, ExtensionManifest } from '@ifc-lite/extensions';
import { setLocale } from '@/i18n';
import type { ExtensionInstallSummary } from '@/services/extensions/host';
import { cleanup, click, render } from '@/test/render.js';
import { CapabilityReview } from './CapabilityReview';
import { PlanCard } from './PlanCard';

beforeEach(() => setLocale('en'));
afterEach(cleanup);

/** Press Space on the control and report whether the keydown was cancelled. */
function space(target: HTMLElement): boolean {
  let cancelled = false;
  act(() => {
    cancelled = !target.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  });
  return cancelled;
}

function checkbox(): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(found, 'capability checkbox');
  return found;
}

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
  assert.ok(found, `button ${text}`);
  return found;
}

test('#13381 Space withdraws a capability before an extension is installed', () => {
  const manifest: ExtensionManifest = {
    manifestVersion: 1, id: 'com.example.reader', name: 'Reader', description: 'Reads', version: '1.0.0',
    engines: { ifcLiteSdk: '>=0.0.0' }, capabilities: ['model.read'], activation: ['onStartup'], contributes: {}, entry: {},
  };
  const summary: ExtensionInstallSummary = {
    id: manifest.id, version: manifest.version, bundleHash: 'hash', capabilities: ['model.read'],
    bundle: { manifest, files: new Map() }, signed: false,
  };
  const approved: string[][] = [];
  render(<CapabilityReview open summary={summary} onApprove={(grants) => approved.push(grants)} onCancel={() => {}} />);
  assert.equal(checkbox().checked, true, 'requested capabilities start granted');

  assert.equal(space(checkbox()), true);
  assert.equal(checkbox().checked, false);
  click(button('Install'));
  assert.deepEqual(approved, [[]]);

  space(checkbox());
  click(button('Install'));
  assert.deepEqual(approved, [[], ['model.read']]);
});

test('#13381 Space removes a capability from an authoring plan', () => {
  const plan: AuthoringPlan = {
    summary: 'My plan', rationale: 'Why', contributions: [], capabilities: ['model.read'], triggers: [], widgets: [], tests: [],
  };
  const approved: AuthoringPlan[] = [];
  render(<PlanCard plan={plan} onApprove={(next) => approved.push(next)} onCancel={() => {}} />);

  assert.equal(space(checkbox()), true);
  click(button('Author it'));
  assert.deepEqual(approved.map((next) => next.capabilities), [[]]);
});
