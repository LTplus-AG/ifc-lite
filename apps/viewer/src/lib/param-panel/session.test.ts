/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CabinetEvaluator, openCabinet, reach, type CabinetFile } from './__tests__/cabinet.js';
import type { OccurrencePreview } from './occurrence-preview.js';
import { openPanelSession } from './session.js';
import type { OpenDefinition, StatedValues, ValueReport } from './values-check.js';

const CLEAN: ValueReport = { problems: [], failedChecks: [], hidden: [], disabled: [] };

async function setup({ file, report = () => CLEAN, drawable = true }: {
  file?: CabinetFile; report?: (values: StatedValues) => ValueReport; drawable?: boolean;
} = {}) {
  const { scene, occurrence } = await openCabinet(file);
  const evaluator = new CabinetEvaluator();
  /** The width the 3D view draws; null is the geometry of the file. */
  const drawn: (number | null)[] = [];
  const checked: StatedValues[] = [];
  let ended = false;
  const preview: OccurrencePreview = {
    show: async (meshes) => { drawn.push(meshes && Math.round(reach(meshes as { positions: Float32Array }[]) * 1000)); return drawable; },
    dispose: () => { ended = true; },
  };
  const session = openPanelSession(scene, occurrence, {
    evaluator, preview,
    checker: { check: async (_open: OpenDefinition, values: StatedValues) => { checked.push(values); return report(values); } },
  });
  const settled = async () => {
    for (let turn = 0; turn < 200 && session.getState().status.is === 'busy'; turn++) await new Promise((resolve) => setImmediate(resolve));
    return session.getState();
  };
  await settled();
  return { session, preview, evaluator, drawn, checked, settled, ended: () => ended };
}

it('ifcx-param#95 opening checks the values of the file and evaluates nothing', async () => {
  const { session, evaluator, drawn, checked } = await setup({ file: { own: { width: 0.9 } } });
  assert.deepEqual([session.getState().status, session.getState().view], [{ is: 'file' }, 'file']);
  assert.deepEqual(checked, [{ width: 0.9, depth: 0.4 }]);
  assert.deepEqual([evaluator.asked, drawn], [[], []]);
  const lock = (id: string) => session.lock(session.definition.inputs.find((input) => input.id === id)!);
  assert.deepEqual([lock('depth'), lock('width')], ['type', undefined]);
});

it('ifcx-param#95 a change is drawn as a preview, and the values of the file bring back its geometry', async () => {
  const { session, evaluator, drawn, settled } = await setup({ file: { own: { width: 0.6 } } });
  session.set({ width: 0.9 });
  assert.equal(session.getState().status.is, 'busy');
  assert.deepEqual([(await settled()).status, session.getState().view], [{ is: 'shown' }, 'current']);
  assert.deepEqual(evaluator.asked, [{ width: 0.9, depth: 0.4 }]);
  session.set({ width: 0.6 });
  assert.equal(session.getState().view, 'file', 'typing the original value clears the preview immediately');
  assert.deepEqual([(await settled()).status, session.getState().view], [{ is: 'file' }, 'file']);
  assert.deepEqual(drawn, [900, null]);
  assert.equal(evaluator.asked.length, 1);
});

