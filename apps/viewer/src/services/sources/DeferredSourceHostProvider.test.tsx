/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for `DeferredSourceHostProvider`. Top-level imports use only
 * pre-existing modules for revert-oracle compatibility.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, StrictMode, useEffect } from 'react';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { deferred } from '@/test/race';
import { viewerHost } from '@/test/agent-tools-fixture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { SourceWriteBackHost } from '@/components/sources/SourceWriteBackHost';
import { ModelHeaderRow } from '@/components/viewer/hierarchy/ModelHeaderRow';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { renderPanelBody } from '@/lib/panels/renderPanelBody';
import { loadSavedSourcePrefs } from '@/lib/sources/preferences';
import { coordinationSources } from '@/services/coordination-hosts';
import { SourceFavouritesList } from '@/components/sources/SourceFavouritesList';
import { saveFavourites } from '@/lib/sources/favourites';
import { syncSourceCatalogCacheOwner } from '@/lib/sources/persistence';
import { SourceHost } from './source-host';
import { SourceHostProvider } from './SourceHostProvider';
import { openSourceWriteBack } from './source-writeback-command';
import { useViewerStore } from '@/store';
import { PLUGIN_API_VERSION, type FileSourceProvider } from '@ifc-lite/plugin-api';

type DeferredModule = typeof import('./DeferredSourceHostProvider');
type ContextModule = typeof import('./source-host-context');

function fakeProvider(name: string): FileSourceProvider {
  return {
    manifest: {
      name,
      title: `Custom ${name}`,
      api: `^${PLUGIN_API_VERSION}`,
      auth: 'preferences',
      permissions: { network: [] },
      preferences: [],
      capabilities: {
        containerListing: 'direct-children',
        listFilesIsRecursive: false,
        revisionHistory: false,
        downloadHistoricalRevisions: false,
        changeDetection: false,
        search: false,
      },
      contributes: { fileSources: ['./src/provider.ts'] },
    },
    listProjects: async () => ({ items: [] }),
    listContainers: async () => ({ items: [] }),
    listFiles: async () => ({ items: [] }),
    download: async () => new ArrayBuffer(0),
  };
}

const initialState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  localStorage.clear();
  useViewerStore.setState(initialState, true);
});

