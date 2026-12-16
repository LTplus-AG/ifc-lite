/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { signRoomToken } from '../src/room-token.js';

const signingSecret = 'test-room-signing-secret';
const operatorToken = 'test-operator-credential';

it.each([
  { description: 'dedicated operator credential', signing: signingSecret, operator: operatorToken },
  { description: 'no operator credential with room authentication', signing: signingSecret, operator: undefined },
  { description: 'no operator credential in anonymous room mode', signing: undefined, operator: undefined },
  { description: 'reused room signing secret', signing: signingSecret, operator: signingSecret },
])('checks registry authorization with $description (#13705)', async ({ signing, operator }) => {
  const dir = await mkdtemp(join(tmpdir(), 'collab-registry-'));
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/bin.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('COLLAB_'))),
      COLLAB_HOST: '127.0.0.1',
      COLLAB_PORT: '0',
      COLLAB_DATA_DIR: dir,
      COLLAB_BLOB_GC: '0',
      COLLAB_TOKEN_SECRET: signing,
      COLLAB_LAYER_REGISTRY: '1',
      COLLAB_REGISTRY_TOKEN: operator,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close').catch((err: unknown) => {
    console.error('Registry entrypoint child failed', err);
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const startupDeadline = AbortSignal.timeout(15_000);
  try {
    if (operator && operator === signing) {
      expect(await once(child, 'close', { signal: startupDeadline })).toEqual([1, null]);
      expect(stderr).toContain('COLLAB_REGISTRY_TOKEN must differ from COLLAB_TOKEN_SECRET');
      return;
    }
    let stdout = '';
    let address: string | undefined;
    while (!address) {
      const [chunk] = await Promise.race([
        once(child.stdout, 'data', { signal: startupDeadline }),
        closed.then(() => { throw new Error(`Registry entrypoint exited: ${stderr}`); }),
      ]);
      stdout += String(chunk);
      address = /listening at ws:\/\/(127\.0\.0\.1:\d+)/.exec(stdout)?.[1];
    }
    const base = `http://${address}`;
    const auth = (token: string) => ({ authorization: `Bearer ${token}` });
    const roomToken = signRoomToken({ secret: signingSecret, roomId: 'room', role: 'admin' });

    expect((await fetch(`${base}/api/v1/refs`)).status).toBe(401);
    expect((await fetch(`${base}/api/v1/refs?token=${operatorToken}`)).status).toBe(401);
    expect((await fetch(`${base}/api/v1/refs`, { headers: auth(roomToken) })).status).toBe(401);
    expect((await fetch(`${base}/api/v1/refs`, { headers: auth(operatorToken) })).status).toBe(operator ? 200 : 401);
    if (!operator) return;
    expect((await fetch(`${base}/api/v1/refs/main`, {
      method: 'PUT',
      headers: { ...auth(operatorToken), 'content-type': 'application/json' },
      body: JSON.stringify({ layers: [] }),
    })).status).toBe(201);
    expect((await fetch(`${base}/blobs`, { headers: auth(operatorToken) })).status).toBe(401);
  } finally {
    child.kill();
    await closed;
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