it('ifcx-param#95 reset clears a drawn preview without waiting for the next evaluation', async () => {
  const { session, evaluator, drawn, settled } = await setup();
  session.set({ width: 0.9 });
  assert.equal((await settled()).status.is, 'shown');
  let release!: () => void;
  evaluator.gate = new Promise<void>((resolve) => { release = resolve; });
  session.set({ width: 1.2 });
  for (let turn = 0; turn < 200 && evaluator.asked.length < 2; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(evaluator.asked.length, 2);
  session.reset();
  assert.deepEqual([session.getState().view, drawn], ['file', [900, null]]);
  release();
  assert.deepEqual([(await settled()).status.is, drawn], ['file', [900, null]]);
});

it('ifcx-param#95 reset drops the previous edit’s field locks even if the new check fails', async () => {
  let fail = false;
  const { session, settled } = await setup({
    file: { own: { shelves: 3 } },
    report: ({ shelves }) => {
      if (fail) throw new Error('worker stopped');
      return { ...CLEAN, disabled: shelves === 0 ? ['gap'] : [] };
    },
  });
  const gap = session.definition.inputs.find((input) => input.id === 'gap')!;
  session.set({ shelves: 0 });
  await settled();
  assert.equal(session.lock(gap), 'disabled');

  fail = true;
  session.reset();
  assert.equal(session.getState().values.shelves, 3);
  assert.equal(session.lock(gap), undefined, 'the old report cannot describe the restored values');
  assert.equal((await settled()).status.is, 'failed');
  assert.equal(session.lock(gap), undefined);
  session.dispose();
});

it('ifcx-param#95 checking file values distinguishes a watchdog from a worker failure', async () => {
  const stopped = await setup({ report: () => ({ ...CLEAN, pending: 'fuel' }) });
  const failed = await setup({ report: () => { throw new Error('trap'); } });
  assert.deepEqual(stopped.session.getState().status, { is: 'stopped', message: 'fuel' });
  assert.deepEqual(failed.session.getState().status, { is: 'failed', message: 'trap' });
  for (const { session, evaluator } of [stopped, failed]) {
    assert.deepEqual([session.getState().view, session.getState().changed, evaluator.asked], ['file', false, []]);
  }
});

it('ifcx-param#95 values that are refused keep the last valid geometry and say so', async () => {
  const report = ({ width, shelves }: StatedValues): ValueReport => ({
    ...CLEAN, failedChecks: shelves === 5 ? ['shelfSpace'] : width === 1.2 ? ['wide'] : [],
    problems: shelves === 9 ? [{ code: 'range', input: 'shelves', message: 'range' }] : [],
  });
  const { session, evaluator, drawn, settled } = await setup({ report });
  session.set({ width: 1.2 });
  assert.equal((await settled()).status.is, 'shown', 'a warning does not stop a preview');
  for (const [values, misses] of [[{ shelves: 5 }, []], [{ shelves: 9 }, []], [{ shelves: 1, width: 0.65 }, ['sizes']]] as const) {
    session.set(values);
    const { status, view, misses: found } = await settled();
    assert.deepEqual([status.is, view, [...found]], ['invalid', 'earlier', misses], JSON.stringify(values));
  }
  session.setUnreadable('gap', 'wide');
  session.set({ width: 0.9 });
  assert.deepEqual([(await settled()).status.is, [...session.getState().unreadable]], ['invalid', [['gap', 'wide']]]);
  assert.deepEqual([drawn, evaluator.asked.length], [[1200], 1]);
  session.set({ gap: undefined });
  assert.equal((await settled()).status.is, 'shown');
  assert.deepEqual(evaluator.asked.at(-1), { depth: 0.4, shelves: 1, width: 0.9 });
});

it('ifcx-param#95 the newest change replaces the waiting one, and a late result is not drawn', async () => {
  const { session, evaluator, drawn, settled } = await setup();
  let open!: () => void;
  evaluator.gate = new Promise<void>((resolve) => { open = resolve; });
  session.set({ width: 0.9 });
  while (!evaluator.asked.length) await new Promise((resolve) => setImmediate(resolve));
  session.set({ width: 0.3 });
  session.set({ width: 1.2 });
  assert.equal(evaluator.asked.length, 1, 'one evaluation at a time');
  open();
  await settled();
  assert.deepEqual(evaluator.asked.map(({ width }) => width), [0.9, 1.2]);
  assert.deepEqual([drawn, session.getState().view], [[1200], 'current']);
});

it('ifcx-param#95 a stopped check, a stopped or failed evaluation and an undrawable result are told apart', async () => {
  const stopped = await setup({ report: ({ width }) => (width === 0.9 ? { ...CLEAN, pending: 'fuel' } : CLEAN) });
  stopped.session.set({ width: 0.9 });
  assert.deepEqual((await stopped.settled()).status, { is: 'stopped', message: 'fuel' });
  assert.deepEqual(stopped.evaluator.asked, []);
  stopped.evaluator.answer = { status: 'pending', message: 'too long' };
  stopped.session.set({ width: 1.2 });
  assert.deepEqual((await stopped.settled()).status, { is: 'stopped', message: 'too long' });
  stopped.evaluator.answer = { status: 'failed', message: 'no solid', code: 'kernel' };
  stopped.session.set({ width: 0.3 });
  assert.deepEqual([(await stopped.settled()).status, stopped.session.getState().view], [{ is: 'failed', message: 'no solid', code: 'kernel' }, 'file']);
  const hidden = await setup({ drawable: false });
  hidden.session.set({ width: 0.9 });
  assert.deepEqual([(await hidden.settled()).status, hidden.session.getState().view], [{ is: 'undrawable' }, 'file']);
});

it('ifcx-param#95 ending the session ends its preview, also while an evaluation runs', async () => {
  const { session, evaluator, drawn, ended } = await setup();
  let open!: () => void;
  evaluator.gate = new Promise<void>((resolve) => { open = resolve; });
  session.set({ width: 0.9 });
  while (!evaluator.asked.length) await new Promise((resolve) => setImmediate(resolve));
  session.dispose();
  open();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([ended(), drawn], [true, []]);
});

it('ifcx-param#95 without a type every value can be changed, and reset returns to the file', async () => {
  const { session, settled, evaluator } = await setup({ file: { typed: false, own: { width: 0.9, depth: 0.4 } } });
  assert.deepEqual(session.definition.inputs.filter((input) => session.lock(input)), []);
  session.set({ depth: 0.5 });
  assert.equal((await settled()).status.is, 'shown');
  assert.deepEqual(evaluator.asked, [{ depth: 0.5, width: 0.9 }]);
  session.reset();
  assert.deepEqual([(await settled()).status.is, session.getState().values], ['file', { width: 0.9, depth: 0.4 }]);
});

it('ifcx-param#95 says that the view has the geometry of the file when a preview could not follow its model', async () => {
  const { session, preview, settled } = await setup();
  const seen = () => { const { status, view } = session.getState(); return [status.is, view]; };
  session.set({ width: 0.9 });
  await settled();
  preview.onRedraw!(true);
  assert.deepEqual(seen(), ['shown', 'current']);
  preview.onRedraw!(false);
  assert.deepEqual(seen(), ['undrawable', 'file']);
  preview.onRedraw!(true);
  assert.deepEqual(seen(), ['shown', 'current']);
  session.setUnreadable('width', 'wide');
  await settled();
  preview.onRedraw!(false);
  assert.deepEqual(seen(), ['invalid', 'file']);
});

it('ifcx-param#95 a body the file does not mark as evaluated is a reason up front', async () => {
  const { session } = await setup({ file: { baked: false } });
  assert.equal(session.occurrence.fault?.code, 'authoredChild');
  assert.deepEqual(new Set(session.definition.inputs.map((input) => session.lock(input))), new Set(['fault']));
});

it('#15913 preview without a draft can still omit an optional value stated by the file', async () => {
  const { session, checked, settled } = await setup({ file: { own: { gap: 0.02 } } });
  session.set({ gap: undefined });
  assert.equal((await settled()).status.is, 'shown');
  assert.equal(Object.hasOwn(checked.at(-1)!, 'gap'), false);
  session.dispose();
});
