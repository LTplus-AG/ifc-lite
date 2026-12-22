/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The idle evaluator thread must not keep a stdio server alive once its client is gone (LTplus-AG/ifcx-param#34). */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
if (!existsSync(CLI)) console.warn('[mcp] skipping the param stdio test: run `pnpm --filter @ifc-lite/mcp build`');

it.skipIf(!existsSync(CLI))('a stdio server exits at end of input after a param call', async () => {
  const child = spawn(process.execPath, [CLI], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const request = async (id: number, method: string, params: object) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error(`the server ended before it answered ${method}`);
      const message = JSON.parse(value) as { id?: number; result?: { structuredContent?: unknown } };
      if (message.id === id) return message.result;
    }
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    await request(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'param-stdio', version: '1' } });
    const explained = await request(2, 'tools/call', { name: 'param_explain', arguments: { code: 'range' } });
    expect(explained?.structuredContent).toMatchObject({ ok: true });
    child.stdin.end();
    const hung = new Promise((resolve) => { timer = setTimeout(() => resolve('still running'), 15_000); });
    expect(await Promise.race([exited, hung])).toEqual([0, null]);
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}, 90_000);
