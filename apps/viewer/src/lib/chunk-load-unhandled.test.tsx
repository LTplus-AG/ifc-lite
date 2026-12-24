/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refs #15117, #15118, #15119, #15120:
 * Imperative dynamic imports that previously had no error handling must not
 * emit unhandled rejections, must surface the shared outdated-file recovery
 * notice without losing open work, and must report once to PostHog with chunk
 * and build metadata.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { posthog } from './analytics.js';
import { __setChunkReloadPendingForTests, installChunkVersionSkewRecovery } from './chunk-version-skew.js';
import { __resetStaleDeploymentForTests } from './stale-deployment.js';

let flowAiAttempts = 0;
let failFlowAiOnce = true;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? '';
    if (/\/finishMeasureSequence\.ts/.test(parent) && specifier === '@/components/ui/toast') {
      throw new TypeError('Importing a module script failed.');
    }
    if (/\/surface-command-registry\.ts/.test(parent) && specifier === '@/lib/site-context/site-context-command') {
      throw new TypeError('Failed to fetch dynamically imported module: https://www.ifclite.com/assets/site-context-command.js');
    }
    if (/\/surface-commands-workspace\.ts/.test(parent) && specifier === '@/lib/actions/copy-to-storeys-open') {
      throw new TypeError('error loading dynamically imported module: https://www.ifclite.com/assets/copy-to-storeys-open.js');
    }
    if (/\/lib\/flow\/runner\.ts/.test(parent) && specifier === '@ifc-lite/flow-nodes/ai') {
      flowAiAttempts += 1;
      if (failFlowAiOnce) {
        failFlowAiOnce = false;
        throw new TypeError('Importing a module script failed.');
      }
    }
    return nextResolve(specifier, context);
  },
});

const { toastTooFewPoints } = await import('@/store/finishMeasureSequence.js');
const { surfaceCommand } = await import('@/components/viewer/surface-command-registry.js');
const { ensureFlowAiNodes } = await import('@/lib/flow/runner.js');

const OWN = '/assets/dpl_own/main-aaaa.js';
const page = (entry: string) =>
  `<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" crossorigin src="${entry}"></script></head><body></body></html>`;

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
let site: () => Response | Promise<Response> = () => new Response(page('/assets/dpl_new/main-bbbb.js'));
const reload = mock.method(window.location, 'reload', () => {});

before(() => {
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', OWN);
  document.head.append(entry);
  installChunkVersionSkewRecovery();
});

beforeEach(() => {
  site = () => new Response(page('/assets/dpl_new/main-bbbb.js'));
  globalThis.fetch = (async () => site()) as typeof fetch;
  useViewerStore.setState(fixtureModels(fixtureModel('m')));
});

afterEach(async () => {
  await settle();
  cleanup();
  globalThis.fetch = realFetch;
  reload.mock.resetCalls();
  sessionStorage.clear();
  __setChunkReloadPendingForTests(null);
  __resetStaleDeploymentForTests();
  useViewerStore.setState(initial, true);
});

describe('previously unhandled dynamic imports recover cleanly and report once (#15117–#15120)', () => {
  it('finishMeasureSequence (Safari wording) catches, shows reload notice without losing open work, and reports once', async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));

    const captured: Array<{ error: unknown; props: Record<string, unknown> | undefined }> = [];
    t.mock.method(posthog, 'captureException', (error: unknown, props?: Record<string, unknown>) => {
      captured.push({ error, props });
      return undefined;
    });

    const ui = render(<StaleDeploymentNotice />);
    act(() => { toastTooFewPoints('polyline'); });
    await settle();

    assert.equal(unhandled.length, 0, 'must not leave an unhandled rejection');
    assert.equal(reload.mock.callCount(), 0, 'must not auto-reload over an open model');
    assert.ok(ui.querySelector('[role="alert"]')?.textContent?.includes(resolve('viewerShell.staleDeployment.notice')));
    assert.equal(captured.length, 1, 'reported once');
    assert.equal(captured[0].props?.lazy_chunk, 'ui/toast');
    assert.equal(captured[0].props?.error_kind, 'chunk_load_failed');
  });

  it('surface-command-registry site commands (Chrome wording) catch, show reload notice, and report once', async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));

    const captured: Array<{ error: unknown; props: Record<string, unknown> | undefined }> = [];
    t.mock.method(posthog, 'captureException', (error: unknown, props?: Record<string, unknown>) => {
      captured.push({ error, props });
      return undefined;
    });

    const ui = render(<StaleDeploymentNotice />);
    act(() => { surfaceCommand('view:site', 'palette').run({ surface: 'palette' }); });
    await settle();

    assert.equal(unhandled.length, 0, 'must not leave an unhandled rejection');
    assert.equal(reload.mock.callCount(), 0);
    assert.ok(ui.querySelector('[role="alert"]')?.textContent?.includes(resolve('viewerShell.staleDeployment.notice')));
    assert.equal(captured.length, 1, 'reported once');
    assert.equal(captured[0].props?.lazy_chunk, 'site-context-command');
    assert.equal(captured[0].props?.error_kind, 'chunk_load_failed');
  });

  it('surface-commands-workspace copy-to-storeys (Firefox wording) catches, shows reload notice, and reports once', async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));

    const captured: Array<{ error: unknown; props: Record<string, unknown> | undefined }> = [];
    t.mock.method(posthog, 'captureException', (error: unknown, props?: Record<string, unknown>) => {
      captured.push({ error, props });
      return undefined;
    });

    useViewerStore.setState({
      session: {
        entry: 1,
        modelId: 'm',
        storeyId: null,
        workplane: null,
        planeRaisedForRoof: false,
        planeHeightPinned: false,
        activeCommandId: null,
        phase: 'idle',
        snap: { profile: 'modeling' },
        sidebarRestore: { rightPanelCollapsed: true, activeRightPanel: null, rightPanelTabs: [], activeRightTab: null },
      },
    });

    const ui = render(<StaleDeploymentNotice />);
    act(() => { surfaceCommand('model:copy-to-storeys', 'palette').run({ surface: 'palette' }); });
    await settle();

    assert.equal(unhandled.length, 0, 'must not leave an unhandled rejection');
    assert.equal(reload.mock.callCount(), 0);
    assert.ok(ui.querySelector('[role="alert"]')?.textContent?.includes(resolve('viewerShell.staleDeployment.notice')));
    assert.equal(captured.length, 1, 'reported once');
    assert.equal(captured[0].props?.lazy_chunk, 'copy-to-storeys-open');
    assert.equal(captured[0].props?.error_kind, 'chunk_load_failed');
  });

  it('ensureFlowAiNodes clears its rejected promise so a retry succeeds', async () => {
    await assert.rejects(() => ensureFlowAiNodes(), /Importing a module script failed/);
    assert.equal(flowAiAttempts, 1);
    await ensureFlowAiNodes();
    assert.equal(flowAiAttempts, 2, 'retry must re-attempt the dynamic import instead of reusing a rejected promise');
  });
});
