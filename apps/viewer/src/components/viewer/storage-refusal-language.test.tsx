/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why something could not be saved in the browser reads in the user's language
 * (#14777), follows a language switch, and stays English for scripts.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, it, mock } from 'node:test';
import { act } from 'react';
import type { LensRule } from '@ifc-lite/lens';
import { registerLocale, setLocale } from '@/i18n/registry';
import { formatLoadError } from '@/lib/load-error-message';
import { MAX_PRESETS, saveSettings, DEFAULT_CLASH_SETTINGS, savePresets } from '@/lib/clash/persistence';
import { migrateSavedLensRule } from '@/lib/lens/migrate-saved-lens-rule';
import { browserStorageRefusal } from '@/lib/storage/storage-refusals';
import { storageRefusalsDe } from '@/i18n/locales/de/storage-refusals';
import { storageRefusalsRu } from '@/i18n/locales/ru/storage-refusals';
import { UnboundedPreAdmissionError } from '@/lib/unbounded/unbounded-layer-binding';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { Toaster } from '@/components/ui/toast';
import { useClashPanelActions } from './clash/useClashPanelActions.js';
import { ListPanel } from './lists/ListPanel.js';
import { LensRuleEditor } from './LensRuleEditor.js';

const TAGS = ['de', 'fr', 'it', 'ru'] as const;

before(async () => {
  for (const tag of TAGS) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
});
beforeEach(() => localStorage.clear());
afterEach(() => {
  mock.restoreAll();
  cleanup();
  act(() => { setLocale('en'); useViewerStore.getState().setListError(null); });
});

const fullStorage = () => mock.method(localStorage, 'setItem', () => {
  throw new DOMException('full', 'QuotaExceededError');
});

it('#14777 a list that could not be saved says so in the language of the moment', async () => {
  fullStorage();
  act(() => setLocale('de'));
  const root = render(<ListPanel />);
  act(() => { assert.equal(useViewerStore.getState().setListDefinitions([]), false); });
  await settle();
  assert.match(root.textContent ?? '', /Der Browserspeicher ist voll\. Nicht gespeichert: Listen\./);
  act(() => setLocale('fr'));
  assert.match(root.textContent ?? '', /Le stockage du navigateur est plein\. Non enregistré : listes\./);
  assert.equal(useViewerStore.getState().listError, 'Browser storage is full — Lists were not saved.', 'scripts read English');
});

it('#14777 a refused clash decision is announced in every language', async () => {
  let actions: ReturnType<typeof useClashPanelActions> | undefined;
  const refusal = savePresets(Array.from({ length: MAX_PRESETS + 1 }, (_, i) => ({
    id: `c${i}`, name: 'Rule', description: '', selectorA: '*', selectorB: '*', severity: 'major' as const, enabled: true, builtin: false,
  })));
  assert.equal(refusal.ok, false);
  function Probe() {
    actions = useClashPanelActions({ setReview: () => refusal, invalidateSolidCompute: () => {} } as unknown as Parameters<typeof useClashPanelActions>[0]);
    return <Toaster />;
  }
  const root = render(<Probe />);
  await settle();
  const said = { de: 'Zu viele eigene Regeln', fr: 'Trop de règles personnalisées', it: 'Troppe regole personalizzate', ru: 'Слишком много собственных правил' };
  for (const tag of TAGS) {
    act(() => setLocale(tag));
    act(() => actions?.applyExclusion(() => refusal));
    const text = root.ownerDocument.body.textContent ?? '';
    assert.ok(text.includes(said[tag]) && text.includes(String(MAX_PRESETS)), `${tag}: ${text}`);
  }
});

it('#14777 a refused save reads the same English for scripts in every language', () => {
  fullStorage();
  for (const tag of TAGS) {
    act(() => setLocale(tag));
    const result = saveSettings(DEFAULT_CLASH_SETTINGS);
    assert.ok(!result.ok);
    assert.equal(result.reason, 'quota');
    assert.equal(result.message, 'Browser storage is full — clash settings were not saved.', tag);
  }
});

it('#14777 streaming without WebGPU is refused in the chosen language', () => {
  const error = new UnboundedPreAdmissionError(browserStorageRefusal('storageRefusal.noWebGpu'));
  assert.equal(error.message, 'WebGPU is unavailable for local streaming', 'logs read English');
  for (const [tag, messages] of [['de', storageRefusalsDe], ['ru', storageRefusalsRu]] as const) {
    act(() => setLocale(tag));
    assert.equal(formatLoadError(error), messages['storageRefusal.noWebGpu']);
  }
});

it('#14777 an unreadable saved lens condition is explained in the chosen language and stored in English', async () => {
  const rule = migrateSavedLensRule({ id: 'r', name: 'Rule', enabled: true, action: 'hide', color: '#fff', groups: [{ broken: true }] });
  assert.ok(rule?.unreadableLegacy);
  assert.equal(rule.unreadableLegacy.reason, 'Saved filter groups are unreadable', 'the saved lens keeps its English');
  act(() => setLocale('de'));
  const props = { rule: rule as LensRule, onChange: () => {}, onRemove: () => {}, onDuplicate: () => {} };
  const root = render(<LensRuleEditor {...props as unknown as Parameters<typeof LensRuleEditor>[0]} />);
  await settle();
  assert.match(root.querySelector('[role="alert"]')?.textContent ?? '', /Gespeicherte Filtergruppen sind nicht lesbar/);
});