describe('DeferredSourceHostProvider', () => {
  it('is StrictMode-safe, reactive, retries failures, survives remounts, and keeps built-in precedence', async () => {
    const deferredMod = await import('./DeferredSourceHostProvider').then(
      (mod) => mod as DeferredModule,
      () => null,
    );
    const contextMod = await import('./source-host-context').then(
      (mod) => mod as ContextModule,
      () => null,
    );
    assert.ok(deferredMod && contextMod, 'DeferredSourceHostProvider and source-host-context must be present');

    const { DeferredSourceHostProvider } = deferredMod;
    const { ensureBuiltInSourceProviders, useSourceHost, useSourceHostVersion } = contextMod;

    // 1. Cold mount starts empty and reactively re-renders mounted consumers upon hydration.
    let renderedCount = -1;
    let renderedVersion = -1;
    function ReactiveProbe() {
      const host = useSourceHost();
      renderedVersion = useSourceHostVersion();
      renderedCount = host.list().length;
      return null;
    }
    render(<DeferredSourceHostProvider><ReactiveProbe /></DeferredSourceHostProvider>);
    assert.equal(renderedCount, 0, 'cold boot does not eagerly construct built-in cloud providers');
    assert.equal(renderedVersion, 0);
    assert.equal(coordinationSources().list().length, 0);

    await act(async () => { await ensureBuiltInSourceProviders(); });
    await settle();
    const loadedNames = coordinationSources().list().map((p) => p.manifest.name);
    assert.ok(loadedNames.length >= 2, 'built-in providers load on demand');
    assert.equal(renderedCount, loadedNames.length, 'mounted consumer reactively sees hydrated providers');
    assert.equal(renderedVersion, 1, 'host version bumps on hydration');
    await act(async () => { await ensureBuiltInSourceProviders(); });
    assert.deepEqual(coordinationSources().list().map((p) => p.manifest.name), loadedNames);
    cleanup();

    // 2. React 19 <StrictMode>: render-time AND child-effect no-arg ensureBuiltInSourceProviders()
    // hydrate the live SourceHost (never the discarded StrictMode initializer host).
    let strictRenderHydration: Promise<void> | null = null;
    let strictChildCount = 0;
    function StrictRenderAndEffectChild() {
      const host = useSourceHost();
      strictRenderHydration ??= ensureBuiltInSourceProviders();
      useEffect(() => {
        void ensureBuiltInSourceProviders().then(() => {
          strictChildCount = host.list().length;
        });
      }, [host]);
      return null;
    }
    render(
      <StrictMode>
        <DeferredSourceHostProvider>
          <StrictRenderAndEffectChild />
        </DeferredSourceHostProvider>
      </StrictMode>,
    );
    assert.ok(strictRenderHydration);
    await act(async () => { await strictRenderHydration; });
    await settle();
    assert.equal(
      coordinationSources().list().length,
      loadedNames.length,
      'StrictMode render-time no-arg hydration populates the live committed SourceHost',
    );
    assert.equal(
      strictChildCount,
      loadedNames.length,
      'StrictMode child useEffect no-arg hydration observes the live populated SourceHost',
    );
    cleanup();

    // 3. Remount with additionalProviders: built-ins keep duplicate-name precedence,
    // and retry succeeds after a transient loader failure.
    const duplicateName = loadedNames[0];
    let attempts = 0;
    const flakyLoader = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient network error');
      return { BUILT_IN_PROVIDER_FACTORIES: [() => fakeProvider(duplicateName)] };
    };
    render(
      <DeferredSourceHostProvider loadProviders={flakyLoader}>
        <ReactiveProbe />
      </DeferredSourceHostProvider>,
    );
    await assert.rejects(() => ensureBuiltInSourceProviders(), /transient network error/);
    await act(async () => { await ensureBuiltInSourceProviders(); });
    await settle();
    assert.equal(attempts, 2, 'subsequent hydration retries after a transient load failure');
    assert.equal(coordinationSources().list().length, 1);
    cleanup();

    render(
      <DeferredSourceHostProvider
        additionalProviders={[
          () => fakeProvider(duplicateName),
          () => fakeProvider('custom-extra-source'),
        ]}
      >
        <ReactiveProbe />
      </DeferredSourceHostProvider>,
    );
    await act(async () => { await ensureBuiltInSourceProviders(); });
    await settle();
    const host = coordinationSources();
    assert.ok(host.get('custom-extra-source'), 'host-supplied additional provider registers after built-ins');
    assert.notEqual(
      host.get(duplicateName)?.manifest.title,
      `Custom ${duplicateName}`,
      'built-in provider keeps precedence over duplicate host-supplied provider name',
    );
    assert.ok(
      host.getRegistrationFailures().some((failure) => failure.provider === duplicateName),
      'duplicate host-supplied provider is recorded as a registration failure',
    );
    cleanup();

    // 4. Store-driven hydration (`sourcesPanelVisible`) and `SourceFavouritesList` reactivity:
    // a stale interactive bookmark shown while unhydrated disappears once the interactive provider registers.
    syncSourceCatalogCacheOwner('interactive-cloud', 'previous-user@example.com');
    saveFavourites('interactive-cloud', [{
      providerId: 'interactive-cloud',
      kind: 'folder',
      projectId: 'p1',
      projectName: 'Proj',
      fileAreaId: 'a1',
      fileAreaName: 'Files',
      containerId: 'c1',
      containerName: 'Previous Account Folder',
      identityId: 'previous-user@example.com',
      addedAt: 1,
    }]);
    const interactiveProvider = (): FileSourceProvider => ({
      ...fakeProvider('interactive-cloud'),
      manifest: { ...fakeProvider('interactive-cloud').manifest, auth: 'interactive' },
    });
    function FavouritesHostProbe() {
      const activeHost = useSourceHost();
      return (
        <SourceFavouritesList
          sourceHost={activeHost}
          favouritesVersion={0}
          liveIdentities={new Map()}
          onOpen={() => {}}
          onChanged={() => {}}
        />
      );
    }
    const container = render(
      <DeferredSourceHostProvider loadProviders={async () => ({ BUILT_IN_PROVIDER_FACTORIES: [interactiveProvider] })}>
        <FavouritesHostProbe />
      </DeferredSourceHostProvider>,
    );
    assert.match(container.textContent ?? '', /Previous Account Folder/);
    act(() => { useViewerStore.setState({ sourcesPanelVisible: true }); });
    await waitFor(
      () => !(container.textContent ?? '').includes('Previous Account Folder'),
      'SourceFavouritesList re-derives and hides unsettled interactive account rows after store-triggered hydration',
    );
    cleanup();

    // 5. Rejects loudly when no provider host is mounted (never silently succeeds with empty host),
    // while eager <SourceHostProvider> and manually populated hosts resolve immediately.
    await assert.rejects(() => ensureBuiltInSourceProviders(), /not mounted/);
    const unmountedEmptyHost = new SourceHost();
    await assert.rejects(() => ensureBuiltInSourceProviders(unmountedEmptyHost), /not mounted/);
    const prepopulatedHost = new SourceHost();
    assert.equal(prepopulatedHost.register(fakeProvider('direct-test-provider')), true);
    await ensureBuiltInSourceProviders(prepopulatedHost);

    render(<SourceHostProvider><ReactiveProbe /></SourceHostProvider>);
    await ensureBuiltInSourceProviders();
  });
});

