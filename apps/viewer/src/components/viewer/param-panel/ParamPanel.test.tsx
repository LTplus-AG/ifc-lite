/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { setLocale } from '@/i18n';
import { CABINET, CabinetEvaluator, openCabinet, type CabinetFile } from '@/lib/param-panel/__tests__/cabinet';
import type { StatedValues, ValueReport } from '@/lib/param-panel/values-check';
import { advance, blur, cleanup, click, press, render, type, waitFor } from '@/test/render';
import { ParamPanel } from './ParamPanel';

afterEach(() => { cleanup(); setLocale('en'); });

const CLEAN: ValueReport = { problems: [], failedChecks: [], hidden: [], disabled: [] };

async function mount(file: CabinetFile = {}, report: (values: StatedValues) => ValueReport = () => CLEAN) {
  const { scene, occurrence } = await openCabinet(file);
  const evaluator = new CabinetEvaluator();
  const log: string[] = [];
  const services = () => ({
    evaluator, dispose: () => log.push('disposed'),
    checker: { check: async (_open: unknown, values: StatedValues) => report(values) },
    preview: { show: async (meshes: unknown) => { log.push(meshes ? 'drawn' : 'restored'); return true; }, dispose: () => log.push('ended') },
  });
  const ui = render(<ParamPanel modelId="m" expressId={occurrence.expressId} scene={scene} services={services} />);
  const trigger = ui.querySelector('button')!;
  if (trigger.getAttribute('aria-expanded') !== 'true') click(trigger);
  const status = () => ui.querySelector('output')?.dataset.paramStatus;
  const until = (is: string) => waitFor(() => status() === is, `status ${is}, not ${status()}`);
  const row = (id: string) => ui.querySelector<HTMLElement>(`[data-param-input="${id}"]`)!;
  const field = (id: string) => row(id).querySelector('input')!;
  const describing = (element: Element) => (element.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent);
  return { ui, evaluator, log, status, until, row, field, describing };
}

it('ifcx-param#95 shows each input with its unit and limits, and locks those of the type with the reason', async () => {
  const { ui, until, row, field, describing } = await mount();
  await until('file');
  const width = field('width');
  assert.equal(document.querySelector(`label[for="${width.id}"]`)?.textContent, 'Width');
  assert.deepEqual([width.value, describing(width)], ['600', ['300 mm to 1200 mm in steps of 50 mm']]);
  assert.equal(row('depth').querySelector('input'), null);
  assert.match(row('depth').textContent!, /Depth400 mm, locked, set by the type/);
  assert.match(ui.textContent!, /belong to the type Narrow/);
  assert.deepEqual([...ui.querySelectorAll('fieldset[aria-label]')].map((group) => group.getAttribute('aria-label')), ['Sizes', 'Other']);
});

it('ifcx-param#95 typing previews after a pause, the arrow keys step, and reset restores the file', async () => {
  const { ui, until, field, evaluator, log } = await mount();
  await until('file');
  type(field('width'), '9');
  type(field('width'), '900');
  await until('shown');
  assert.deepEqual(evaluator.asked.map(({ width }) => width), [0.9]);
  assert.match(ui.querySelector('output')!.textContent!, /Preview\. The file is not changed\./);
  blur(field('width'));
  type(field('width'), '1150');
  press(field('width'), 'ArrowUp');
  press(field('width'), 'ArrowUp');
  assert.equal(field('width').value, '1200', 'a step stays inside the limits');
  await until('shown');
  assert.equal(evaluator.asked.at(-1)!.width, 1.2);
  const reset = [...ui.querySelectorAll('button')].find((button) => button.textContent === 'Restore the values of the file')!;
  click(reset);
  await until('file');
  assert.deepEqual([field('width').value, log.at(-1)], ['600', 'restored']);
});

it('ifcx-param#95 the preview gets typed text in NFC, as the draft stores it', async () => {
  const note = '"note":{"label":{"en":"Note"},"optional":true,"scope":"instance","type":"string"},"shelves":{';
  const { until, field, evaluator } = await mount({ definition: CABINET.replace('"shelves":{', () => note) });
  await until('file');
  type(field('note'), 'Rene\u0301');
  await until('shown');
  assert.deepEqual(evaluator.asked.map((values) => values.note), ['Ren\u00e9']);
});

it('ifcx-param#95 an error stands at its input, one message for a check, and the view is marked as not these values', async () => {
  const { ui, until, row, field, describing, evaluator } = await mount({}, ({ width, shelves }) => ({
    ...CLEAN, failedChecks: shelves === 5 ? ['shelfSpace'] : [], problems: width === 5 ? [{ code: 'range', input: 'width', message: 'range at #/inputs/width' }] : [],
  }));
  await until('file');
  type(field('width'), 'wide');
  press(field('width'), 'Enter');
  await until('invalid');
  assert.match(row('width').textContent!, /Enter a number\./);
  assert.equal(field('width').getAttribute('aria-invalid'), 'true');
  assert.match(ui.querySelector('output')!.textContent!, /shows the geometry of the file, not these values/);
  type(field('width'), '5000');
  press(field('width'), 'Enter');
  await waitFor(() => /Outside the allowed range\./.test(row('width').textContent!), 'the range error');
  type(field('width'), '600');
  type(field('shelves'), '5');
  press(field('width'), 'Enter');
  press(field('shelves'), 'Enter');
  await waitFor(() => /Too many shelves/.test(row('width').textContent!), 'the check message');
  assert.doesNotMatch(row('shelves').textContent!, /Too many shelves/);
  assert.ok(describing(field('shelves')).includes('Too many shelves for the width'));
  assert.equal(field('shelves').getAttribute('aria-invalid'), 'true');
  assert.deepEqual(evaluator.asked, []);
});

