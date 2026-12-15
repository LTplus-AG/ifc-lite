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

function check(bcfPublicationGrants?: readonly string[]) {
  const ctx: ToolContext = { registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS,
    log: SILENT_LOGGER, signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, bcfPublicationGrants } };
  const tool = buildDefaultToolRegistry().get('bcf_publication_check');
  if (!tool) throw new Error('bcf_publication_check is not registered');
  return Promise.resolve().then(() => tool.handler({ entry_id: 'missing-entry', token_env: 'BCF_GRANT_TEST_TOKEN',
    capabilities: ['network.fetch:bcf.example.test', 'secret.read:BCF_GRANT_TEST_TOKEN'] }, ctx));
}

it('refuses a caller-requested token_env secret the host did not grant', async () => {
  for (const grants of [undefined, [], ['secret.read:OTHER_TOKEN'], ['network.fetch:bcf.example.test']]) {
    await expect(check(grants)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      message: 'the host did not grant secret.read:BCF_GRANT_TEST_TOKEN for BCF publication checks.',
    });
  }
  // A wildcard host grant is malformed, so the check fails closed.
  await expect(check(['secret.read:*'])).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
});

it('reads token_env once the host granted that exact secret', async () => {
  // The grant passes; the unknown entry then fails in the gateway, not on authorization.
  const error = await check(['secret.read:BCF_GRANT_TEST_TOKEN']).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toMatchObject({ code: 'PERMISSION_DENIED' });
});