async function requireDeferredSourceHostProvider() {
  const module = await import('./DeferredSourceHostProvider').then(loaded => loaded, () => null);
  assert.ok(module, 'the deferred source host must be available');
  return module.DeferredSourceHostProvider;
}

it('#13047 releases a keyed source configuration when provider hydration fails', async () => {
  const DeferredSourceHostProvider = await requireDeferredSourceHostProvider();
  const provider = fakeProvider('retry-settings');
  const configuredProvider: FileSourceProvider = {
    ...provider, manifest: { ...provider.manifest, preferences: [{ name: 'project', title: 'Project', type: 'textfield', required: true }] },
  };
  let attempts = 0;
  render(<DeferredSourceHostProvider loadProviders={async () => {
    if (++attempts === 1) throw new Error('Provider import interrupted');
    return { BUILT_IN_PROVIDER_FACTORIES: [() => configuredProvider] };
  }}>{null}</DeferredSourceHostProvider>);

  const host = viewerHost();
  const request = {
    operation_id: 'sources.configure',
    input: { provider: 'retry-settings', values: [{ name: 'project', value: 'West wing' }] },
    idempotency_key: 'settings-once',
  };
  const execute = () => dispatchMainViewerTool(host, 'viewer_operation_execute', request, { canEdit: () => true });
  const failed = await execute();
  assert.equal(failed.isError, true);
  assert.match(failed.text, /Provider import interrupted/);
  assert.deepEqual(loadSavedSourcePrefs('retry-settings'), {});

  const retried = await execute();
  assert.equal(retried.isError, false, retried.text);
  assert.deepEqual(loadSavedSourcePrefs('retry-settings'), { project: 'West wing' });
  assert.equal(attempts, 2);
});

it('#13047 retains a keyed source failure once native sign-out has started', async () => {
  const DeferredSourceHostProvider = await requireDeferredSourceHostProvider();
  const provider = fakeProvider('retry-auth');
  let signOuts = 0;
  const interactiveProvider: FileSourceProvider = {
    ...provider,
    manifest: { ...provider.manifest, auth: 'interactive' },
    auth: {
      restore: async () => null,
      signIn: async () => ({ id: 'user', displayName: 'User' }),
      getIdentity: async () => null,
      signOut: async () => {
        signOuts += 1;
        throw new Error('Native sign-out interrupted');
      },
    },
  };
  render(<DeferredSourceHostProvider loadProviders={async () => ({
    BUILT_IN_PROVIDER_FACTORIES: [() => interactiveProvider],
  })}>{null}</DeferredSourceHostProvider>);

  const host = viewerHost();
  const request = { operation_id: 'sources.signOut', input: { id: 'retry-auth' }, idempotency_key: 'sign-out-once' };
  const execute = () => dispatchMainViewerTool(host, 'viewer_operation_execute', request, { canEdit: () => true });
  const failed = await execute();
  assert.equal(failed.isError, true);
  assert.match(failed.text, /Native sign-out interrupted/);
  const replayed = await execute();
  assert.equal(replayed.isError, true);
  assert.equal(replayed.text, failed.text);
  assert.equal(signOuts, 1, 'the already-started sign-out is not replayed');
});

