/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #13715: the caller requests token_env's secret; only the host grants it. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { buildDefaultToolRegistry } from './index.js';

let outbox: string;
beforeEach(async () => {
  outbox = await mkdtemp(join(tmpdir(), 'ifc-mcp-bcf-grants-'));
  vi.stubEnv('IFCLITE_BCF_OUTBOX_DIR', outbox);
  vi.stubEnv('BCF_GRANT_TEST_TOKEN', 'host-bearer-token');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(outbox, { recursive: true, force: true });
});

const tool = buildDefaultToolRegistry().get('bcf_publication_check');

async function check(bcfPublicationGrants?: readonly string[]) {
  const ctx: ToolContext = { registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS,
    log: SILENT_LOGGER, signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, bcfPublicationGrants } };
  if (!tool) throw new Error('bcf_publication_check is not registered');
  return await tool.handler({ entry_id: 'missing-entry', token_env: 'BCF_GRANT_TEST_TOKEN',
    capabilities: ['network.fetch:bcf.example.test', 'secret.read:BCF_GRANT_TEST_TOKEN'] }, ctx);
}

it('refuses a caller-requested token_env secret the host did not grant', async () => {
  for (const grants of [undefined, [], ['secret.read:OTHER_TOKEN'], ['secret.read:*'], ['network.fetch:bcf.example.test']]) {
    await expect(check(grants)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      message: 'the host did not grant secret.read:BCF_GRANT_TEST_TOKEN for BCF publication checks.',
    });
  }
});

it('refuses a JS embedder grant passed as a string instead of an array', async () => {
  // A string would make `.includes` a substring match, so the _PROD grant
  // would wrongly cover BCF_GRANT_TEST_TOKEN.
  const stringGrant = 'secret.read:BCF_GRANT_TEST_TOKEN_PROD' as unknown as readonly string[];
  await expect(check(stringGrant)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});

it('reads token_env once the host granted that exact secret', async () => {
  const granted = ['secret.read:BCF_GRANT_TEST_TOKEN'];
  // Past authorization the environment is read: an unset variable is reported...
  vi.stubEnv('BCF_GRANT_TEST_TOKEN', '');
  await expect(check(granted)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: 'token_env must name a set nonempty secret.' });
  // ...and a set one lets the check reach the gateway, which refuses the unknown entry.
  vi.stubEnv('BCF_GRANT_TEST_TOKEN', 'host-bearer-token');
  await expect(check(granted)).rejects.toThrow('BCF publication refused: invalid entry id');
});
