/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { render, click, cleanup, type, waitFor } from '@/test/render';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { clearRegistrySession, useRegistryWorkspace } from '@/lib/registry/workspace';
import { OCI_MANIFEST_TYPE, sha256 } from '@/lib/registry/artifacts';
import { resetFeaturesForTest } from '@/lib/features';
import { HANDOFF_PROTOCOL, saveRegistryConnection } from '@/lib/registry/handoff-contract';
import { SourcesPanel } from './SourcesPanel';
import { resolveEnglish } from '@/i18n/registry';
import { installRegistryPopup, registryCallback, registryOAuthConfig, registryTokenReply } from '@/test/registry-oauth-fixture';
const initialFetch = globalThis.fetch;
const { __VITE_ENV__: environment } = globalThis as typeof globalThis & { __VITE_ENV__: Record<string, unknown> };
const flagKey = 'ifc-lite:feature:oci-registry';

async function mount(enabled = true): Promise<HTMLElement> {
  environment.VITE_REGISTRY_ADDRESS = 'http://127.0.0.1:5000';
  if (enabled) localStorage.setItem(flagKey, 'true');
  else localStorage.removeItem(flagKey);
  let ui!: HTMLElement;
  await act(async () => { ui = render(<SourceHostProvider><SourcesPanel onClose={() => {}} /></SourceHostProvider>); });
  if (enabled) await waitFor(() => Boolean(ui.textContent?.includes('Model registry (experimental)')), 'the lazy registry source should load');
  return ui;
}
function button(ui: HTMLElement, name: string): HTMLButtonElement {
  const found = [...ui.querySelectorAll('button')].find(item => item.textContent?.trim().startsWith(name));
  assert(found, `Missing ${name} button`);
  return found;
}
afterEach(async () => {
  await act(async () => { cleanup(); clearRegistrySession(); });
  globalThis.fetch = initialFetch;
  delete environment.VITE_REGISTRY_ADDRESS;
  localStorage.removeItem(flagKey);
  resetFeaturesForTest();
});

test('the registry flag gates file-store controls and handoff authorization (#9638, #11948)', async t => {
  const registry = 'https://files.example.test';
  saveRegistryConnection({ registry, authorization_server: 'https://issuer.example.test', client_id: 'viewer' });
  t.after(() => { localStorage.clear(); window.history.replaceState(null, '', '/'); });
  const disabled = await mount(false);
  assert.doesNotMatch(disabled.textContent ?? '', /Model registry|Add file store|Browse versions|Push to…/);
  assert.equal(resolveEnglish('registry.title'), 'registry.title', 'the disabled feature must not load its English catalogue (#8310)');
  cleanup();

  const enabled = await mount();
  await waitFor(() => Boolean(enabled.textContent?.includes('Add file store')), 'the enabled viewer offers file-store setup');
  cleanup();
  localStorage.removeItem(flagKey);

  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const handoff = { protocol: HANDOFF_PROTOCOL, intent: 'view', source: { registry, repository: 'project/model', digest: 'sha256:' + 'a'.repeat(64) } };
  const { App } = await import('@/App');
  const expectRefusal = async (path: string, message: string) => {
    window.history.replaceState(null, '', path);
    const ui = render(<App />);
    await waitFor(() => ui.textContent?.includes(message) === true, message);
    assert.equal(window.location.search, '', 'the route removes callback credentials from the address bar');
    cleanup();
  };
  await expectRefusal(
    '/open-artifact/#handoff=' + Buffer.from(JSON.stringify(handoff)).toString('base64url'),
    'Go to Settings → Feature Flags',
  );

  localStorage.setItem(flagKey, 'true');
  resetFeaturesForTest({ default: 'all', disable: ['files.oci-registry'] });
  await expectRefusal('/open-artifact/callback/?code=issued&state=pending', 'OCI Registry is disabled by this deployment.');
  assert.equal(fetch.mock.callCount(), 0);
});

test('Model registry uses a registry sign-in action without viewer credentials (#8310)', async () => {
  globalThis.fetch = async input => new URL(String(input)).pathname === '/oauth/config'
    ? Response.json(registryOAuthConfig('http://127.0.0.1:5000')) : Response.json({ error: 'invalid_grant' }, { status: 401 });
  const ui = await mount();
  assert(ui.textContent?.includes('Dropbox'));
  assert(ui.textContent?.includes('Autodesk Forma / Data Exchange'));
  const entry = button(ui, 'Model registry (experimental)');
  assert(entry.closest('ul > li'), 'registry belongs to the source connection list');
  assert.equal(entry.getAttribute('aria-expanded'), 'false');
  click(entry);
  assert.equal(entry.getAttribute('aria-expanded'), 'true');
  assert.equal(ui.querySelector('input[type="password"]'), null);
  assert.equal(ui.querySelector('input[autocomplete="username"]'), null);
  assert(button(ui, 'Sign in to registry'));
  click(entry);
  assert.equal(ui.querySelector('fieldset')?.hidden, true);
});

