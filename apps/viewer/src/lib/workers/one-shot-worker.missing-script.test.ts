/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14702: a worker whose own script is missing fires a plain error event; a crash fires an ErrorEvent, whatever it says.
 * Seen in Chromium, Firefox and WebKit, also for a missing import of the script and an HTML page in its place.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { resolve as translate } from '@/i18n/registry';
import { buildSiteContextInWorker, __setSiteContextWorkerFactoryForTest, type SiteContextWorkerLike } from '@/lib/site-context/site-context-client';
import type { SiteContextBuildRequest } from '@/lib/site-context/site-context-job';
import { getDeploymentNotice, __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { settle } from '@/test/render.js';
import { oneShotWorkerRun, type OneShotWorkerLike } from './one-shot-worker.js';

afterEach(async () => {
  await settle();
  __setSiteContextWorkerFactoryForTest(null);
  __resetStaleDeploymentForTests();
});

const request: SiteContextBuildRequest = { centre: { x: 2_600_000, y: 1_200_000 }, radius: 200, categories: ['terrain'], imagery: false } as unknown as SiteContextBuildRequest;

describe('#14702 the worker script is missing', () => {
  it('Swiss surroundings: the message says that a file could not be loaded, not that something crashed, and the site is asked for a newer version', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const worker: SiteContextWorkerLike = { onmessage: null, onerror: null, postMessage() {}, terminate() {} };
    __setSiteContextWorkerFactoryForTest(() => worker);
    const build = buildSiteContextInWorker(request, { onCategory() {} });
    worker.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(build, { name: 'SiteContextBuildError', message: translate('viewerShell.missingFile.message') });
    await settle();
    assert.equal(site.mock.callCount(), 1);
    assert.equal(getDeploymentNotice(), null, 'the panel shows the message; no second one');
  });

  const run = (worker: OneShotWorkerLike<string>) => oneShotWorkerRun<OneShotWorkerLike<string>, string, never>({
    createWorker: () => worker, createStartError: (error) => error,
    createCrashError: ({ message }) => new Error(message || 'crashed'), onMessage() {}, post() {},
  });

  it('a crash stays a crash, with a text or without', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const named: OneShotWorkerLike<string> = { onmessage: null, onerror: null, terminate() {} };
    const first = run(named);
    named.onerror?.(new ErrorEvent('error', { message: 'out of memory' }));
    await assert.rejects(first, { message: 'out of memory' });

    const silent: OneShotWorkerLike<string> = { onmessage: null, onerror: null, terminate() {} };
    const second = run(silent);
    silent.onerror?.(new ErrorEvent('error'));
    await assert.rejects(second, { message: 'crashed' });
    assert.equal(site.mock.callCount(), 0);
  });
});
