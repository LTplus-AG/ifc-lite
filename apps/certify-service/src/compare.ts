/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Optional second opinion: runs `ifcopenshell.validate`, the open source engine
 * behind buildingSMART's validation service, as an isolated process. Its answer
 * is never part of the signed receipt.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReceiptFinding } from '@ifc-lite/certify-receipt';
import type { CompareConfig } from './config.js';
import { diffFindings, parseReference, type Diff } from './diff.js';

export type Comparison = ({ status: 'complete'; milliseconds: number } & Diff) | { status: 'unavailable' | 'timed-out' | 'failed'; reason: string };

const OUTPUT_LIMIT = 64 * 1024 * 1024;
/** Sets the address space limit, then becomes the command. The command and its arguments are never parsed by the shell. */
const LIMITED = 'ulimit -v "$1" || exit 126; shift; exec "$@"';

interface Outcome {
  code: number | null;
  stdout: string;
  stopped?: 'timed-out' | 'output';
}

function run({ command, timeoutMs, memoryMiB }: CompareConfig, directory: string, model: string): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', LIMITED, 'sh', String(memoryMiB * 1024), ...command, model], {
      cwd: directory, stdio: ['ignore', 'pipe', 'ignore'], detached: true,
      // Nothing of the service's environment, which holds the signing key.
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: directory, TMPDIR: directory, LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1' },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped: Outcome['stopped'];
    const stop = (reason: NonNullable<Outcome['stopped']>) => {
      stopped ??= reason;
      try {
        // The negative id reaches the whole process group.
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    };
    const timer = setTimeout(() => stop('timed-out'), timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_LIMIT) stop('output');
      else chunks.push(chunk);
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), ...(stopped ? { stopped } : {}) });
    });
  });
}

export async function compareWithReference(source: Uint8Array, verified: readonly ReceiptFinding[], config: CompareConfig | undefined): Promise<Comparison> {
  if (!config) return { status: 'unavailable', reason: 'This server has no comparison validator' };
  const started = Date.now();
  // The tool reads files only. The directory is private to this user and removed whatever happens.
  const directory = await mkdtemp(join(config.tempRoot, 'certify-'));
  try {
    const model = join(directory, 'model.ifc');
    await writeFile(model, source, { mode: 0o600 });
    const { code, stdout, stopped } = await run(config, directory, model);
    if (stopped === 'timed-out') return { status: 'timed-out', reason: `The comparison validator did not finish within ${config.timeoutMs / 1000} s` };
    if (stopped) return { status: 'failed', reason: 'The comparison validator wrote too much output' };
    const statements = parseReference(stdout);
    // It exits with 1 for a file with problems, but Python also does so when the tool itself breaks.
    const clean = code === 0 && statements.length === 0 && stdout.includes('No validation issues found');
    if (!clean && !(code === 1 && statements.length > 0)) return { status: 'failed', reason: `The comparison validator gave no usable answer (exit ${code})` };
    return { status: 'complete', milliseconds: Date.now() - started, ...diffFindings(verified, statements) };
  } catch (error) {
    if (error instanceof SyntaxError) return { status: 'failed', reason: 'The comparison validator wrote malformed JSON' };
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
