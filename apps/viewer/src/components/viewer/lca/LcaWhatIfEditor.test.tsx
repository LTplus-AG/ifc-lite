/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Override } from '@ifc-lite/lca';
import { registerLocale, setLocale } from '@/i18n';
import { lcaPanelDe } from '@/i18n/locales/de/lca-panel';
import { syntheticLcaEdition } from '@/test/lca-edition';
import { render, cleanup, click, type } from '@/test/render.js';
import { LcaWhatIfEditor } from './LcaWhatIfEditor.js';

function mount(props: { current?: Override; initialCode?: string | null }) {
  const calls = { applied: [] as Override[], removed: [] as string[], done: 0 };
  const container = render(
    <LcaWhatIfEditor
      materialName="Beton"
      dataset={syntheticLcaEdition}
      current={props.current}
      initialCode={props.initialCode ?? null}
      onApply={(o) => calls.applied.push(o)}
      onRemove={(m) => calls.removed.push(m)}
      onDone={() => { calls.done++; }}
    />,
  );
  const factor = container.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
  const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);
  assert.ok(factor);
  return { container, calls, factor, button };
}

describe('LcaWhatIfEditor (#13356)', () => {
  afterEach(() => { cleanup(); setLocale('en'); });

  it('applies the chosen entry with its factor', () => {
    const { calls, button } = mount({ initialCode: '01.002' });
    click(button('Apply')!);
    assert.deepEqual(calls.applied, [{ materialName: 'Beton', code: '01.002', quantityFactor: 1 }]);
    assert.equal(calls.done, 1);
  });

  it('reads the factor in the UI language and accepts zero', () => {
    registerLocale('de', lcaPanelDe);
    setLocale('de');
    const { calls, factor, button } = mount({ initialCode: '01.002' });
    for (const bad of ['1.5', '1..5']) {
      type(factor, bad);
      assert.equal(button('Anwenden')!.disabled, true, bad);
      assert.equal(factor.getAttribute('aria-invalid'), 'true');
    }
    type(factor, '1,5');
    click(button('Anwenden')!);
    type(factor, '0');
    click(button('Anwenden')!);
    assert.deepEqual(calls.applied.map((o) => o.quantityFactor), [1.5, 0]);
  });

  it('flags an invalid or negative factor and keeps Apply off', () => {
    const { container, calls, factor, button } = mount({ initialCode: '01.002' });
    for (const bad of ['abc', '-1']) {
      type(factor, bad);
      assert.equal(button('Apply')!.disabled, true, bad);
      assert.match(container.textContent ?? '', /Enter a number of 0 or more\./);
      assert.equal(factor.getAttribute('aria-invalid'), 'true');
    }
    assert.deepEqual(calls.applied, []);
  });

  it('keeps Apply off for an unmatched material until an entry is chosen', () => {
    const { button } = mount({ initialCode: null });
    assert.equal(button('Apply')!.disabled, true);
  });

  it('removes the current what-if, and cancels without applying', () => {
    const current = { materialName: 'Beton', code: '01.002', quantityFactor: 2 };
    const { calls, factor, button } = mount({ current });
    assert.equal(factor.value, '2');
    click(button('Remove')!);
    assert.deepEqual(calls.removed, ['Beton']);
    click(button('Cancel')!);
    assert.deepEqual(calls.applied, []);
    assert.equal(calls.done, 2);
  });
});
