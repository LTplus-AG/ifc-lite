/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refs #15117, #15118, #15119, #15120:
 * - One common PostHog fingerprint only for script-load failures across
 *   Safari, Chrome and Firefox, keeping which file failed and which build it was.
 * - Other TypeErrors and unrelated errors are never grouped under it.
 * - Caught dynamic-import failures go through the existing outdated-file
 *   recovery (`recoverMissingFile` / `StaleDeploymentNotice`) without losing
 *   open work or looping, and are reported to PostHog once (not zero times).
 */

import '@/test/setup-dom.js';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, Suspense, useEffect, useState, type ComponentType } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { scrubEvent } from './analytics-scrub.js';
import { posthog } from './analytics.js';
import { __setChunkReloadPendingForTests, installChunkVersionSkewRecovery } from './chunk-version-skew.js';
import * as lazyChunkModule from './lazy-chunk.js';
import { classifyLoadError, errorCaptureProps } from './load-errors.js';
import { __resetStaleDeploymentForTests } from './stale-deployment.js';
import { lazyToolComponent } from './viewport-ui/lazy-tool-component.js';

const OWN = '/assets/dpl_own/main-aaaa.js';
const page = (entry: string) =>
  `<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" crossorigin src="${entry}"></script></head><body></body></html>`;

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
let site: () => Response | Promise<Response> = () => new Response(page(OWN));
const reload = mock.method(window.location, 'reload', () => {});

type ExceptionEvent = { event: '$exception'; properties: Record<string, unknown> };

function makeExceptionEvent(value: string, type = 'TypeError', extraProps: Record<string, unknown> = {}): ExceptionEvent {
  return {
    event: '$exception',
    properties: {
      $exception_list: [{ type, value, mechanism: { handled: true } }],
      $exception_level: 'error',
      $current_url: 'https://www.ifclite.com/',
      app_version: '7.10.0',
      app_build_sha: '48ca4095f4',
      ...extraProps,
    },
  };
}

before(() => {
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', OWN);
  document.head.append(entry);
  installChunkVersionSkewRecovery();
});

