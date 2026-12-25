/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Selector parts, chart hints and BCF server notes follow a language switch (#14911). */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { Aggregation } from '@ifc-lite/charts';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import de from '@/i18n/locales/de';
import { cleanup, click, render, type as typeInto } from '@/test/render.js';
import { AUTH_METHOD_LABELS, BCF_SERVER_PRESETS } from './bcf/bcf-server-presets';
import { describeAggregation, emptyHint } from './charts/ChartCard';
import '@/lib/panel-hints';
import { SelectorTextEditor } from './SelectorTextEditor';

registerLocale('de', de);
afterEach(() => { cleanup(); act(() => setLocale('en')); });

const read = <T,>(make: () => T): { en: T; de: T } => { setLocale('en'); const en = make(); setLocale('de'); return { en, de: make() }; };

test('the parts of a selector that make no filter are named again after a language switch', async () => {
  const container = render(<SelectorTextEditor groups={[]} onChange={() => {}} />);
  typeInto(container.querySelector('input')!, 'IfcNoSuchThing');
  click([...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Apply')!);
  const alert = () => container.querySelector('[role="alert"]')?.textContent ?? '';
  const english = alert();
  assert.match(english, /IfcNoSuchThing"?: not an entity name in IFC2X3/);
  await act(async () => setLocale('de'));
  assert.ok(alert().includes('IfcNoSuchThing') && !alert().includes('not an entity name'), alert());
});

test('chart cards count and explain in the chosen language', () => {
  const aggregation = { spec: { source: 'clash', measure: { agg: 'count' } }, categories: [{}], total: 1234, unbucketed: 2, unmeasured: 0, unsupported: 0 } as unknown as Aggregation;
  const text = read(() => describeAggregation(aggregation, resolve, 'en'));
  assert.match(text.en, /1,234/);
  assert.notEqual(text.de, text.en);
  for (const source of ['elements', 'clash', 'bcf', 'schedule', 'ids', 'compare'] as const) {
    const hint = read(() => emptyHint(source, resolve));
    assert.notEqual(hint.de, hint.en);
    assert.ok(!/[{}]/.test(hint.en + hint.de), hint.de);
  }
});

test('every BCF server note and sign-in method has words in both languages', () => {
  for (const key of [...BCF_SERVER_PRESETS.flatMap((preset) => preset.note ?? []), ...Object.values(AUTH_METHOD_LABELS)]) {
    const text = read(() => resolve(key));
    assert.ok(text.en !== key && text.de !== text.en, key);
  }
});
