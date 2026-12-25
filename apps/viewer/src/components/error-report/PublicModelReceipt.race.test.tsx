/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { settleReportWork as settle } from '@/test/error-report-timing.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import type { ReportReceipt } from '@ifc-lite/report-contract';
import { registerLocale, setLocale } from '@/i18n';
import de from '@/i18n/locales/de';
import { cleanup, click, render, renderCommits } from '@/test/render.js';
import { ReportClient } from '@/services/error-reports/client';
import { PublicModelReceipt } from './PublicModelReceipt';

afterEach(async () => {
  // Failure paths must not leave an abort-ignoring transport or React act
  // continuation waiting when the next case mounts its independent parent.
  try { cleanup(); }
  finally {
    act(() => setLocale('en'));
    const remaining = [...pendingResponses];
    await act(async () => {
      for (const response of remaining) response.resolve(Response.json({ message: 'Test cleanup' }, { status: 503 }));
      await Promise.all(remaining.map(response => response.promise));
    });
  }
});
const token = 'a'.repeat(64);
const available: ReportReceipt = { id: 'owned', status: 'published', publicModel: {
  state: 'available', downloadUrl: `/api/reports/public/${token}`,
} };
const withdrawn: ReportReceipt = { ...available, publicModel: { state: 'withdrawn' } };
interface DeferredResponse { promise: Promise<Response>; resolve: (value: Response) => void }
const pendingResponses = new Set<DeferredResponse>();
function deferred(): DeferredResponse {
  let complete!: (value: Response) => void;
  const promise = new Promise<Response>(done => { complete = done; });
  const response: DeferredResponse = { promise, resolve(value: Response) { pendingResponses.delete(response); complete(value); } };
  pendingResponses.add(response);
  return response;
}
function button(text: string) {
  const element = [...document.querySelectorAll('button')].find(node => node.textContent === text);
  if (!element) assert.fail(`button ${text}`); return element;
}
function mount(client: ReportClient) {
  let update!: (receipt: ReportReceipt) => void;
  const changes: ReportReceipt[] = [];
  function Parent() {
    const [receipt, setReceipt] = useState(available); update = setReceipt;
    return <PublicModelReceipt receipt={receipt} client={client} onChange={next => { changes.push(next); setReceipt(next); }} />;
  }
  render(<Parent />);
  return { changes, update: (receipt: ReportReceipt) => act(() => update(receipt)) };
}
function assertWithdrawn() {
  assert.equal(Boolean(document.querySelector('a[href*="/public/"]')), false);
  assert.ok(document.body.textContent?.includes('New downloads are blocked'));
  assert.equal(Boolean(document.querySelector('button')), false, 'Withdrawn model has no status or withdrawal controls');
}

// #7495 review4267322932: obsolete transport success AND failure must not
// replace an authoritative same-report withdrawal received through parent props.
for (const outcome of ['success', 'error'] as const) test(`#7495 stale public GET ${outcome} cannot resurrect a withdrawn parent receipt`, async () => {
  const old = deferred(); const observed: { signal?: AbortSignal | null } = {};
  const client = new ReportClient(async (_url, options) => { observed.signal = options?.signal; return old.promise; });
  const ui = mount(client);
  click(button('Check public model status'));
  ui.update(withdrawn);
  assert.equal(observed.signal?.aborted, true, 'Superseded GET is aborted');
  assertWithdrawn();
  old.resolve(outcome === 'success' ? Response.json(available) : Response.json({ message: 'Obsolete response' }, { status: 503 }));
  await settle();
  assertWithdrawn();
  assert.equal(ui.changes.length, 0, 'An abort-ignoring transport cannot publish a stale result');
  assert.equal(Boolean(document.querySelector('[role="alert"]')), false, 'Obsolete error is ignored');
});

test('#7495 confirmed withdrawal survives concurrent parent refresh and a later available snapshot, then resets for another report', async () => {
  const deletion = deferred(); const observed: { signal?: AbortSignal | null } = {};
  const calls: string[] = [];
  const client = new ReportClient(async (url, options) => {
    calls.push(`${options?.method} ${String(url)}`); observed.signal = options?.signal; return deletion.promise;
  });
  const ui = mount(client);
  click(button('Stop public model sharing'));
  assert.equal(calls.length, 0);
  click(button('Confirm stop public sharing'));
  assert.deepEqual(calls, ['DELETE /api/reports/owned/public-model']);
  ui.update({ ...available }); // A parent GET completed while authoritative DELETE is in flight.
  assert.equal(observed.signal?.aborted, false, 'Same-report refresh does not discard authoritative withdrawal');
  deletion.resolve(Response.json(withdrawn));
  await settle();
  assert.equal(ui.changes.length, 1);
  assert.equal(ui.changes[0]?.publicModel?.state, 'withdrawn');
  assertWithdrawn();
  ui.update({ ...available }); // A second, older parent snapshot arrives after confirmation.
  assertWithdrawn();
  ui.update({ ...available, id: 'another' });
  assert.ok(Boolean(document.querySelector(`a[href="/api/reports/public/${token}"]`)), 'Different report resets terminal withdrawal');
  assert.equal(button('Check public model status').disabled, false);
});