test('closing and reopening Cloud Sources preserves the connection; explicit sign-out clears it', async () => {
  const originalFetch = globalThis.fetch;
  const popup = installRegistryPopup(registryCallback);
  let signIns = 0;
  const raw = JSON.stringify({ schemaVersion: 2, mediaType: OCI_MANIFEST_TYPE, config: { mediaType: 'application/vnd.oci.empty.v1+json', digest: `sha256:${'a'.repeat(64)}`, size: 2 }, layers: [], annotations: { 'org.opencontainers.image.title': 'Sample building', 'org.opencontainers.image.authors': 'Declared designer' } });
  const digest = await sha256(new TextEncoder().encode(raw));
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    assert(!new Headers(init?.headers).has('Authorization') || url.pathname.startsWith('/v2/'));
    if (url.pathname === '/oauth/config') return Response.json(registryOAuthConfig('http://127.0.0.1:5000'));
    if (url.pathname === '/oauth/token') {
      assert.equal(init?.method, 'POST');
      const body = new URLSearchParams(String(init?.body));
      if (body.get('grant_type') === 'refresh_token') return Response.json({ error: 'invalid_grant' }, { status: 401 });
      signIns += 1;
      assert(body.get('code_verifier')); assert.equal(body.has('password'), false);
      return Response.json(registryTokenReply());
    }
    if (url.pathname === '/oauth/revoke') return new Response(null, { status: 200 });
    if (url.pathname === '/v2/_catalog') return Response.json({ repositories: ['project/model'] });
    if (url.pathname === '/v2/project/model/manifests/issued') return new Response(raw, { headers: { 'Docker-Content-Digest': digest, 'example-registry-publisher': 'writer', 'example-registry-pushed-at': '1793136000' } });
    if (url.pathname === '/v2/project/model/tags/list') return Response.json({ tags: ['issued'] });
    throw new Error(`Unexpected registry request ${url.pathname}`);
  };
  try {
    let ui = await mount(); click(button(ui, 'Model registry (experimental)'));
    const address = ui.querySelector<HTMLInputElement>('input[autocomplete="off"]'); assert(address); type(address, 'http://localhost:5000/project/model:issued');
    const form = ui.querySelector('form'); assert(form);
    act(() => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
    await waitFor(() => Boolean(ui.textContent?.includes('Can publish')), 'registry login should finish');
    // Login continues into the catalog and release metadata; let it land before unmounting.
    await waitFor(() => Boolean(ui.textContent?.includes('Published by writer')), 'release metadata should load');
    const transport = useRegistryWorkspace.getState().transport; assert(transport); assert(transport.can('push'));
    cleanup();
    ui = await mount(); click(button(ui, 'Model registry (experimental)'));
    assert(ui.textContent?.includes('Can publish'), 'connection survives the panel unmount');
    assert.equal(ui.querySelector('input[type="password"]'), null);
    assert.equal(signIns, 1, 'reopening does not ask for a second token');
    assert(ui.textContent?.includes('Published by writer'));
    const details = ui.querySelector('details'); assert(details); assert.equal(details.open, false, 'full fingerprints are collapsed');
    assert.equal(ui.querySelector('[role="combobox"]')?.textContent, 'Sample building');
    click(button(ui, 'Sign out'));
    await waitFor(() => useRegistryWorkspace.getState().session === null && !useRegistryWorkspace.getState().signOutPending, 'server revocation should complete sign-out');
    assert.equal(useRegistryWorkspace.getState().session, null);
    assert.equal(transport.can('pull'), false);
    assert.equal(ui.querySelector('input[type="password"]'), null);
    assert(button(ui, 'Sign in to registry'));
    assert.equal(popup.opens(), 1); assert.deepEqual(popup.errors, []);
  } finally { globalThis.fetch = originalFetch; popup.restore(); }
});