beforeEach(() => {
  site = () => new Response(page(OWN));
  globalThis.fetch = (async () => site()) as typeof fetch;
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

describe('script-load failure grouping by engine wording (#15117–#15120)', () => {
  it('groups Safari wording under one common fingerprint while keeping chunk and build attribution', () => {
    const err = new TypeError('Importing a module script failed.');
    assert.equal(classifyLoadError(err), 'chunk_load_failed');
    const out = scrubEvent(makeExceptionEvent(err.message, 'TypeError', { lazy_chunk: 'site-context-command' }));
    assert.notEqual(out, null);
    assert.equal(out?.properties.error_kind, 'chunk_load_failed');
    assert.equal(out?.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
    assert.equal(out?.properties.$exception_level, 'error');
    assert.equal(out?.properties.lazy_chunk, 'site-context-command');
    assert.equal(out?.properties.app_version, '7.10.0');
    assert.equal(out?.properties.app_build_sha, '48ca4095f4');

    const mime = scrubEvent(makeExceptionEvent(
      "'text/html' is not a valid JavaScript MIME type for module script '/assets/dpl_old/Site-abcd.js'.",
    ));
    assert.equal(mime?.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
  });

  it('groups Chrome wording under the same fingerprint while keeping the failed script URL and build', () => {
    const msg = 'Failed to fetch dynamically imported module: https://www.ifclite.com/assets/dpl_old/SitePanel-AbCd1234.js';
    const err = new TypeError(msg);
    assert.equal(classifyLoadError(err), 'chunk_load_failed');
    const out = scrubEvent(makeExceptionEvent(msg, 'TypeError', { lazy_chunk: 'Site panel' }));
    assert.ok(out);
    assert.equal(out.properties.error_kind, 'chunk_load_failed');
    assert.equal(out.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
    assert.equal(out.properties.$exception_level, 'error');
    assert.equal((out.properties.$exception_list as Array<{ value: string }>)[0].value, msg);
    assert.equal(out.properties.lazy_chunk, 'Site panel');
    assert.equal(out.properties.app_build_sha, '48ca4095f4');

    const mime = scrubEvent(makeExceptionEvent(
      'Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of "text/html". Strict MIME type checking is enforced for module scripts per HTML spec.',
    ));
    assert.equal(mime?.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
  });

  it('groups Firefox wording under the same fingerprint while keeping the failed script URL and build', () => {
    const msg = 'error loading dynamically imported module: https://www.ifclite.com/assets/dpl_old/SitePanel-AbCd1234.js';
    const err = new TypeError(msg);
    assert.equal(classifyLoadError(err), 'chunk_load_failed');
    const out = scrubEvent(makeExceptionEvent(msg, 'TypeError', { lazy_chunk: 'Site panel' }));
    assert.notEqual(out, null);
    assert.equal(out?.properties.error_kind, 'chunk_load_failed');
    assert.equal(out?.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
    assert.equal(out?.properties.$exception_level, 'error');
    assert.equal((out?.properties.$exception_list as Array<{ value: string }>)[0].value, msg);
    assert.equal(out?.properties.app_build_sha, '48ca4095f4');

    assert.equal(classifyLoadError(new TypeError('error loading dynamically imported module')), 'chunk_load_failed');
  });

  it('does NOT group other TypeErrors or unrelated errors mentioning the wording', () => {
    for (const msg of [
      "Cannot read properties of undefined (reading 'default')",
      'openSiteContext is not a function',
      "Cannot destructure property 'openSiteWorkspace' of 'undefined' as it is undefined.",
      "The requested module './ok.js' does not provide an export named 'q'",
      "Importing binding name 'q' is not found.",
      'Upload failed: Importing a module script failed.',
      'Failed to fetch dynamically imported module: https://www.ifclite.com/assets/x.js while retrying',
      'Unable to preload CSS for https://www.ifclite.com/assets/panel.css',
    ]) {
      const out = scrubEvent(makeExceptionEvent(msg));
      assert.equal(out?.properties.error_kind, undefined, `must not classify: ${msg}`);
      assert.equal(out?.properties.$exception_fingerprint, undefined, `must not fingerprint: ${msg}`);
    }

    // Network fetch and WASM binary errors keep their own buckets.
    assert.equal(classifyLoadError(new TypeError('Failed to fetch')), 'network_unavailable');
    assert.equal(
      classifyLoadError(new TypeError('Failed to fetch dynamically imported module: https://www.ifclite.com/assets/ifc-lite_bg-AbCd.wasm')),
      'wasm_engine_load',
    );
  });

  it('rejects malformed WebKit MIME messages and non-synthetic plain Errors on bare wordings', () => {
    for (const msg of [
      "'text/html' is not a valid JavaScript MIME type for module script 'not-a-url,https://other.example/x'",
      "'text/html' is not a valid JavaScript MIME type for module script '/assets/a.js,https://other.example/x'",
      "'arbitrary\nmultiline\" is not a valid JavaScript MIME type",
    ]) {
      assert.equal(classifyLoadError(new TypeError(msg)), 'unknown', `must reject malformed WebKit MIME: ${msg}`);
      const out = scrubEvent(makeExceptionEvent(msg));
      assert.equal(out?.properties.error_kind, undefined, `must not classify: ${msg}`);
      assert.equal(out?.properties.$exception_fingerprint, undefined, `must not fingerprint: ${msg}`);
    }

    // A non-synthetic plain Error (`new Error(...)`) is an application wrapper, not a browser TypeError.
    assert.equal(classifyLoadError(new Error('Importing a module script failed.')), 'unknown');
    const nonSyntheticEvent: ExceptionEvent = {
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'Error', value: 'Importing a module script failed.', mechanism: { handled: false, synthetic: false } }],
        $exception_level: 'error',
        $current_url: 'https://www.ifclite.com/',
      },
    };
    const nonSynthetic = scrubEvent(nonSyntheticEvent);
    assert.equal(nonSynthetic?.properties.error_kind, undefined);
    assert.equal(nonSynthetic?.properties.$exception_fingerprint, undefined);

    // PostHog's synthetic Error carrier (missing stack / string-built) still groups.
    const syntheticEvent: ExceptionEvent = {
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'Error', value: 'Importing a module script failed.', mechanism: { handled: false, synthetic: true } }],
        $exception_level: 'error',
        $current_url: 'https://www.ifclite.com/',
      },
    };
    const synthetic = scrubEvent(syntheticEvent);
    assert.equal(synthetic?.properties.error_kind, 'chunk_load_failed');
    assert.equal(synthetic?.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
  });
});

describe('caught chunk load failures report once and use outdated-file recovery (#15117–#15120)', () => {
  it('reports a caught script failure to PostHog once (not zero, not twice) with chunk and build metadata, without losing open edits', async (t) => {
    const handler = (lazyChunkModule as typeof lazyChunkModule & {
      handleChunkImportError?: (error: unknown, chunk: string) => void;
    }).handleChunkImportError;
    assert.equal(typeof handler, 'function', 'lazy-chunk exports handleChunkImportError');

    site = () => new Response(page('/assets/dpl_new/main-bbbb.js'));
    useViewerStore.setState(fixtureModels(fixtureModel('m')));

    const captured: Array<{ error: unknown; props: Record<string, unknown> | undefined }> = [];
    t.mock.method(posthog, 'captureException', (error: unknown, props?: Record<string, unknown>) => {
      captured.push({ error, props });
      return undefined;
    });

    const ui = render(<StaleDeploymentNotice />);
    const safariError = new TypeError('Importing a module script failed.');

    act(() => {
      handler!(safariError, 'site-context-command');
      // A second capture of the same error object must still report once.
      lazyChunkModule.captureUnavailableChunk(safariError, 'site-context-command');
    });
    await settle();

    // Open model stays untouched: no automatic reload, user sees clear notice + Reload button.
    assert.equal(reload.mock.callCount(), 0, 'must not auto-reload over an open model');
    const alert = ui.querySelector('[role="alert"]');
    assert.ok(alert?.textContent?.includes(resolve('viewerShell.staleDeployment.notice')));
    assert.ok(alert?.textContent?.includes(resolve('viewerShell.chunkError.reload')));

    // Reported to PostHog exactly once, carrying file + build metadata and common fingerprint after scrub.
    assert.equal(captured.length, 1, 'caught failure must be reported exactly once');
    const props = captured[0].props ?? {};
    assert.equal(props.lazy_chunk, 'site-context-command');
    assert.equal(props.error_kind, 'chunk_load_failed');
    assert.equal(typeof props.app_version, 'string');
    assert.equal(typeof props.app_build_sha, 'string');
    const scrubbed = scrubEvent(makeExceptionEvent(safariError.message, 'TypeError', props));
    assert.equal(scrubbed?.properties.$exception_fingerprint, 'ifc-lite:chunk_load_failed');
    assert.equal(scrubbed?.properties.lazy_chunk, 'site-context-command');
    assert.equal(scrubbed?.properties.app_build_sha, props.app_build_sha);
  });

  it('lazyToolComponent handles Safari, Chrome and Firefox load failures without looping, reports once, and recovers on explicit retry', async (t) => {
    site = () => new Response(page('/assets/dpl_new/main-bbbb.js'));
    useViewerStore.setState(fixtureModels(fixtureModel('m')));

    const wordings: ReadonlyArray<[string, string]> = [
      ['Safari', 'Importing a module script failed.'],
      ['Chrome', 'Failed to fetch dynamically imported module: https://www.ifclite.com/assets/SectionToolbar-1234.js'],
      ['Firefox', 'error loading dynamically imported module: https://www.ifclite.com/assets/SectionToolbar-1234.js'],
    ];

    for (const [engine, wording] of wordings) {
      const captured: Array<{ error: unknown; props: Record<string, unknown> | undefined }> = [];
      const spy = t.mock.method(posthog, 'captureException', (error: unknown, props?: Record<string, unknown>) => {
        captured.push({ error, props });
        return undefined;
      });
      try {
        const err = new TypeError(wording);
        let attempts = 0;
        let allowRetry = false;
        const Recovered: ComponentType = () => <div data-testid="tool-recovered">recovered</div>;
        const UnexpectedRetry: ComponentType = () => <div data-testid="unexpected-retry" />;
        const tool = lazyToolComponent(() => {
          attempts += 1;
          if (attempts === 1) return Promise.reject(err);
          if (allowRetry) return Promise.resolve(Recovered);
          // Return a successful sentinel on any unexpected second attempt so an unfixed loop fails assertions immediately instead of hanging.
          return Promise.resolve(UnexpectedRetry);
        }, 'SectionToolbar');

        const ui = render(
          <>
            <StaleDeploymentNotice />
            <div data-testid="alive">viewer-alive</div>
            <Suspense fallback={null}>
              <tool.Component />
            </Suspense>
          </>,
        );
        await settle();

        assert.equal(ui.querySelector('[data-testid="alive"]')?.textContent, 'viewer-alive', `${engine}: viewer stays mounted`);
        assert.equal(ui.querySelector('[data-testid="unexpected-retry"]'), null, `${engine}: must not loop while mounted`);
        assert.equal(attempts, 1, `${engine}: no retry loop while mounted`);
        assert.equal(reload.mock.callCount(), 0, `${engine}: no auto-reload over open model`);
        assert.ok(ui.querySelector('[role="alert"]')?.textContent?.includes(resolve('viewerShell.staleDeployment.notice')), `${engine}: notice shown`);
        assert.equal(captured.length, 1, `${engine}: reported once`);
        assert.equal(captured[0].props?.lazy_chunk, 'SectionToolbar', `${engine}: names failed chunk`);
        assert.equal(errorCaptureProps(err).error_kind, 'chunk_load_failed', `${engine}: classified`);

        // Unmounting clears the failed state so an explicit re-open retries and recovers.
        cleanup();
        allowRetry = true;
        const retried = render(
          <Suspense fallback={null}>
            <tool.Component />
          </Suspense>,
        );
        await settle();
        assert.equal(attempts, 2, `${engine}: explicit re-open retries once`);
        assert.equal(retried.querySelector('[data-testid="tool-recovered"]')?.textContent, 'recovered', `${engine}: recovered component renders`);
      } finally {
        spy.mock.restore();
        cleanup();
        __resetStaleDeploymentForTests();
      }
    }
  });

  it('lazyToolComponent unmounting while load is in flight shows Suspense fallback and does not poison re-open', async (t) => {
    site = () => new Response(page('/assets/dpl_new/main-bbbb.js'));
    useViewerStore.setState(fixtureModels(fixtureModel('m')));
    t.mock.method(posthog, 'captureException', () => undefined);

    let attempts = 0;
    let rejectFirst: ((reason: unknown) => void) | undefined;
    const Recovered: ComponentType = () => <div data-testid="tool-recovered">recovered</div>;
    const tool = lazyToolComponent(() => {
      attempts += 1;
      if (attempts === 1) {
        return new Promise<ComponentType>((_resolve, reject) => { rejectFirst = reject; });
      }
      return Promise.resolve(Recovered);
    }, 'SectionToolbar');

    const first = render(
      <Suspense fallback={<div data-testid="loading-fallback">loading</div>}>
        <tool.Component />
      </Suspense>,
    );
    await settle();
    assert.equal(attempts, 1);
    assert.equal(first.querySelector('[data-testid="loading-fallback"]')?.textContent, 'loading', 'Suspense fallback shows while in flight');

    // Unmount BEFORE the in-flight promise rejects.
    cleanup();
    rejectFirst?.(new TypeError('Importing a module script failed.'));
    await settle();

    // Re-opening later must retry and mount the recovered component instead of being poisoned.
    const second = render(
      <Suspense fallback={<div data-testid="loading-fallback">loading</div>}>
        <tool.Component />
      </Suspense>,
    );
    await settle();
    assert.equal(attempts, 2, 're-open after in-flight unmount must retry load');
    assert.equal(second.querySelector('[data-testid="tool-recovered"]')?.textContent, 'recovered');
  });

  it('lazyToolComponent inside ChunkErrorBoundary preserves lazy_chunk_boundary context', async (t) => {
    site = () => new Response(page('/assets/dpl_new/main-bbbb.js'));
    useViewerStore.setState(fixtureModels(fixtureModel('m')));

    const captured: Array<{ error: unknown; props: Record<string, unknown> | undefined }> = [];
    t.mock.method(posthog, 'captureException', (error: unknown, props?: Record<string, unknown>) => {
      captured.push({ error, props });
      return undefined;
    });
    // Suppress React's expected error-boundary console noise during the test.
    t.mock.method(console, 'error', () => {});

    let attempts = 0;
    const UnexpectedRetry: ComponentType = () => <div data-testid="unexpected-retry" />;
    const tool = lazyToolComponent(() => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new TypeError('Importing a module script failed.'));
      // Return a sentinel on any unexpected second attempt so an unfixed boundary retry loop fails immediately instead of hanging.
      return Promise.resolve(UnexpectedRetry);
    }, 'SectionToolbar');

    const ui = render(
      <ChunkErrorBoundary label="Site panel">
        <Suspense fallback={null}>
          <tool.Component />
        </Suspense>
      </ChunkErrorBoundary>,
    );
    await settle();

    assert.equal(attempts, 1, 'must not loop inside ChunkErrorBoundary');
    assert.equal(ui.querySelector('[data-testid="unexpected-retry"]'), null, 'must not render sentinel retry');
    assert.ok(ui.querySelector('[role="alert"]'), 'ChunkErrorBoundary renders its fallback');
    assert.equal(captured.length, 1, 'reported once');
    assert.equal(captured[0].props?.context, 'lazy_chunk_boundary');
    assert.equal(captured[0].props?.lazy_chunk, 'Site panel');
  });

  it('lazyToolComponent cold load keeps tool mounted and preserves local state across parent re-renders', async () => {
    let mounts = 0;
    let resolveLoad: ((component: ComponentType) => void) | undefined;
    function StatefulTool() {
      const [count, setCount] = useState(0);
      useEffect(() => { mounts += 1; }, []);
      return (
        <button type="button" data-testid="tool-counter" onClick={() => setCount((c) => c + 1)}>
          {count}
        </button>
      );
    }

    const tool = lazyToolComponent(
      () => new Promise<ComponentType>((resolve) => { resolveLoad = resolve; }),
      'SectionToolbar',
    );

    let bumpParent: (() => void) | undefined;
    function Host() {
      const [tick, setTick] = useState(0);
      bumpParent = () => setTick((t) => t + 1);
      return (
        <div data-testid="host-tick" data-tick={String(tick)}>
          <Suspense fallback={<div data-testid="loading-fallback">loading</div>}>
            <tool.Component />
          </Suspense>
        </div>
      );
    }

    const ui = render(<Host />);
    await settle();
    assert.equal(ui.querySelector('[data-testid="loading-fallback"]')?.textContent, 'loading');

    // Complete cold load and edit local state inside the mounted tool.
    act(() => { resolveLoad?.(StatefulTool); });
    await settle();
    const button = ui.querySelector('[data-testid="tool-counter"]') as HTMLButtonElement | null;
    assert.ok(button, 'tool mounted after cold load');
    assert.equal(mounts, 1, 'mounted once');
    assert.equal(button.textContent, '0');

    act(() => { button.click(); });
    await settle();
    assert.equal(ui.querySelector('[data-testid="tool-counter"]')?.textContent, '1', 'local state updated');

    // Trigger an unrelated parent re-render with the same parent and key.
    act(() => { bumpParent?.(); });
    await settle();
    assert.equal(ui.querySelector('[data-testid="host-tick"]')?.getAttribute('data-tick'), '1');
    assert.equal(mounts, 1, 'parent re-render must not remount the tool');
    assert.equal(ui.querySelector('[data-testid="tool-counter"]')?.textContent, '1', 'local state must survive parent re-render');
  });
});