test('#7495 obsolete GET completion cannot clear a newer report pending request', async () => {
  const first = deferred(); const second = deferred();
  const client = new ReportClient(async url => String(url).endsWith('/owned') ? first.promise : second.promise);
  const ui = mount(client);
  click(button('Check public model status'));
  ui.update({ ...available, id: 'another' });
  click(button('Check public model status'));
  first.resolve(Response.json(available));
  await settle();
  assert.equal(button('Check public model status').disabled, true, 'Newer request retains its busy ownership');
  assert.equal(ui.changes.length, 0);
  second.resolve(Response.json({ ...withdrawn, id: 'another' }));
  await settle();
  assertWithdrawn();
  assert.deepEqual(ui.changes.map(receipt => receipt.id), ['another']);
});


test('#7495 private deletion remains terminal across an older same-report available snapshot', () => {
  const ui = mount(new ReportClient(async () => { throw new Error('No request expected'); }));
  ui.update({ id: 'owned', status: 'deleted' });
  assert.equal(Boolean(document.querySelector('section')), false);
  ui.update({ ...available });
  assert.equal(Boolean(document.querySelector('section')), false, 'Old available snapshot cannot restore deleted report controls');
  ui.update({ ...available, id: 'another' });
  assert.ok(Boolean(document.querySelector(`a[href="/api/reports/public/${token}"]`)), 'Different report resets deletion terminal state');
});

test('#7495 pending public DELETE cannot reopen a privately deleted report after stale parent refresh', async () => {
  const deletion = deferred(); const observed: { signal?: AbortSignal | null } = {};
  const client = new ReportClient(async (_url, options) => { observed.signal = options?.signal; return deletion.promise; });
  const ui = mount(client);
  click(button('Stop public model sharing'));
  click(button('Confirm stop public sharing'));
  ui.update({ id: 'owned', status: 'deleted' });
  assert.equal(observed.signal?.aborted, true, 'Private deletion invalidates pending public withdrawal');
  ui.update({ ...available });
  assert.equal(Boolean(document.querySelector('section')), false);
  deletion.resolve(Response.json(withdrawn));
  await settle();
  assert.equal(Boolean(document.querySelector('section')), false, 'Late public DELETE cannot reopen deleted report');
  assert.equal(ui.changes.length, 0, 'Obsolete public receipt never updates parent');
  ui.update({ ...available, id: 'another' });
  assert.equal(button('Check public model status').disabled, false);
});

test('#12305 switching report clears prior error, confirm prompt, and pending busy state before the first commit', async () => {
  const pendingGet = deferred();
  let calls = 0;
  const client = new ReportClient(async () => {
    calls += 1;
    if (calls === 1) return Response.json({ message: 'Transient report error' }, { status: 503 });
    return pendingGet.promise;
  });
  const snapshot = (el: HTMLElement) => ({
    alertText: el.querySelector('[role="alert"]')?.textContent ?? null,
    confirming: [...el.querySelectorAll('button')].some(b => b.textContent === 'Confirm stop public sharing'),
    checkDisabled: [...el.querySelectorAll('button')].find(b => b.textContent === 'Check public model status')?.disabled ?? false,
  });
  const ui = renderCommits(
    <PublicModelReceipt receipt={available} client={client} onChange={() => {}} />,
    snapshot,
  );

  // Trigger an error and open the withdraw confirmation on the first report.
  click(button('Check public model status'));
  await settle();
  click(button('Stop public model sharing'));
  assert.equal(snapshot(ui.container).alertText, 'Transient report error');
  assert.equal(snapshot(ui.container).confirming, true);

  // Switching to another report must clear error and confirm before the first commit.
  const switchCommits = ui.rerender(
    <PublicModelReceipt receipt={{ ...available, id: 'another' }} client={client} onChange={() => {}} />,
  );
  assert.ok(switchCommits.length > 0);
  assert.deepEqual(
    switchCommits[0],
    { alertText: null, confirming: false, checkDisabled: false },
    'first commit for another report must not flash prior error or confirm prompt',
  );

  // Start a pending GET on report 'another', then switch to 'third': busy must clear on commit 0.
  click(button('Check public model status'));
  assert.equal(snapshot(ui.container).checkDisabled, true);
  const busyCommits = ui.rerender(
    <PublicModelReceipt receipt={{ ...available, id: 'third' }} client={client} onChange={() => {}} />,
  );
  assert.ok(busyCommits.length > 0);
  assert.equal(busyCommits[0].checkDisabled, false, 'first commit for a new report must not flash stale busy state');
  pendingGet.resolve(Response.json(available));
  await settle();
});

test('#14910 unconfirmed public model status renders the localized German refusal alert without updating parent', async () => {
  registerLocale('de', de);
  act(() => setLocale('de'));
  try {
    const client = new ReportClient(async () => Response.json({ ...available, id: 'wrong-id' }));
    const ui = mount(client);
    click(button('Status des öffentlichen Modells überprüfen'));
    await settle();
    assert.equal(
      document.querySelector('[role="alert"]')?.textContent,
      'Der Stand des öffentlichen Modells wurde nicht bestätigt. Bitte erneut versuchen.',
    );
    assert.equal(ui.changes.length, 0);
  } finally {
    act(() => setLocale('en'));
  }
});
