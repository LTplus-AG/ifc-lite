/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { startLocalBcfServer, LOCAL_BCF_PROJECT, LOCAL_BCF_TOKEN, LOCAL_BCF_USER } from '@/test/bcf-http-server';
import { clearBcfServerConfig, createConnectedClient, loadBcfServerConfig, pullBcfServerProject,
  saveBcfServerConfig, signInWithToken } from './bcf-server';
import { completeSignIn } from './bcf-server-session';

async function serve(t: TestContext, bcfVersions: readonly ('2.1' | '3.0')[]) {
  clearBcfServerConfig();
  const server = await startLocalBcfServer({ bcfVersions });
  t.after(async () => { clearBcfServerConfig(); await server.close(); });
  return server;
}

// A 3.0-only peer 404s every /bcf/2.1 route and /bcf/3.0/auth, so a journey that
// succeeds end to end spoke 3.0 throughout, Foundation identity included.
test('a BCF API 3.0 server is negotiated at sign-in and spoken to as 3.0 from then on', async t => {
  const server = await serve(t, ['3.0']);
  const signedIn = await signInWithToken(server.baseUrl, LOCAL_BCF_TOKEN);
  assert.equal(signedIn.bcfVersion, '3.0');
  assert.equal(signedIn.userId, LOCAL_BCF_USER);
  assert.equal(loadBcfServerConfig()?.bcfVersion, '3.0');

  const client = await createConnectedClient();
  const extensions = await client.getExtensions(LOCAL_BCF_PROJECT);
  // 3.0's `users`, readable under 2.1's name by callers that never learned the rename.
  assert.deepEqual(extensions.user_id_type, [LOCAL_BCF_USER]);
  const created = await client.createTopic(LOCAL_BCF_PROJECT, { title: 'Clash at grid 3/C', topic_type: 'Clash' });
  assert.equal(created.server_assigned_id, 'ISSUE-00001');
  await client.createComment(LOCAL_BCF_PROJECT, created.guid, { comment: 'Fixed in rev B' });

  const pulled = await pullBcfServerProject(LOCAL_BCF_PROJECT, 'Local coordination');
  assert.deepEqual(pulled.warnings, []);
  const topic = pulled.project.topics.get(created.guid);
  assert.equal(topic?.serverAssignedId, 'ISSUE-00001');
  assert.equal(topic?.comments[0]?.comment, 'Fixed in rev B');
  assert.deepEqual(pulled.project.extensions?.users, [LOCAL_BCF_USER]);
});

test('a server listing both versions is spoken to as 3.0', async t => {
  const server = await serve(t, ['2.1', '3.0']);
  assert.equal((await signInWithToken(server.baseUrl, LOCAL_BCF_TOKEN)).bcfVersion, '3.0');
});

test('a 2.1 server keeps 2.1, and a session saved before negotiation keeps speaking 2.1', async t => {
  const server = await serve(t, ['2.1']);
  const signedIn = await signInWithToken(server.baseUrl, LOCAL_BCF_TOKEN);
  assert.equal(signedIn.bcfVersion, '2.1');
  const { bcfVersion: _negotiated, ...legacy } = signedIn;
  saveBcfServerConfig(legacy);
  assert.equal(loadBcfServerConfig()?.bcfVersion, '2.1');
  // The peer serves 2.1 only, so this succeeds only on the 2.1 routes.
  assert.equal((await (await createConnectedClient()).getProjects())[0]?.project_id, LOCAL_BCF_PROJECT);
});

