/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { startLocalBcfServer, LOCAL_BCF_PROJECT, LOCAL_BCF_TOKEN, LOCAL_BCF_USER } from '@/test/bcf-http-server';
import { clearBcfServerConfig, createConnectedClient, loadBcfServerConfig, pullBcfServerProject,
  saveBcfServerConfig, signInWithToken } from './bcf-server';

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
  assert.equal(loadBcfServerConfig()?.bcfVersion, undefined);
  // The peer serves 2.1 only, so this succeeds only on the 2.1 routes.
  assert.equal((await (await createConnectedClient()).getProjects())[0]?.project_id, LOCAL_BCF_PROJECT);
});
