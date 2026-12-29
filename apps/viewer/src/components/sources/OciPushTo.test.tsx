/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, test } from 'node:test';
import { act, useState } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { buildImageManifest } from '@ifc-lite/oci';
import { advance, cleanup, click, render, type, waitFor } from '@/test/render';
import { editedRegistryModel } from '@/test/registry-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { useHandoffWorkspace } from '@/lib/registry/handoff-workspace';
import { authorizeRepository, finishHandoff, prepareHandoff, resourceSession } from '@/lib/registry/handoff-auth';
import { pullHandoff } from '@/lib/registry/handoff-client';
import { HANDOFF_PROTOCOL, readHandoff, registryConnections, saveRegistryConnection } from '@/lib/registry/handoff-contract';
import { startServer, closeAll, send, sha256, type Handler } from '../../../../../packages/oci/test/fake-registry.js';
import { pushRegistry } from '../../../../../packages/oci/test/push-registry.js';
import { installRegistryPopup, registryCallback } from '@/test/registry-oauth-fixture';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { OciPushTo } from './OciPushTo';
import { SourcesPanel } from './SourcesPanel';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
afterEach(async () => {
  cleanup();
  localStorage.clear();
  useHandoffWorkspace.setState(useHandoffWorkspace.getInitialState(), true);
  await closeAll();
});

function allowBrowser(handler: Handler): Handler {
  return (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', window.location.origin);
    res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Location,Docker-Content-Digest,Link');
    if (req.method === 'OPTIONS') return send(res, { status: 204 });
    return handler(req, res);
  };
}

function fileStoreForm(ui: HTMLElement, label: string) {
  const action = [...ui.querySelectorAll('button')].find(button => button.textContent === label);
  assert(action);
  click(action);
  const form = ui.querySelector('form');
  assert(form);
  return {
    fill(name: string, value: string) {
      const field = form.elements.namedItem(name);
      assert(field instanceof HTMLInputElement);
      type(field, value);
    },
    save() { act(() => form.requestSubmit()); },
  };
}

function CloudSourcesHarness() {
  const [open, setOpen] = useState(true);
  return <SourceHostProvider>{open
    ? <SourcesPanel onClose={() => setOpen(false)} />
    : <button type="button" onClick={() => setOpen(true)}>Open Cloud Sources</button>}
  </SourceHostProvider>;
}