// Independent review: on 3.0 the refresh must rediscover /auth through the Foundation API,
// never /bcf/2.1/auth, or a 3.0-only session expires at its first refresh.
test('a 3.0 session refreshes its token through the Foundation API /auth', async t => {
  clearBcfServerConfig();
  const realFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requested.push(url.pathname);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.pathname === '/foundation/versions') {
      return json({ versions: [{ api_id: 'foundation', version_id: '1.0' }, { api_id: 'bcf', version_id: '3.0' }] });
    }
    if (url.pathname === '/foundation/1.0/auth') return json({ oauth2_token_url: 'https://cde.example/oauth/token' });
    if (url.pathname === '/oauth/token') return json({ access_token: 'fresh', expires_in: 3600, refresh_token: 'refresh-2' });
    if (url.pathname === '/bcf/3.0/projects' && new Headers(init?.headers).get('Authorization') === 'Bearer fresh') {
      return json([{ project_id: LOCAL_BCF_PROJECT, name: 'Local coordination' }]);
    }
    return json({ message: `unhandled ${url.pathname}` }, 404);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; clearBcfServerConfig(); });
  saveBcfServerConfig({
    serverUrl: 'https://cde.example/bcf', bcfVersion: '3.0', userId: LOCAL_BCF_USER, accessToken: 'expired',
    refreshToken: 'refresh-1', tokenExpiresAt: Date.now() - 1000, clientId: '', clientSecret: '', tokenRelay: '',
    projectId: '', projectName: '',
  });
  const projects = await (await createConnectedClient()).getProjects();
  assert.equal(projects[0]?.project_id, LOCAL_BCF_PROJECT);
  assert.ok(requested.includes('/foundation/1.0/auth'));
  assert.ok(!requested.some(path => path.startsWith('/bcf/2.1/')), `no 2.1 route: ${requested.join(', ')}`);
  assert.equal(loadBcfServerConfig()?.accessToken, 'fresh');
  assert.equal(loadBcfServerConfig()?.bcfVersion, '3.0');
});

// Review #12098: discovery's version must survive into completeSignIn. Here the Foundation
// listing goes down once discovery has read /auth, so a second negotiation would settle on 2.1
// and look for /bcf/2.1/current-user, which a 3.0-only server does not serve.
test('a pathless token sign-in keeps the version discovery negotiated', async t => {
  clearBcfServerConfig();
  const realFetch = globalThis.fetch;
  let authServed = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (pathname === '/foundation/versions') {
      return authServed ? json({ message: 'unavailable' }, 503)
        : json({ versions: [{ api_id: 'foundation', version_id: '1.0' }, { api_id: 'bcf', version_id: '3.0' }] });
    }
    if (pathname === '/foundation/1.0/auth') { authServed = true; return json({ oauth2_token_url: 'https://cde.example/oauth/token' }); }
    if (pathname === '/foundation/1.0/current-user') return json({ id: LOCAL_BCF_USER });
    return json({ message: `unhandled ${pathname}` }, 404);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; clearBcfServerConfig(); });
  const signedIn = await signInWithToken('https://cde.example', 'token');
  assert.equal(signedIn.serverUrl, 'https://cde.example/bcf');
  assert.equal(signedIn.bcfVersion, '3.0');
  assert.equal(signedIn.userId, LOCAL_BCF_USER);
});

// Review #12098: an empty version names none, so it is negotiated rather than spoken as 2.1.
test('completeSignIn negotiates when handed an empty version', async t => {
  const server = await serve(t, ['3.0']);
  const config = await completeSignIn({ baseUrl: server.baseUrl, version: '' }, { access_token: LOCAL_BCF_TOKEN });
  assert.equal(config.bcfVersion, '3.0');
  assert.equal(config.userId, LOCAL_BCF_USER);
});

// Review #12098: a blank stored version is no version; the session reads as 2.1, as one saved before negotiation.
test('a stored blank version loads as 2.1', t => {
  clearBcfServerConfig();
  t.after(() => clearBcfServerConfig());
  saveBcfServerConfig({ serverUrl: 'https://cde.example/bcf', bcfVersion: '  ', userId: LOCAL_BCF_USER, accessToken: 'token',
    refreshToken: '', tokenExpiresAt: 0, clientId: '', clientSecret: '', tokenRelay: '', projectId: '', projectName: '' });
  assert.equal(loadBcfServerConfig()?.bcfVersion, '2.1');
});