it('#15902 describes the control with its help and a linked warning without marking it invalid', async () => {
  const cabinet = JSON.parse(CABINET);
  // Keep the embedded definition in canonical key order.
  const { default: initial, ...rest } = cabinet.inputs.shelves;
  cabinet.inputs.shelves = { default: initial, description: { en: 'Count only adjustable shelves' }, ...rest };
  cabinet.checks.shelfSpace.severity = 'warning';
  const { field, describing, until } = await mount({ definition: JSON.stringify(cabinet) },
    () => ({ ...CLEAN, failedChecks: ['shelfSpace'] }));
  await until('file');
  const shelves = field('shelves');
  assert.ok(describing(shelves).includes('Count only adjustable shelves'));
  assert.match(describing(shelves).join(' '), /Too many shelves for the width/);
  assert.equal(shelves.hasAttribute('aria-invalid'), false);
});

it('#15902 keeps separate checks with identical messages at the field and in the summary', async (t) => {
  const cabinet = JSON.parse(CABINET);
  cabinet.checks = { second: cabinet.checks.shelfSpace, ...cabinet.checks };
  const error = t.mock.method(console, 'error');
  const { ui, row, until } = await mount({ definition: JSON.stringify(cabinet) }, () => ({
    ...CLEAN, failedChecks: ['shelfSpace', 'second'],
    problems: [{ code: 'one', message: 'Missing size' }, { code: 'two', message: 'Missing size' }],
  }));
  await until('file');
  assert.equal(row('width').textContent?.match(/Too many shelves/g)?.length, 2);
  assert.equal(ui.textContent?.match(/Missing size/g)?.length, 2);
  assert.ok(!error.mock.calls.some(call => /same key/.test(String(call.arguments[0]))));
});

it('#15902 keeps unreadable text outside the chosen row until it is corrected or reset', async () => {
  const { ui, field, until } = await mount();
  await until('file');
  type(field('shelves'), 'many');
  blur(field('shelves'));
  await until('invalid');
  const label = [...ui.querySelectorAll('label')].find(item => item.textContent!.startsWith('4002'))!;
  click(label.querySelector<HTMLInputElement>('input[type=radio]')!);
  await until('invalid');
  assert.equal(field('width').value, '900');
  assert.equal(field('shelves').value, 'many');
  assert.equal(field('shelves').getAttribute('aria-invalid'), 'true');
  click([...ui.querySelectorAll('button')].find(button => button.textContent === 'Restore the values of the file')!);
  await until('file');
  assert.equal(field('shelves').value, '2');
  assert.equal(field('shelves').hasAttribute('aria-invalid'), false);
});

it('ifcx-param#95 hides and disables inputs as the definition says, and moves a hidden message to the end', async () => {
  const { ui, until, row } = await mount({}, () => ({ ...CLEAN, hidden: ['doorKind'], disabled: ['gap'], problems: [{ code: 'enumMember', input: 'doorKind', message: 'x' }] }));
  await until('file');
  assert.equal(row('doorKind'), null);
  assert.equal(row('gap').querySelector('input'), null);
  assert.match(row('gap').textContent!, /not used with the current values/);
  assert.match(ui.textContent!, /Not one of the allowed values\./);
});

it('ifcx-param#95 a table row sets its sizes, and a row of another type names that type', async () => {
  const { ui, until, field, evaluator } = await mount();
  await until('file');
  const radio = (article: string) => [...ui.querySelectorAll('label')].find((label) => label.textContent!.startsWith(article))!.querySelector<HTMLInputElement>('input[type=radio]')!;
  assert.deepEqual([radio('4001').checked, radio('4002').disabled, radio('4003').disabled], [true, false, true]);
  assert.match(radio('4003').closest('label')!.textContent!, /Width 900 mm, Depth 500 mm.*Belongs to type Deep\./);
  click(radio('4002'));
  await until('shown');
  assert.deepEqual([field('width').value, evaluator.asked], ['900', [{ depth: 0.4, width: 0.9 }]]);
  type(field('width'), '650');
  press(field('width'), 'Enter');
  await until('invalid');
  assert.match(ui.textContent!, /No row has these values\./);
  assert.equal(evaluator.asked.length, 1);
});

it('ifcx-param#95 follows the language of the viewer', async () => {
  const { registerLocale } = await import('@/i18n');
  registerLocale('de', (await import('@/i18n/locales/de')).default);
  setLocale('de');
  const { until, row, describing, field } = await mount();
  await until('file');
  assert.match(row('width').textContent!, /^Breite/);
  assert.deepEqual(describing(field('width')), ['300 mm bis 1200 mm in Schritten von 50 mm']);
});