test('Push to confirms ambiguous uploads after target changes and remount without reuploading (#9638, #11794)', async () => {
  const model = await editedRegistryModel();
  const repository = 'project/model';
  const fixture = pushRegistry({
    repository,
    accept: token => token === 'Bearer repository-token',
    manifestStatus: reference => reference === 'model-v1' ? 201 : 502,
  });
  let returnWrongVersion = false;
  const v2Path = '/v2/project/model/manifests/model-v2';
  const next = '/v2/project/model/tags/list?last=model-v1';
  const registry = await startServer(allowBrowser((req, res) => {
    if (req.url === '/v2/project/model/tags/list' || req.url === next) {
      if (req.headers.authorization !== 'Bearer repository-token') return send(res, { status: 401 });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (req.url !== next) headers.Link = '<' + next + '>; rel="next"';
      const tags = req.url === next
        ? ['model-v2']
        : ['model-v1', ...Array.from({ length: 11 }, (_, i) => 'tag-that-disappeared-' + i)];
      return send(res, { headers, body: JSON.stringify({ name: repository, tags }) });
    }
    if (returnWrongVersion && req.method === 'GET' && req.url === v2Path) {
      if (req.headers.authorization !== 'Bearer repository-token') return send(res, { status: 401 });
      const first = fixture.store.manifests.get(fixture.store.tags.get('model-v1')!)!;
      return send(res, { headers: { 'Content-Type': first.mediaType }, body: first.bytes });
    }
    return fixture.handler(req, res);
  }));
  const scope = 'repository:project/model:pull repository:project/model:push';
  const connection = { name: 'Primary store', registry: registry.origin, authorization_server: 'https://identity.example.test', client_id: 'ifc-lite' };
  const session = resourceSession({
    access_token: 'repository-token', token_type: 'Bearer', expires_in: 300, scope,
  }, connection, scope);
  saveRegistryConnection(connection);
  saveRegistryConnection({ ...connection, name: 'Other store', registry: 'https://other-store.example.test' });
  useHandoffWorkspace.setState({ repositorySession: session });
  localStorage.setItem('ifc-lite:feature:oci-registry', 'true');
  const ui = render(<CloudSourcesHarness />);
  await waitFor(() => ui.textContent?.includes('Push to…') === true, 'the file-store controls should load');
  const button = (label: string) => {
    const element = Array.from(ui.querySelectorAll('button')).find(button => button.textContent === label);
    assert(element, label);
    return element;
  };
  const field = (suffix: string) => {
    const element = ui.querySelector<HTMLInputElement>('input[id$="' + suffix + '"]');
    assert(element);
    return element;
  };
  const link = (label: string) => Array.from(ui.querySelectorAll('a')).find(anchor => anchor.textContent === label);
  async function openVersion(href: string) {
    const { source } = readHandoff(href);
    const received = await pullHandoff(source, session);
    const parsed = await model.parser.parseColumnar(received.bytes.buffer, { disableWorkerScan: true });
    return { source, name: parsed.entities.getName(model.wall) };
  }

  type(field('-folder'), repository);
  type(field('-version'), 'model-v1');
  click(button('Push to…'));
  await waitFor(() => Boolean(link('Open saved version')), 'the operation should complete');
  const first = link('Open saved version')!.href;
  assert.equal(readHandoff(first).source.digest, fixture.store.tags.get('model-v1'));
  assert.equal((await openVersion(first)).name, 'Registry persisted wall');

  await act(async () => {
    model.view.setAttribute(model.wall, 'Name', 'Second registry version');
    useViewerStore.setState(state => ({ mutationVersion: state.mutationVersion + 1 }));
  });
  type(field('-version'), 'model-v2');
  click(button('Push to…'));
  await waitFor(() => ui.textContent?.includes('Retry confirmation') === true, 'the acknowledgement should be ambiguous');
  assert.equal(link('Open saved version'), undefined);
  assert.equal(button('Push to…').disabled, true);

  const canRetry = () => ui.textContent?.includes('Retry confirmation');
  type(field('-folder'), 'project/other-model');
  assert.equal(canRetry(), false);
  type(field('-folder'), repository);
  assert.equal(canRetry(), true);

  async function chooseStore(name: string) {
    const trigger = ui.querySelector('button[id$="-store"]');
    assert(trigger);
    click(trigger);
    await advance(0);
    const option = [...document.querySelectorAll('[role="option"]')].find(item => item.textContent === name);
    assert(option, name);
    click(option);
    await advance(0);
  }
  await chooseStore('Other store');
  assert.equal(canRetry(), false);
  await chooseStore('Primary store');
  assert.equal(canRetry(), true);

  type(field('-version'), 'model-v3');
  assert.equal(canRetry(), false);
  click(button('Push to…'));
  await waitFor(() => canRetry() === true, 'the second upload should also have an ambiguous acknowledgement');
  type(field('-version'), 'model-v2');
  assert.equal(canRetry(), true);
  type(field('-version'), 'model-v3');
  click(button('Retry confirmation'));
  await waitFor(() => Boolean(link('Open saved version')), 'the second pending upload should be confirmed independently');
  assert.equal(readHandoff(link('Open saved version')!.href).source.digest, fixture.store.tags.get('model-v3'));
  type(field('-version'), 'model-v2');
  assert.equal(canRetry(), true);

  const isWrite = ({ method }: { method?: string }) => method === 'PUT' || method === 'POST';
  const writes = registry.requests.filter(isWrite);
  assert.equal(writes.filter(request => request.url === v2Path && request.authorization === 'Bearer repository-token').length, 1);
  assert(writes.some(request => request.url.startsWith('/v2/project/model/blobs/uploads/')));

  const close = ui.querySelector('button[aria-label="Close"]');
  assert(close);
  click(close);
  assert.equal(ui.querySelector('input[id$="-version"]'), null);
  click(button('Open Cloud Sources'));
  await waitFor(() => ui.textContent?.includes('Retry confirmation') === true, 'the pending confirmation should survive closing Cloud Sources');
  assert.equal(field('-folder').value, repository);
  assert.equal(field('-version').value, 'model-v2');
  assert.equal(button('Push to…').disabled, true);

  returnWrongVersion = true;
  click(button('Retry confirmation'));
  await waitFor(() => ui.querySelector('[role=alert]')?.textContent?.includes('different content') === true, 'a different digest should be refused');
  assert.equal(link('Open saved version'), undefined);
  assert.equal(registry.requests.filter(isWrite).length, writes.length);

  returnWrongVersion = false;
  click(button('Retry confirmation'));
  await waitFor(() => Boolean(link('Open saved version')), 'the original uploaded digest should be confirmed');
  assert.equal(registry.requests.filter(isWrite).length, writes.length);
  const second = link('Open saved version')!.href;
  assert.equal(readHandoff(second).source.digest, fixture.store.tags.get('model-v2'));
  assert.notEqual(second, first);
  assert.equal((await openVersion(second)).name, 'Second registry version');
  assert.equal((await openVersion(first)).name, 'Registry persisted wall');

  const otherModel = fixtureModel('other-model', { idOffset: 1_000_000 });
  await act(async () => {
    useViewerStore.setState(state => ({
      activeModelId: otherModel.id, models: new Map(state.models).set(otherModel.id, otherModel),
    }));
  });
  assert.equal(link('Open saved version'), undefined);
  await act(async () => { useViewerStore.setState({ activeModelId: null, models: new Map() }); });
  assert.equal(button('Push to…').disabled, true);

  click(button('Browse versions'));
  await waitFor(() => Boolean(link('edited.ifc · model-v1')), 'the operation should complete');
  assert.equal(link('edited.ifc · model-v2'), undefined);
  click(button('More versions'));
  await waitFor(() => Boolean(link('edited.ifc · model-v2')), 'the operation should complete');
  const firstPublished = await openVersion(link('edited.ifc · model-v1')!.href);
  const secondPublished = await openVersion(link('edited.ifc · model-v2')!.href);
  assert.equal(firstPublished.source.digest, fixture.store.tags.get('model-v1'));
  assert.equal(secondPublished.source.digest, fixture.store.tags.get('model-v2'));
  assert.equal(firstPublished.name, 'Registry persisted wall');
  assert.equal(secondPublished.name, 'Second registry version');
  assert.equal(ui.querySelectorAll('a[href^="/open-artifact"]').length, 2);
  assert(registry.requests.some(request => request.url === next));
  assert(registry.requests.every(request => request.url !== '/v2/_catalog'));
});

