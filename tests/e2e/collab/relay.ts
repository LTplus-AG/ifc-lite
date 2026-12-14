/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A disposable signed relay for the collab e2e specs: the built
 * `@ifc-lite/collab-server` binary on an ephemeral loopback port, with a
 * random `COLLAB_TOKEN_SECRET` and a temp data dir — exactly the
 * `docs/contributing/collaboration-testing.md` §3 flow, minus the fixed port.
 * No existing room, user or token is touched; `stop()` kills the process and
 * deletes its data.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectOutput, freePort, stopProcess } from './process';

export interface Relay {
  /** `ws://127.0.0.1:<port>` — what the viewer's `ifc-lite:collab:server-url` override is set to. */
  wsUrl: string;
  /** `http://127.0.0.1:<port>` — the token / blob routes. */
  httpUrl: string;
  port: number;
  dataDir: string;
  /** Lines the server wrote to stdout/stderr (for the evidence JSON and failure output). */
  log: string[];
  stop(): Promise<void>;
}

export function relayBinary(root: string): string {
  return join(root, 'packages/collab-server/dist/bin.js');
}

async function waitForHealth(httpUrl: string, child: ChildProcess, log: string[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`collab-server exited with ${child.exitCode}:\n${log.join('\n')}`);
    try {
      const res = await fetch(`${httpUrl}/healthz`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`collab-server did not become healthy within ${timeoutMs}ms:\n${log.join('\n')}`);
}

/** Start the relay; throws when the binary is not built (`pnpm --filter @ifc-lite/collab-server build`). */
export async function startRelay(root: string): Promise<Relay> {
  const bin = relayBinary(root);
  if (!existsSync(bin)) throw new Error(`${bin} missing — run pnpm --filter @ifc-lite/collab-server build`);
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'ifc-lite-relay-'));
  const log: string[] = [];
  const child = spawn(process.execPath, [bin], {
    env: {
      ...process.env,
      COLLAB_HOST: '127.0.0.1',
      COLLAB_PORT: String(port),
      COLLAB_DATA_DIR: dataDir,
      COLLAB_TOKEN_SECRET: randomBytes(32).toString('hex'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  collectOutput(child, log);
  const httpUrl = `http://127.0.0.1:${port}`;
  const stop = async (): Promise<void> => {
    await stopProcess(child);
    rmSync(dataDir, { recursive: true, force: true });
  };
  try {
    await waitForHealth(httpUrl, child, log, 30_000);
  } catch (err) {
    await stop();
    throw err;
  }
  return { wsUrl: `ws://127.0.0.1:${port}`, httpUrl, port, dataDir, log, stop };
}