it('#13047 the shared Sources panel hides provider content and recovers on Retry', async () => {
  const DeferredSourceHostProvider = await requireDeferredSourceHostProvider();
  type Providers = { BUILT_IN_PROVIDER_FACTORIES: readonly (() => FileSourceProvider)[] };
  const first = deferred<Providers>();
  const retry = deferred<Providers>();
  let attempts = 0;
  const ui = render(
    <DeferredSourceHostProvider loadProviders={() => (++attempts === 1 ? first.promise : retry.promise)}>
      {renderPanelBody('sources', () => {})}
    </DeferredSourceHostProvider>,
  );
  const isLoading = () => ui.querySelector('output')?.textContent === 'Loading…';
  const isProviderVisible = () => ui.textContent?.includes('Custom retry-panel');
  await waitFor(isLoading, 'a loading status while provider hydration is pending');
  assert.ok(!isProviderVisible());

  await act(async () => { first.reject(new Error('Provider import interrupted')); });
  assert.match(ui.querySelector('[role="alert"]')?.textContent ?? '', /Cloud storage could not be loaded/);
  assert.ok(!isProviderVisible());
  const retryButton = [...ui.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  assert.ok(retryButton);
  click(retryButton);
  await waitFor(isLoading, 'the retry has its own loading status');
  assert.ok(!isProviderVisible());

  await act(async () => {
    retry.resolve({ BUILT_IN_PROVIDER_FACTORIES: [() => fakeProvider('retry-panel')] });
  });
  await waitFor(() => Boolean(isProviderVisible()), 'provider row appears after a successful retry');
  assert.equal(ui.querySelector('[role="alert"]'), null);
  assert.equal(attempts, 2);
});

function writeBackFixture() {
  const model = { ...fixtureModel('writeback-model'), name: 'House.ifc' };
  const provider = fakeProvider('writeback-retry');
  const writableProvider: FileSourceProvider = {
    ...provider,
    manifest: { ...provider.manifest, capabilities: { ...provider.manifest.capabilities, writeBack: ['new-version'] } },
    uploadFile: async () => { throw new Error('Opening write-back must not send an upload'); },
  };
  useViewerStore.setState({
    ...fixtureModels(model),
    sourceTags: new Map([[model.id, {
      provider: provider.manifest.name, projectId: 'project', containerId: 'folder',
      fileId: 'file', revisionId: 'v1', loadedAt: 1,
    }]]),
  });
  const providers = { BUILT_IN_PROVIDER_FACTORIES: [() => writableProvider] };
  const first = deferred<typeof providers>();
  const retry = deferred<typeof providers>();
  let attempts = 0;
  const loadProviders = () => (++attempts === 1 ? first.promise : retry.promise);
  return { model, providers, first, retry, loadProviders, attempts: () => attempts };
}

it('#13047 Save to source retries provider hydration in the open dialog', async () => {
  const DeferredSourceHostProvider = await requireDeferredSourceHostProvider();
  const fixture = writeBackFixture();
  render(<DeferredSourceHostProvider loadProviders={fixture.loadProviders}>
    <SourceWriteBackHost />
  </DeferredSourceHostProvider>);
  act(() => { openSourceWriteBack(fixture.model.id); });

  const dialog = () => document.querySelector('[role="dialog"]');
  const loading = () => dialog()?.querySelector('output')?.textContent === 'Loading…';
  await waitFor(loading, 'write-back announces that providers are loading');
  await act(async () => { fixture.first.reject(new Error('Provider import interrupted')); });

  assert.match(dialog()?.querySelector('[role="alert"]')?.textContent ?? '', /Save to source could not be loaded/);
  assert.equal(dialog()?.querySelector('form'), null, 'the save form stays hidden after provider loading fails');
  const failedDialog = dialog();
  assert.ok(failedDialog);
  const retry = [...failedDialog.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  assert.ok(retry);
  click(retry);
  await waitFor(() => loading() && fixture.attempts() === 2, 'the same open dialog retries loading');

  await act(async () => { fixture.retry.resolve(fixture.providers); });
  await waitFor(() => dialog()?.textContent?.includes('Loaded revision: v1') === true, 'the write-back form binds to the loaded revision');
  assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
  assert.equal(dialog()?.querySelector('[role="alert"]'), null);
});

it('#13047 a mounted model header exposes Save to source after provider hydration recovers', async t => {
  const DeferredSourceHostProvider = await requireDeferredSourceHostProvider();
  const { ensureBuiltInSourceProviders } = await import('./source-host-context');
  t.mock.getter(navigator, 'onLine', () => false);
  const fixture = writeBackFixture();
  const { model } = fixture;
  const ui = render(<DeferredSourceHostProvider loadProviders={fixture.loadProviders}>
    <ModelHeaderRow
      node={{
        id: model.id, modelIds: [model.id], name: model.name, type: 'model-header', depth: 0,
        expressIds: [], globalIds: [], hasChildren: false, isExpanded: false, isVisible: true,
      }}
      virtualRow={{ size: 32, start: 0 }} modelsCount={1} modelVisible sourceBacked
      onModelVisibilityToggle={() => {}} onRemoveModel={() => {}} onModelHeaderClick={() => {}}
    />
    <SourceWriteBackHost />
  </DeferredSourceHostProvider>);
  const save = () => ui.querySelector('button[aria-label="Save House.ifc to source"]');
  await waitFor(() => fixture.attempts() === 1, 'source-backed row requests provider hydration');
  await act(async () => { await import('@/components/sources/SourceWriteBackAction'); });
  await act(async () => { fixture.first.reject(new TypeError('Failed to fetch dynamically imported module')); });

  assert.equal(save(), null, 'the unavailable provider exposes no write-back action');
  await act(async () => {
    const loading = ensureBuiltInSourceProviders();
    fixture.retry.resolve(fixture.providers);
    await loading;
  });
  await waitFor(() => save() !== null, 'the same mounted row exposes write-back after provider hydration');
  assert.equal(fixture.attempts(), 2);
  const action = save();
  assert.ok(action);
  click(action);
  await waitFor(
    () => document.querySelector('[role="dialog"]')?.textContent?.includes('Loaded revision: v1') === true,
    'the recovered row action opens write-back for the loaded revision',
  );
});
