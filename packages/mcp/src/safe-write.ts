/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { CheckpointStore, FlowCheckpoint, StoredCheckpoint } from '@ifc-lite/flow/checkpoint';
import type { ToolContext } from './context.js';
import { ToolErrorCode, ToolExecutionError } from './errors.js';
import { prepareSafeWritePath, type PathContext, type PathMode } from './safe-path.js';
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
  /** Refuse an existing destination instead of replacing it (`flag: 'wx'`). */
  readonly exclusive?: boolean;
  /** Runs after planning, just before the helper touches the file (cancel and scope checks). */
  readonly beforeDispatch?: () => void;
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
  options.beforeDispatch?.();
  const payload: Uint8Array = typeof data === 'string'
    ? Buffer.from(data, options.encoding ?? 'utf-8')
    : data;
  await runChild<null>({ ...plan, operation: 'write', mode: options.mode, exclusive: options.exclusive === true }, payload);
}

/** Create and anchor-check missing output parents without touching the leaf. */
export async function prepareOutputDirectory(
  path: string,
  ctx: PathContext,
  beforeDispatch?: () => void,
): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  beforeDispatch?.();
  await runChild<null>({ ...plan, operation: 'prepare' });
}

/** Remove an approved output without following a replacement leaf link. */
export async function removeOutputFile(
  path: string,
  ctx: PathContext,
  beforeDispatch?: () => void,
): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  beforeDispatch?.();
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
    const plan = await unchangedPlan(this.path, this.ctx, method === 'write' ? 'write' : 'read');
    return runChild<T>({
      ...plan,
      operation: 'checkpoint',
      checkpointMethod: method,
      checkpointArgs: args,
      checkpointModule: checkpointModule(),
    });
  }
}

let checkpointModuleUrl: string | undefined;
/** Resolved once: the module location cannot change while the host runs. */
function checkpointModule(): string {
  return checkpointModuleUrl ??= pathToFileURL(
    createRequire(import.meta.url).resolve('@ifc-lite/flow/checkpoint-file'),
  ).href;
}

async function unchangedPlan(
  path: string,
  ctx: PathContext,
  purpose: PathMode = 'write',
): Promise<SafeWritePlan> {
  const plan = await prepareSafeWritePath(path, ctx, purpose);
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
  payload: Uint8Array = new Uint8Array(0),
): Promise<T> {
  const header = Buffer.from(JSON.stringify({ ...config, payloadLength: payload.byteLength }), 'utf-8');
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(header.length);
  // Host preloads (NODE_OPTIONS --require/--import) must not run in, or write
  // to the stdout of, the helper whose stdout is the structured response.
  // ELECTRON_RUN_AS_NODE: an Electron host's execPath must run the helper as
  // plain Node, not launch the app. It has no effect under Node itself.
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  const child = spawn(process.execPath, ['--eval', SAFE_WRITE_CHILD_SOURCE], {
    cwd: config.anchor,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  const completion = new Promise<void>((resolve, reject) => {
    child.once('error', (error: NodeJS.ErrnoException) => {
      // spawn reports a missing cwd and a missing executable both as ENOENT.
      reject(error.code === 'ENOENT' && !existsSync(config.anchor)
        ? new ToolExecutionError({
          code: ToolErrorCode.PERMISSION_DENIED,
          message: 'The allowed-root directory changed before the write.',
          details: { reason: 'path-changed' },
        })
        : error);
    });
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
  // Diagnostics the helper printed (checkpoint lock warnings) reach the same
  // stderr they did when the store ran in-process.
  const diagnostics = Buffer.concat(stderr).toString('utf-8').trim();
  if (diagnostics) process.stderr.write(`${diagnostics}\n`);
  if (response.ok) return response.result;
  if (response.code === 'SAFE_PATH_CHANGED') {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: response.message,
      details: { reason: 'path-changed' },
    });
  }
  const error = new Error(response.message) as NodeJS.ErrnoException;
  if (response.code && response.code !== 'UNKNOWN') error.code = response.code;
  throw error;
}
