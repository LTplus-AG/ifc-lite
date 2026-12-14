/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { CheckpointStore, FlowCheckpoint, StoredCheckpoint } from '@ifc-lite/flow/checkpoint';
import type { ToolContext } from './context.js';
import { ToolErrorCode, ToolExecutionError } from './errors.js';
import { prepareSafeWritePath, type PathContext } from './safe-path.js';
import { SAFE_WRITE_CHILD_SOURCE } from './safe-write-child.js';
import type { SafeWritePlan } from './safe-write-plan.js';

interface ChildFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

interface ChildSuccess<T> {
  readonly ok: true;
  readonly result: T;
}

interface WriteOptions {
  readonly encoding?: BufferEncoding;
  readonly mode?: number;
}

type CheckpointMethod = 'load' | 'read' | 'write';

/**
 * Replace an approved output through a retained allowed-root directory.
 * Missing descendants are created relative to that root, and a random
 * exclusive sibling is renamed over the leaf so links are never followed.
 */
export async function writeOutputFile(
  path: string,
  data: string | Uint8Array,
  ctx: PathContext,
  options: WriteOptions = {},
): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  const payload = typeof data === 'string'
    ? Buffer.from(data, options.encoding ?? 'utf-8')
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  await runChild<null>({ ...plan, operation: 'write', mode: options.mode }, payload);
}

/** Create and anchor-check missing output parents without touching the leaf. */
export async function prepareOutputDirectory(path: string, ctx: PathContext): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  await runChild<null>({ ...plan, operation: 'prepare' });
}

/** Remove an approved output without following a replacement leaf link. */
export async function removeOutputFile(path: string, ctx: PathContext): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  await runChild<null>({ ...plan, operation: 'remove' });
}

/** MCP checkpoint storage whose lock, temporary, and destination paths share the anchored parent. */
export class SafeCheckpointStore implements CheckpointStore {
  constructor(
    readonly path: string,
    private readonly ctx: ToolContext,
  ) {}

  read(id: string): Promise<StoredCheckpoint | null> {
    return this.call<StoredCheckpoint | null>('read', [id]);
  }

  write(checkpoint: FlowCheckpoint, expected: number | null): Promise<boolean> {
    return this.call<boolean>('write', [checkpoint, expected]);
  }

  load(): Promise<StoredCheckpoint> {
    return this.call<StoredCheckpoint>('load', []);
  }

  private async call<T>(method: CheckpointMethod, args: readonly unknown[]): Promise<T> {
    const plan = await unchangedPlan(this.path, this.ctx);
    return await runChild<T>({
      ...plan,
      operation: 'checkpoint',
      checkpointMethod: method,
      checkpointArgs: args,
      checkpointModule: checkpointModule(),
    });
  }
}

function checkpointModule(): string {
  return pathToFileURL(
    createRequire(import.meta.url).resolve('@ifc-lite/flow/checkpoint-file'),
  ).href;
}

async function unchangedPlan(path: string, ctx: PathContext): Promise<SafeWritePlan> {
  const plan = await prepareSafeWritePath(path, ctx);
  if (plan.path !== path) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Output destination '${path}' changed after validation.`,
      details: { resolved: plan.path, reason: 'path-changed' },
    });
  }
  return plan;
}

async function runChild<T>(
  config: SafeWritePlan & Record<string, unknown>,
  payload = Buffer.alloc(0),
): Promise<T> {
  const header = Buffer.from(JSON.stringify(config), 'utf-8');
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(header.length);
  const child = spawn(process.execPath, ['--eval', SAFE_WRITE_CHILD_SOURCE], {
    cwd: config.anchor,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  const completion = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', () => resolve());
  });
  let inputError: NodeJS.ErrnoException | undefined;
  child.stdin.on('error', (error: NodeJS.ErrnoException) => {
    // A rejected request can close stdin before the buffered body is sent;
    // the structured child response remains the useful error in that case.
    if (error.code !== 'EPIPE') inputError = error;
  });
  child.stdin.write(length);
  child.stdin.write(header);
  child.stdin.end(payload);
  await completion;
  if (inputError) throw inputError;
  let response: ChildFailure | ChildSuccess<T>;
  try {
    response = JSON.parse(Buffer.concat(stdout).toString('utf-8')) as ChildFailure | ChildSuccess<T>;
  } catch {
    const detail = Buffer.concat(stderr).toString('utf-8').trim();
    throw new ToolExecutionError({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: `The safe output helper failed${detail ? `: ${detail}` : '.'}`,
    });
  }
  if (response.ok) return response.result;
  if (response.code === 'SAFE_PATH_CHANGED') {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: response.message,
      details: { reason: 'path-changed' },
    });
  }
  const error = new Error(response.message) as NodeJS.ErrnoException;
  error.code = response.code;
  throw error;
}
