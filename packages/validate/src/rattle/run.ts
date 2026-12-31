/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Runs one verified program: request on stdin, report on stdout, verdict in the exit status. */

import { spawn, type ChildProcess } from 'node:child_process';
import type { RattleBinaryName } from './locate.js';

/** Runs one verified program by name/path using the stdin/stdout/exit-status protocol. */
export type ProgramRunner = (
  name: RattleBinaryName,
  path: string,
  request: readonly Uint8Array[],
  accepted: readonly number[],
  timeoutMs: number,
) => Promise<ProgramResult>;

/** The engine is not installed, or this platform cannot run it. */
export class RattleUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RattleUnavailableError';
  }
}

/** A program crashed, timed out, or answered outside its documented protocol. No verdict exists. */
export class RattleExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RattleExecutionError';
  }
}

/** A program ran into its time limit. Its check is undecided, and the other programs are unaffected. */
export class RattleTimeoutError extends RattleExecutionError {
  constructor(message: string) {
    super(message);
    this.name = 'RattleTimeoutError';
  }
}

export interface ProgramResult {
  status: number;
  stdout: Buffer;
}

/**
 * Kills `child` with SIGKILL after `timeoutMs`. The `timeout` option of `spawn` does the same, but
 * its timer survives a program that never started and keeps the whole process alive until it fires.
 */
export function killAfter(child: ChildProcess, timeoutMs: number): void {
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  const stop = () => clearTimeout(timer);
  child.once('error', stop);
  child.once('close', stop);
}

export function runProgram(path: string, request: readonly Uint8Array[], accepted: readonly number[], timeoutMs: number): Promise<ProgramResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
    killAfter(child, timeoutMs);
    const chunks: Buffer[] = [];
    const fail = (why: string) => reject(new RattleExecutionError(`${path} ${why}`));
    child.once('error', error => fail(`could not run: ${error.message}`));
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    // A program that exits early closes its stdin. Its exit status says why.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') fail(`rejected its input: ${error.message}`); });
    child.once('close', (status, signal) => {
      if (status === null && child.killed) reject(new RattleTimeoutError(`${path} did not finish within ${timeoutMs} ms`));
      else if (status === null) fail(`was stopped by ${signal}`);
      else if (!accepted.includes(status)) fail(`failed with exit status ${status}`);
      else resolve({ status, stdout: Buffer.concat(chunks) });
    });
    for (const part of request) child.stdin.write(part);
    child.stdin.end();
  });
}