it('ifcx-param#95 another selection ends the preview, and a file without the definition says so', async () => {
  const { until, field, log } = await mount();
  await until('file');
  type(field('width'), '900');
  await until('shown');
  cleanup();
  assert.deepEqual(log, ['drawn', 'ended', 'disposed']);
  const { scene, occurrence } = await openCabinet();
  const without = { ...scene, occurrence: () => ({ ...occurrence, definitionJson: undefined, fault: { code: 'unresolved', message: 'x' } }) };
  const ui = render(<ParamPanel modelId="m" expressId={occurrence.expressId} scene={without} />);
  if (ui.querySelector('button')!.getAttribute('aria-expanded') !== 'true') click(ui.querySelector('button')!);
  await advance(0);
  assert.match(ui.textContent!, /does not contain the definition example\.org\/test\/cabinet@1\.0\.0/);
  assert.equal(ui.querySelector('input'), null);
});

for (const mode of ['hidden', 'disabled'] as const) {
  it(`#15902 restores unreadable text after a row temporarily makes its field ${mode}`, async () => {
    const { ui, field, row, until } = await mount({}, ({ width }) => ({
      ...CLEAN, [mode]: width === 0.9 ? ['shelves'] : [],
    }));
    const choose = (article: string) => {
      const label = [...ui.querySelectorAll('label')].find(item => item.textContent!.startsWith(article))!;
      click(label.querySelector<HTMLInputElement>('input[type=radio]')!);
    };
    await until('file');
    type(field('shelves'), 'many');
    blur(field('shelves'));
    await until('invalid');
    choose('4002');
    await until('invalid');
    if (mode === 'hidden') assert.equal(row('shelves'), null);
    else assert.equal(field('shelves'), null);
    choose('4001');
    await until('invalid');
    assert.equal(field('shelves').value, 'many');
    assert.equal(field('shelves').getAttribute('aria-invalid'), 'true');
    type(field('shelves'), '2');
    blur(field('shelves'));
    await until('shown');
    assert.equal(field('shelves').hasAttribute('aria-invalid'), false);
  });
}

it('ifcx-param#95 a row takes the place of text typed in a field', async () => {
  const { ui, until, field, evaluator } = await mount({ own: { width: 0.9 } });
  await until('file');
  const row = (article: string) => [...ui.querySelectorAll('label')].find((label) => label.textContent!.startsWith(article))!.querySelector<HTMLInputElement>('input[type=radio]')!;
  for (const [article, shown, width] of [['4004', '1200', 1.2], ['4002', '900', undefined]] as const) {
    type(field('width'), 'abc');
    blur(field('width'));
    await until('invalid');
    assert.equal(field('width').value, 'abc');
    click(row(article));
    await until(width === undefined ? 'file' : 'shown');
    assert.equal(field('width').value, shown);
    if (width !== undefined) assert.equal(evaluator.asked.at(-1)!.width, width);
  }
  // The value stays the one of the row, only the text was wrong.
  type(field('width'), 'abc');
  blur(field('width'));
  await until('invalid');
  click(row('4002'));
  await until('file');
  assert.equal(field('width').value, '900');
});

it('ifcx-param#95 says that the view does not show the values only when they are not those of the file', async () => {
  const { ui, until, field } = await mount({}, () => { throw new Error('no wasm'); });
  await until('failed');
  assert.doesNotMatch(ui.textContent!, /3D view shows|Restore the values/);
  type(field('width'), '900');
  press(field('width'), 'Enter');
  await until('failed');
  assert.match(ui.textContent!, /The 3D view shows the geometry of the file, not these values\./);
  assert.match(ui.textContent!, /Restore the values of the file/);
});

it('ifcx-param#95 closing the section ends the preview, and it opens with the values of the file', async () => {
  const { ui, until, field, log } = await mount();
  await until('file');
  type(field('width'), '900');
  await until('shown');
  click(ui.querySelector('button')!);
  assert.deepEqual(log, ['drawn', 'ended', 'disposed']);
  click(ui.querySelector('button')!);
  await until('file');
  assert.equal(field('width').value, '600');
});

it('ifcx-param#95 ends what it opened when the definition cannot be read', async () => {
  const { scene, occurrence } = await openCabinet();
  const log: string[] = [];
  const services = () => ({
    evaluator: new CabinetEvaluator(), checker: { check: async () => CLEAN }, dispose: () => log.push('disposed'),
    preview: { show: async () => true, dispose: () => log.push('ended') },
  });
  const unreadable = { ...scene, occurrence: () => ({ ...occurrence, definitionJson: '{' }) };
  const ui = render(<ParamPanel modelId="m" expressId={occurrence.expressId} scene={unreadable} services={services} />);
  if (ui.querySelector('button')!.getAttribute('aria-expanded') !== 'true') click(ui.querySelector('button')!);
  await advance(0);
  assert.match(ui.textContent!, /The parameters cannot be shown/);
  cleanup();
  assert.deepEqual(log, ['ended', 'disposed']);
});
