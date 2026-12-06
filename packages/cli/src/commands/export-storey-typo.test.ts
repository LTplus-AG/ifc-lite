/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `export --storey <typo>` used its own name/expressId/substring match
 * instead of the one `query --storey` uses. It now resolves through the
 * shared `resolveStoreys`, so a mistyped name is refused with the same
 * message.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { exportCommand } from './export.js';
import { queryCommand } from './query.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_IFC = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');

class ProcessExited extends Error {}

async function run(fn: () => Promise<void>): Promise<{ stderr: string; exited: boolean }> {
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((c: string) => {
    stderr += c;
    return true;
  }) as typeof process.stderr.write);
  vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new ProcessExited();
  }) as never);
  try {
    await fn();
    return { stderr, exited: false };
  } catch (e) {
    if (e instanceof ProcessExited) return { stderr, exited: true };
    throw e;
  } finally {
    vi.restoreAllMocks();
  }
}

describe('export --storey with an unknown storey', () => {
  afterEach(() => vi.restoreAllMocks());

  it('exits non-zero with the same message as query --storey', async () => {
    const exp = await run(() => exportCommand([SAMPLE_IFC, '--format', 'csv', '--storey', 'Typo Level']));
    const qry = await run(() => queryCommand([SAMPLE_IFC, '--storey', 'Typo Level']));
    expect(exp.exited).toBe(true);
    expect(qry.exited).toBe(true);
    expect(exp.stderr).toContain('Storey "Typo Level" not found');
    expect(exp.stderr).toBe(qry.stderr);
  });
});