test('remembered login restores the source after a fresh viewer mount without opening a popup (#8310)', async () => {
  const originalFetch = globalThis.fetch; const originalOpen = window.open;
  let remembered = true; let restores = 0;
  const raw = JSON.stringify({ schemaVersion: 2, mediaType: OCI_MANIFEST_TYPE,
    config: { mediaType: 'application/vnd.oci.empty.v1+json', digest: `sha256:${'a'.repeat(64)}`, size: 2 }, layers: [],
    annotations: { 'org.opencontainers.image.title': 'Remembered building' } });
  const digest = await sha256(new TextEncoder().encode(raw));
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/config') return Response.json(registryOAuthConfig('http://127.0.0.1:5000'));
    if (url.pathname === '/oauth/token') {
      restores++;
      const body = new URLSearchParams(String(init?.body)); assert.equal(body.get('grant_type'), 'refresh_token'); assert.equal(body.has('refresh_token'), false);
      assert.equal(init?.credentials, 'include');
      return remembered ? Response.json(registryTokenReply('writer', ['pull', 'push'], true)) : Response.json({ error: 'invalid_grant' }, { status: 401 });
    }
    if (url.pathname === '/oauth/revoke') { remembered = false; return new Response(null, { status: 200 }); }
    if (url.pathname === '/v2/_catalog') return Response.json({ repositories: ['project/model'] });
    if (url.pathname.endsWith('/tags/list')) return Response.json({ tags: ['issued'] });
    if (url.pathname.endsWith('/manifests/issued')) return new Response(raw, { headers: { 'Docker-Content-Digest': digest } });
    throw new Error(`Unexpected remembered registry request ${url.pathname}`);
  };
  window.open = () => { throw new Error('Remembered restoration must not open a popup'); };
  const freshPage = () => { clearRegistrySession(); useRegistryWorkspace.setState({ transport: null }); };
  try {
    freshPage(); let ui = await mount(); click(button(ui, 'Model registry (experimental)'));
    await waitFor(() => Boolean(ui.textContent?.includes('Can publish')), 'remembered session should restore and browse');
    assert(ui.textContent?.includes('Remembered building')); assert.equal(ui.querySelector('input[type="password"]'), null);
    cleanup(); freshPage(); ui = await mount(); click(button(ui, 'Model registry (experimental)'));
    await waitFor(() => Boolean(ui.textContent?.includes('Can publish')), 'a reloaded viewer should restore again');
    assert.equal(restores, 2);
    click(button(ui, 'Sign out'));
    await waitFor(() => useRegistryWorkspace.getState().session === null && !useRegistryWorkspace.getState().signOutPending, 'remembered sign-out should finish');
    cleanup(); freshPage(); ui = await mount(); click(button(ui, 'Model registry (experimental)'));
    await waitFor(() => restores === 3, 'fresh viewer should check the cleared cookie');
    assert(button(ui, 'Sign in to registry')); assert.equal(useRegistryWorkspace.getState().session, null);
  } finally { globalThis.fetch = originalFetch; window.open = originalOpen; }
});

test('a delayed restore cannot overwrite a new session after sign-out and sign-in (#8310)', async () => {
  clearRegistrySession(); useRegistryWorkspace.setState({ transport: null });
  const popup = installRegistryPopup(registryCallback);
  const manifest = (title: string) => JSON.stringify({ schemaVersion: 2, mediaType: OCI_MANIFEST_TYPE,
    config: { mediaType: 'application/vnd.oci.empty.v1+json', digest: `sha256:${'a'.repeat(64)}`, size: 2 }, layers: [],
    annotations: { 'org.opencontainers.image.title': title } });
  let finishRestore: (() => void) | undefined;
  let restoreBodyRead = false;
  let manifestRequests = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/config') return Response.json(registryOAuthConfig('http://127.0.0.1:5000'));
    if (url.pathname === '/oauth/token') {
      const restoring = new URLSearchParams(String(init?.body)).get('grant_type') === 'refresh_token';
      return Response.json(restoring ? registryTokenReply('writer', ['pull', 'push'], true) : registryTokenReply('reader', ['pull']));
    }
    if (url.pathname === '/oauth/revoke') return new Response(null, { status: 200 });
    if (url.pathname === '/v2/_catalog') return Response.json({ repositories: ['project/model'] });
    if (url.pathname.endsWith('/tags/list')) return Response.json({ tags: ['issued'] });
    if (url.pathname.endsWith('/manifests/issued')) {
      if (manifestRequests++ > 0) return new Response(manifest('New reader model'));
      const bytes = new TextEncoder().encode(manifest('Old writer model'));
      // The fetch has returned, but its body finishes after the user's new login.
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 20));
          finishRestore = () => { controller.enqueue(bytes.subarray(20)); controller.close(); };
        },
        pull() { restoreBodyRead = true; },
      }));
    }
    throw new Error(`Unexpected restore-race request ${url.pathname}`);
  };
  try {
    const ui = await mount(); click(button(ui, 'Model registry (experimental)'));
    await waitFor(() => restoreBodyRead && useRegistryWorkspace.getState().session?.subject === 'writer', 'restore should wait on the old manifest body');
    click(button(ui, 'Sign out'));
    await waitFor(() => !useRegistryWorkspace.getState().session && !useRegistryWorkspace.getState().signOutPending, 'sign-out should finish');
    const form = ui.querySelector('form'); assert(form);
    act(() => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
    await waitFor(() => Boolean(ui.textContent?.includes('New reader model')), 'the new reader should finish browsing');
    assert(finishRestore);
    await act(async () => { finishRestore?.(); await new Promise<void>(resolve => setImmediate(resolve)); });
    assert.equal(useRegistryWorkspace.getState().session?.subject, 'reader', 'late restoration must not replace the new identity');
    assert.equal(useRegistryWorkspace.getState().modelTitles['project/model'], 'New reader model');
    assert(ui.textContent?.includes('New reader model'));
    assert(!ui.textContent?.includes('Old writer model'));
  } finally { popup.restore(); }
});