for (const confirmed of [true, false]) test(`Push to names a value the pushed file holds without its unit${confirmed ? '' : ', once a repeated confirmation succeeds'} (#14672)`, async t => {
  const model = await editedRegistryModel();
  model.view.setProperty(model.wall, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
  const kept = t.mock.method(toast, 'persistentInfo', () => {});
  const fixture = pushRegistry({ repository: 'project/model', accept: token => token === 'Bearer repository-token', manifestStatus: () => confirmed ? 201 : 502 });
  const registry = await startServer(allowBrowser(fixture.handler));
  const scope = 'repository:project/model:pull repository:project/model:push';
  const connection = { name: 'Primary store', registry: registry.origin, authorization_server: 'https://identity.example.test', client_id: 'ifc-lite' };
  saveRegistryConnection(connection);
  useHandoffWorkspace.setState({ repositorySession: resourceSession({
    access_token: 'repository-token', token_type: 'Bearer', expires_in: 300, scope,
  }, connection, scope) });
  const ui = render(<OciPushTo onBusyChange={() => {}} />);
  const button = (label: string) => [...ui.querySelectorAll('button')].find(item => item.textContent === label);
  await waitFor(() => button('Push to…') !== undefined, 'the file-store controls should load');
  for (const [suffix, value] of [['-folder', 'project/model'], ['-version', 'model-v1']]) {
    const field = ui.querySelector<HTMLInputElement>(`input[id$="${suffix}"]`);
    assert(field);
    type(field, value);
  }
  click(button('Push to…')!);
  if (!confirmed) {
    await waitFor(() => button('Retry confirmation') !== undefined, 'the acknowledgement should be ambiguous');
    assert.equal(kept.mock.callCount(), 0, 'nothing is known to be saved yet');
    click(button('Retry confirmation')!);
  }
  await waitFor(() => ui.textContent?.includes('Open saved version') === true, 'the push still completes');
  assert.equal(kept.mock.callCount(), 1);
  const warning = String(kept.mock.calls[0].arguments[0]);
  assert.match(warning, /^1 warning: The unit "furlong" could not be written/);
  assert.match(warning, /The project unit will apply/);
  assert.match(warning, /Pset_New\.A .*IfcWall/);
});

test('browsing reauthorizes after the saved file store changes while Cloud Sources is closed (#9638)', async () => {
  const repository = 'project/model';
  const tagsPath = `/v2/${repository}/tags/list`;
  let origin = '';
  const server = await startServer(allowBrowser(async (req, res) => {
    const headers = { 'Content-Type': 'application/json' };
    if (req.url === '/.well-known/oauth-authorization-server') {
      return send(res, { headers, body: JSON.stringify({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
      }) });
    }
    if (req.url === '/token') {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const client = new URLSearchParams(Buffer.concat(chunks).toString()).get('client_id');
      return send(res, { headers, body: JSON.stringify({ access_token: client, token_type: 'Bearer', expires_in: 300 }) });
    }
    assert.equal(req.url, tagsPath);
    if (!req.headers.authorization) return send(res, { status: 401 });
    return send(res, { headers, body: JSON.stringify({ name: repository, tags: [] }) });
  }));
  origin = server.origin;
  const connection = { registry: origin, authorization_server: origin, client_id: 'original-client' };
  saveRegistryConnection(connection);
  const popup = installRegistryPopup(registryCallback);

  async function browseFromReopenedPanel() {
    const ui = render(<OciPushTo onBusyChange={() => {}} />);
    const folder = ui.querySelector<HTMLInputElement>('input[id$="-folder"]');
    const browse = [...ui.querySelectorAll('button')].find(button => button.textContent === 'Browse versions');
    assert(folder && browse);
    type(folder, repository);
    click(browse);
    await waitFor(() => browse.textContent !== 'Browse versions' || Boolean(ui.querySelector('[role=alert]')), 'the operation should complete');
    assert.equal(ui.querySelector('[role=alert]'), null);
    cleanup();
  }

  try {
    await browseFromReopenedPanel();
    await browseFromReopenedPanel();
    assert.equal(popup.opens(), 1, 'unchanged settings reuse the cached session');

    // Another tab writes to shared storage while this tab has no panel mounted.
    saveRegistryConnection({ ...connection, client_id: 'replacement-client' }, true);
    await browseFromReopenedPanel();
    const requests = server.requests.filter(request => request.url === tagsPath && request.authorization);
    assert.deepEqual(requests.map(request => request.authorization), [
      'Bearer original-client', 'Bearer original-client', 'Bearer replacement-client',
    ]);
    assert.equal(popup.opens(), 2);
  } finally {
    popup.restore();
  }
});

test('a grant for superseded file-store settings is neither cached nor used (#9638 review)', async () => {
  const repository = 'project/model';
  const tagsPath = `/v2/${repository}/tags/list`;
  let origin = '';
  const server = await startServer(allowBrowser(async (req, res) => {
    const headers = { 'Content-Type': 'application/json' };
    if (req.url === '/.well-known/oauth-authorization-server') {
      return send(res, { headers, body: JSON.stringify({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
      }) });
    }
    if (req.url === '/token') {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const client = new URLSearchParams(Buffer.concat(chunks).toString()).get('client_id');
      return send(res, { headers, body: JSON.stringify({ access_token: client, token_type: 'Bearer', expires_in: 300 }) });
    }
    assert.equal(req.url, tagsPath);
    if (!req.headers.authorization) return send(res, { status: 401 });
    return send(res, { headers, body: JSON.stringify({ name: repository, tags: [] }) });
  }));
  origin = server.origin;
  const connection = { registry: origin, authorization_server: origin, client_id: 'original-client' };
  saveRegistryConnection(connection);
  // Another tab replaces the saved settings while this tab's sign-in popup is open.
  const popup = installRegistryPopup(request => {
    saveRegistryConnection({ ...connection, client_id: 'replacement-client' }, true);
    return registryCallback(request);
  });
  try {
    const ui = render(<OciPushTo onBusyChange={() => {}} />);
    const folder = ui.querySelector<HTMLInputElement>('input[id$="-folder"]');
    const browse = [...ui.querySelectorAll('button')].find(button => button.textContent === 'Browse versions');
    assert(folder && browse);
    type(folder, repository);
    click(browse);
    await waitFor(() => Boolean(ui.querySelector('[role=alert]')), 'the operation should complete');
    assert.match(ui.querySelector('[role=alert]')!.textContent ?? '', /file-store settings changed/);
    assert.equal(server.requests.filter(request => request.url === tagsPath).length, 0);
    assert.equal(useHandoffWorkspace.getState().repositorySession, undefined);
  } finally {
    popup.restore();
  }
});

test('saving a file store keeps a copy of saved stores it cannot read (#9638 review)', () => {
  const unreadable = JSON.stringify([{ registry: 'https://kept.example.test', authorization_server: 'https://issuer.example.test' }]);
  localStorage.setItem('ifc-lite:oci-file-stores:v1', unreadable);
  assert.deepEqual(registryConnections(), []);
  const added = { registry: 'https://new.example.test', authorization_server: 'https://issuer.example.test', client_id: 'ifc-lite' };
  saveRegistryConnection(added);
  assert.deepEqual(registryConnections().map(store => store.registry), [added.registry]);
  assert.equal(localStorage.getItem('ifc-lite:oci-file-stores:v1:unreadable'), unreadable);
});

test('a refused or unbackable save leaves unreadable file stores in place (#9638 review)', t => {
  const key = 'ifc-lite:oci-file-stores:v1';
  const unreadable = JSON.stringify([{ registry: 'https://kept.example.test', authorization_server: 'https://issuer.example.test' }]);
  const store = { registry: 'https://new.example.test', authorization_server: 'https://issuer.example.test', client_id: 'ifc-lite' };
  localStorage.setItem(key, unreadable);
  assert.throws(() => saveRegistryConnection(store, true), /file store changed/);
  assert.equal(localStorage.getItem(key), unreadable);
  assert.equal(localStorage.getItem(key + ':unreadable'), null);

  const setItem = localStorage.setItem.bind(localStorage);
  t.mock.method(localStorage, 'setItem', (name: string, value: string) => {
    if (name.endsWith(':unreadable')) throw new DOMException('quota', 'QuotaExceededError');
    setItem(name, value);
  });
  assert.throws(() => saveRegistryConnection(store), /could not be read or moved aside/);
  assert.equal(localStorage.getItem(key), unreadable);
});

test('OCI handoff requires callback issuer identification when advertised or when multiple issuers share the callback (#9638)', async t => {
  let origin = '';
  let advertisesIssuer = false;
  const provider = await startServer((req, res) => {
    const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': window.location.origin };
    if (req.url === '/.well-known/oauth-authorization-server') {
      return send(res, { headers, body: JSON.stringify({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        ...(advertisesIssuer && { authorization_response_iss_parameter_supported: true }),
      }) });
    }
    assert.equal(req.url, '/token');
    return send(res, { headers, body: JSON.stringify({ access_token: 'token', token_type: 'Bearer', expires_in: 300 }) });
  });
  origin = provider.origin;
  const connection = { registry: origin, authorization_server: origin, client_id: 'ifc-lite' };
  const other = { ...connection, registry: 'https://other.example.test', authorization_server: 'https://issuer.example.test' };
  const source = { registry: origin, repository: 'project/model', digest: 'sha256:' + 'a'.repeat(64) };
  const handoff = { protocol: HANDOFF_PROTOCOL, source, intent: 'edit' };
  const launch = window.location.origin + '/open-artifact#handoff=' + Buffer.from(JSON.stringify(handoff)).toString('base64url');
  const signal = new AbortController().signal;
  await assert.rejects(prepareHandoff(launch, signal), /Add this file store/);
  assert.equal(provider.requests.length, 0);
  const ui = render(<OciPushTo onBusyChange={() => {}} />);
  const add = fileStoreForm(ui, 'Add file store');
  add.fill('registry', origin);
  add.fill('issuer', 'http://issuer.example.test');
  add.fill('client', 'ifc-lite');
  add.save();
  assert.match(ui.querySelector('[role=alert]')?.textContent ?? '', /trusted HTTPS address/);
  assert.deepEqual(registryConnections(), []);
  add.fill('issuer', origin);
  add.save();
  assert.equal(ui.querySelector('form'), null);
  let callbackIssuer: string | undefined;
  function callback(request: URL) {
    const url = new URL(registryCallback(request));
    if (callbackIssuer) url.searchParams.set('iss', callbackIssuer);
    return url.href;
  }
  const popup = installRegistryPopup(callback);
  try {
    for (const scenario of [
      { advertise: false, connections: [connection], issuer: undefined, succeeds: true },
      { advertise: false, connections: [connection], issuer: other.authorization_server, succeeds: false },
      { advertise: true, connections: [connection], issuer: undefined, succeeds: false },
      { advertise: false, connections: [connection, other], issuer: undefined, succeeds: false },
      { advertise: false, connections: [connection, other], issuer: origin, succeeds: true },
    ]) {
      advertisesIssuer = scenario.advertise;
      callbackIssuer = scenario.issuer;
      const handoffConnections = scenario.connections.length === 1 ? undefined : scenario.connections;
      const url = await prepareHandoff(launch, signal, handoffConnections);
      const opening = finishHandoff(callback(new URL(url)), signal, handoffConnections);
      const browsing = authorizeRepository(connection, source.repository, 'pull', signal, scenario.connections);
      const saving = authorizeRepository(connection, source.repository, 'push', signal, scenario.connections);
      if (scenario.succeeds) {
        const [opened, readSession, writeSession] = await Promise.all([opening, browsing, saving]);
        assert.deepEqual(opened.handoff, handoff);
        assert.equal(readSession.scope, 'repository:project/model:pull');
        assert.equal(writeSession.scope, 'repository:project/model:pull repository:project/model:push');
      } else {
        await Promise.all([
          assert.rejects(opening, /expected issuer/),
          assert.rejects(browsing, /expected issuer/),
          assert.rejects(saving, /expected issuer/),
        ]);
      }
    }

    const view = {
      ...handoff, intent: 'view',
      destination: { registry: 'https://unsaved.example.test', repository: 'project/revisions' },
    };
    const viewLaunch = window.location.origin + '/open-artifact/#handoff=' + Buffer.from(JSON.stringify(view)).toString('base64url');
    const authorization = await prepareHandoff(viewLaunch, signal);
    const viewCallback = new URL(callback(new URL(authorization)));
    viewCallback.pathname += '/';
    window.history.replaceState(null, '', viewCallback.href);
    // A browser opt-in permits the authenticated callback on the stock viewer (#11948).
    localStorage.setItem('ifc-lite:feature:oci-registry', 'true');
    t.after(() => window.history.replaceState(null, '', '/'));
    const { default: RegistryLaunchRoute } = await import('./RegistryLaunchRoute');
    const route = render(<RegistryLaunchRoute renderViewer={() => <><p>Viewer opened</p><OciPushTo onBusyChange={() => {}} /></>} />);
    await waitFor(() => route.textContent?.includes('Viewer opened') === true, 'the trailing-slash callback should open the viewer');
    assert.deepEqual(useHandoffWorkspace.getState().handoff, view);
    assert.equal(useHandoffWorkspace.getState().sourceSession?.scope, 'repository:project/model:pull');
    assert.equal(window.location.search, '');
    const browse = [...route.querySelectorAll('button')].find(button => button.textContent === 'Browse versions');
    assert.equal(browse?.disabled, true, 'the suggested store needs to be configured before use');

    const pending = await prepareHandoff(launch, signal);
    const edit = fileStoreForm(ui, 'Edit file store');
    edit.fill('client', 'replacement-client');
    edit.save();
    assert.equal(registryConnections()[0].client_id, 'replacement-client');
    await assert.rejects(finishHandoff(callback(new URL(pending)), signal), /configuration changed/);
  } finally {
    popup.restore();
  }
});

test('launch rejects a registry grant when saved settings change during token exchange (#9638)', async () => {
  let origin = '';
  let replaceDuringExchange = false;
  const scope = 'repository:project/model:pull';
  const provider = await startServer(allowBrowser((req, res) => {
    const headers = { 'Content-Type': 'application/json' };
    if (req.url === '/.well-known/oauth-authorization-server') {
      return send(res, { headers, body: JSON.stringify({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
      }) });
    }
    const grant = { access_token: 'login-only', token_type: 'Bearer', expires_in: 300 };
    if (req.url === '/token') return send(res, { headers, body: JSON.stringify(grant) });
    assert.equal(req.url, '/exchange');
    if (replaceDuringExchange) saveRegistryConnection({ ...connection, client_id: 'replacement-client' }, true);
    return send(res, { headers, body: JSON.stringify({
      ...grant, access_token: 'registry-only', scope,
      issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    }) });
  }));
  origin = provider.origin;
  const connection = {
    registry: origin, authorization_server: origin, client_id: 'ifc-lite',
    token_exchange: { endpoint: origin + '/exchange', authorization_resource: origin + '/files', read_scope: 'read', write_scope: 'read write' },
  };
  saveRegistryConnection(connection);
  const handoff = {
    protocol: HANDOFF_PROTOCOL, intent: 'view',
    source: { registry: origin, repository: 'project/model', digest: 'sha256:' + 'a'.repeat(64) },
  };
  const launch = window.location.origin + '/open-artifact#handoff=' + Buffer.from(JSON.stringify(handoff)).toString('base64url');
  const signal = new AbortController().signal;
  async function finish() {
    const authorization = await prepareHandoff(launch, signal);
    return finishHandoff(registryCallback(new URL(authorization)), signal);
  }

  assert.equal((await finish()).session.scope, scope);
  replaceDuringExchange = true;
  await assert.rejects(finish(), /configuration changed/);
  assert.equal(registryConnections()[0].client_id, 'replacement-client');
  assert.equal(provider.requests.filter(request => request.method === 'POST' && request.url === '/exchange').length, 2);
});


for (const mediaType of ['application/x-step', 'model/step']) {
  test(`file View keeps the pinned ${mediaType} layer through OAuth (#13099)`, async () => {
    const repository = 'project/model';
    const scope = `repository:${repository}:pull`;
    const fixture = pushRegistry({ repository, accept: token => token === 'Bearer view-token' });
    const headers = { 'Content-Type': 'application/json' };
    const registry = await startServer(allowBrowser((req, res) => {
      if (req.url === '/.well-known/oauth-authorization-server') {
        const origin = `http://${req.headers.host}`;
        return send(res, { headers, body: JSON.stringify({
          issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
          response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        }) });
      }
      if (req.url === '/token') {
        return send(res, { headers, body: JSON.stringify({
          access_token: 'view-token', token_type: 'Bearer', expires_in: 300, scope,
        }) });
      }
      return fixture.handler(req, res);
    }));
    saveRegistryConnection({
      registry: registry.origin, authorization_server: registry.origin, client_id: 'ifc-lite',
    });

    const [firstIfc, secondIfc] = await Promise.all([
      readFile(new URL('../../../public/samples/hello-wall.ifc', import.meta.url)),
      readFile(new URL('../../../public/samples/building-architecture.ifc', import.meta.url)),
    ]);
    function addLayer(title: string, bytes: Uint8Array, type = mediaType) {
      const digest = sha256(bytes);
      fixture.store.blobs.set(digest, bytes);
      return { descriptor: { mediaType: type, digest, size: bytes.length, annotations: { 'org.opencontainers.image.title': title } } };
    }

    const first = addLayer('first.ifc', firstIfc);
    const selected = addLayer('second.step', secondIfc);
    const nonIfc = addLayer('mechanical.step', new TextEncoder().encode(
      "ISO-10303-21;HEADER;FILE_DESCRIPTION(('IFC4 exporter'),'2;1');FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));ENDSEC;DATA;ENDSEC;END-ISO-10303-21;",
    ));
    const wrongMedia = addLayer('other.txt', firstIfc, 'text/plain');
    const manifest = await buildImageManifest({
      artifactType: 'application/vnd.example.coordination.v1',
      layers: [first.descriptor, selected.descriptor, nonIfc.descriptor, wrongMedia.descriptor],
    });
    fixture.store.manifests.set(manifest.digest, manifest);
    const source = { registry: registry.origin, repository, digest: manifest.digest };
    const fragment = Buffer.from(JSON.stringify({ protocol: HANDOFF_PROTOCOL, source, intent: 'view' })).toString('base64url');
    const launch = window.location.origin + '/open-artifact?layer=1#handoff=' + fragment;
    const signal = new AbortController().signal;

    const authorization = new URL(await prepareHandoff(launch, signal));
    assert.equal(authorization.searchParams.get('scope'), scope);
    assert.equal(authorization.searchParams.has('layer'), false);
    const { handoff, session } = await finishHandoff(registryCallback(authorization), signal);
    assert.equal(handoff.intent, 'view');
    assert.equal(session.scope, scope);

    const prefix = `/v2/${repository}`;
    const before = registry.requests.length;
    const received = await pullHandoff(handoff.source, session, signal);
    assert.deepEqual(received, { bytes: new Uint8Array(secondIfc), filename: 'second.step' });
    const pulls = registry.requests.slice(before).filter(request => request.method === 'GET');
    assert.deepEqual([...new Set(pulls.map(request => request.url))], [
      `${prefix}/manifests/${manifest.digest}`, `${prefix}/blobs/${selected.descriptor.digest}`,
    ]);

    assert.deepEqual((await pullHandoff({ ...source, layer: 0 }, session, signal)).bytes, new Uint8Array(firstIfc));
    await assert.rejects(pullHandoff(source, session, signal), /supported IFC package/);
    await assert.rejects(pullHandoff({ ...source, layer: 2 }, session, signal), /supported IFC schema/);
    const beforeInvalid = registry.requests.length;
    await assert.rejects(pullHandoff({ ...source, layer: 3 }, session, signal), /not a STEP model/);
    await assert.rejects(pullHandoff({ ...source, layer: 4 }, session, signal), /selected file is missing/);
    assert(registry.requests.slice(beforeInvalid).every(request => !request.url.includes('/blobs/')));

    const altered = new Uint8Array(secondIfc);
    altered[altered.length - 1] = 0;
    fixture.store.blobs.set(selected.descriptor.digest, altered);
    await assert.rejects(pullHandoff(handoff.source, session, signal), { code: 'DIGEST_MISMATCH' });
  });
}
