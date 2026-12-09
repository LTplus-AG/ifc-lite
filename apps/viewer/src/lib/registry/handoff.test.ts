/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { startServer, closeAll, send } from '../../../../../packages/oci/test/fake-registry.js';
import { pushRegistry } from '../../../../../packages/oci/test/push-registry.js';
import { handoffContext, handoffLink, readHandoff, registryConnections, HANDOFF_PROTOCOL } from './handoff-contract';
import { exchangeRegistryToken, resourceAllows, resourceSession } from './handoff-auth';
import { browseRepositoryVersions, pullHandoff, pushHandoff } from './handoff-client';

afterEach(closeAll);
const issuer = 'https://login.example.test/realms/demo';
const connection = { registry:'https://files.example.test', authorization_server:issuer, client_id:'ifc-lite' };

test('a handoff is a pinned content locator and accepts an independent authorization issuer', () => {
  const value = { protocol:HANDOFF_PROTOCOL, source:{registry:connection.registry,repository:'project/model',digest:'sha256:'+'a'.repeat(64)},intent:'edit' };
  const encoded = Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.deepEqual(readHandoff('https://viewer.example.test/open-artifact#handoff='+encoded,[connection]),value);
  assert.throws(() => handoffContext({...value,source:{...value.source,registry:'https://unknown.example.test'}},[connection]));
  assert.throws(() => handoffContext({...value,source:{...value.source,digest:'issued'}},[connection]));
  for (const damaged of ['abcde', Buffer.from('{"protocol":').toString('base64url')]) {
    assert.throws(() => readHandoff('https://viewer.example.test/open-artifact#handoff='+damaged,[connection]),/choose Open with again/);
  }
});

test('a trailing-slash view handoff requires only its source store to be configured (#11794)', () => {
  const source = { registry: connection.registry, repository: 'project/model', digest: 'sha256:' + 'a'.repeat(64) };
  const view = { protocol: HANDOFF_PROTOCOL, source, intent: 'view' };
  const destination = { registry: 'https://unsaved.example.test', repository: 'project/revisions' };
  for (const value of [view, { ...view, destination }]) {
    const encoded = Buffer.from(JSON.stringify(value)).toString('base64url');
    assert.deepEqual(readHandoff('https://viewer.example.test/open-artifact/#handoff=' + encoded, [connection]), value);
  }
  assert.throws(() => handoffContext({ ...view, destination: { ...destination, registry: 'https://unsaved.example.test/folder' } }, [connection]), /without a folder/);
});

test('only a single zero-based query selector opens a file in View (#13099)', () => {
  const source = { registry: connection.registry, repository: 'project/model', digest: 'sha256:' + 'a'.repeat(64) };
  const view = { protocol: HANDOFF_PROTOCOL, source, intent: 'view' };
  function launch(value: unknown, search = '') {
    return readHandoff('https://viewer.example.test/open-artifact' + search + '#handoff=' + Buffer.from(JSON.stringify(value)).toString('base64url'), [connection]);
  }
  assert.deepEqual(launch(view, '?layer=0'), { ...view, source: { ...source, layer: 0 } });
  assert.deepEqual(launch({ ...view, source: { ...source, layer: 2 } }), view);
  for (const query of ['?layer=', '?layer=-1', '?layer=1.5', '?layer=1&layer=2', '?layer=9007199254740992', '?other=1', '?layer=1&other=2']) {
    assert.throws(() => launch(view, query), /choose Open with again|Choose a file to view/);
  }
  assert.throws(() => launch({ ...view, intent: 'edit' }, '?layer=1'), /Choose a file to view/);
});

test('a single-label intranet registry host can be browsed (#9638 review)', async t => {
  const registry='https://registry';
  assert.equal(registryConnections(JSON.stringify([{...connection,registry}]))[0].registry,registry);
  const scope='repository:project/model:pull';
  const session=resourceSession({access_token:'opaque',token_type:'Bearer',expires_in:300,scope},{...connection,registry},scope);
  const requested: string[]=[];
  t.mock.method(globalThis,'fetch',async (input: RequestInfo | URL) => {
    requested.push(String(input instanceof Request ? input.url : input));
    return Response.json({name:'project/model',tags:[]});
  });
  assert.deepEqual(await browseRepositoryVersions(registry,'project/model',session,new AbortController().signal),{versions:[],remaining:[]});
  assert.deepEqual(requested,['https://registry/v2/project/model/tags/list']);
});

test('ordinary OAuth responses support downscoping and require no Subsoil session or identity fields', () => {
  const requested='repository:project/model:pull,push';
  const session=resourceSession({access_token:'opaque',token_type:'Bearer',expires_in:300,scope:'repository:project/model:pull'},connection,requested);
  assert.equal(session.scope,'repository:project/model:pull');
  assert.throws(() => resourceSession({access_token:'opaque',token_type:'Bearer',expires_in:300,scope:'repository:other/model:pull'},connection,requested));
});

test('identity scopes an issuer adds by default do not block a repository grant (#9638 review)', () => {
  const requested='repository:project/model:pull';
  // Keycloak returns its default client scopes alongside the requested ones.
  const session=resourceSession({access_token:'opaque',token_type:'Bearer',expires_in:300,scope:'profile email repository:project/model:pull'},connection,requested);
  assert(resourceAllows(session,'project/model','pull'));
  assert.equal(resourceAllows(session,'project/model','push'),false);
  assert.throws(() => resourceSession({access_token:'opaque',token_type:'Bearer',expires_in:300,scope:'profile email'},connection,requested),/granted no access to the requested folder/);
  assert.throws(() => resourceSession({access_token:'opaque',token_type:'Bearer',expires_in:300,scope:'profile repository:project/model:delete'},connection,requested),/unsupported/);
});

test('push and pull use OCI and isolate source/destination tokens at the actual HTTP boundary', async () => {
  const fixture=pushRegistry({repository:'project/model',accept:authorization => authorization==='Bearer destination'});
  const server=await startServer(fixture.handler), scope='repository:project/model:pull,push';
  const session=resourceSession({access_token:'destination',token_type:'Bearer',expires_in:300,scope},{...connection,registry:server.origin},scope);
  const bytes=new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;');
  const saved=await pushHandoff(server.origin,'project/model','edited',bytes,'edited.ifc',session);
  for (const intent of ['view', 'edit'] as const) {
    const handoff = readHandoff('https://viewer.example.test' + handoffLink(saved, intent), [{ ...connection, registry: server.origin }]);
    assert.equal(handoff.intent, intent);
    const received = await pullHandoff(handoff.source, session);
    assert.deepEqual(received, { bytes, filename: 'edited.ifc' });
  }
  assert(server.requests.filter(r => r.authorization).every(r => r.authorization==='Bearer destination'));
  const before=server.requests.length;
  await assert.rejects(pushHandoff(server.origin,'project/model','edited',bytes,'edited.ifc',session),/already exists/);
  assert(server.requests.slice(before).every(r => r.method==='GET'),'an existing version must be rejected before uploading');
  const afterExisting=server.requests.length;
  const other={...session,registry:'https://other.example.test'};
  await assert.rejects(pullHandoff(saved,other),/Sign in/);
  assert.equal(server.requests.length,afterExisting,'a token for another registry never reaches this server');
});

test('token exchange scopes direct OCI publication to the configured repository (#9638)', async () => {
  const repository = 'project/model';
  const fixture = pushRegistry({ repository, accept: value => value === 'Bearer registry-only' });
  const registry = await startServer(fixture.handler);
  const scope = 'repository:project/model:pull repository:project/model:push';
  const tokenType = 'urn:ietf:params:oauth:token-type:access_token';
  const provider = await startServer(async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/exchange');
    assert.equal(req.headers.authorization, undefined);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    assert.deepEqual(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString())), {
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      client_id: 'ifc-lite',
      resource: registry.origin,
      scope,
      subject_token: 'login-only',
      subject_token_type: tokenType,
      requested_token_type: tokenType,
    });
    return send(res, { body: JSON.stringify({
      access_token: 'registry-only', token_type: 'Bearer', expires_in: 300, issued_token_type: tokenType, scope,
    }) });
  });
  const settings = {
    endpoint: provider.origin + '/exchange',
    authorization_resource: provider.origin + '/files',
    read_scope: 'read',
    write_scope: 'read write',
  };
  const configured = { ...connection, registry: registry.origin, token_exchange: settings };
  const [trusted] = registryConnections(JSON.stringify([configured]));
  assert.throws(() => registryConnections(JSON.stringify([{
    ...configured, token_exchange: { ...settings, endpoint: 'https://other.example.test/exchange' },
  }])), /resource origin/);

  const signal = new AbortController().signal;
  const session = await exchangeRegistryToken(trusted, 'login-only', scope, signal);
  const bytes = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;');
  const uploaded = await pushHandoff(registry.origin, repository, 'model-v1', bytes, 'edited.ifc', session, signal);
  assert.deepEqual((await pullHandoff(uploaded, session, signal)).bytes, bytes);
  assert.equal(fixture.store.tags.get('model-v1'), uploaded.digest);
  const credentials = registry.requests.flatMap(request => request.authorization ? [request.authorization] : []);
  assert(credentials.length > 0 && credentials.every(value => value === 'Bearer registry-only'));
});
