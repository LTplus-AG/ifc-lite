/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { CheckpointStore, FlowCheckpoint, StoredCheckpoint } from '@ifc-lite/flow/checkpoint';
import type { ToolContext } from './context.js';
import { ToolErrorCode, ToolExecutionError } from './errors.js';
import { pinAllowedRoots, prepareSafeWritePath, type PathContext, type PathMode } from './safe-path.js';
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
  await runChild<null>({ ...plan, operation: 'write', mode: options.mode, exclusive: options.exclusive === true },
    { payload, signal: ctx.signal });
}

/** Create and anchor-check missing output parents without touching the leaf. */
export async function prepareOutputDirectory(
  path: string,
  ctx: PathContext,
  beforeDispatch?: () => void,
): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  beforeDispatch?.();
  await runChild<null>({ ...plan, operation: 'prepare' }, { signal: ctx.signal });
}

/** Remove an approved output without following a replacement leaf link. */
export async function removeOutputFile(
  path: string,
  ctx: PathContext,
  beforeDispatch?: () => void,
): Promise<void> {
  const plan = await unchangedPlan(path, ctx);
  beforeDispatch?.();
  await runChild<null>({ ...plan, operation: 'remove' }, { signal: ctx.signal });
}

/** MCP checkpoint storage whose lock, temporary, and destination paths share the anchored parent. */
export class SafeCheckpointStore implements CheckpointStore {
  /**
   * Roots pinned when the store is built (read synchronously before the first
   * await), so unloading a model cannot strand the checkpoint. Pinned without
   * the tool call's signal: a flow writes its paused checkpoint after
   * cancellation, so only the timeout may stop the helper.
   */
  private readonly pinned: Promise<PathContext>;

  constructor(
    readonly path: string,
    ctx: ToolContext,
  ) {
    this.pinned = pinAllowedRoots({ config: ctx.config, registry: ctx.registry });
    // Surfaced by the first call that awaits it.
    this.pinned.catch(() => {});
  }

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
    const plan = await unchangedPlan(this.path, await this.pinned, method === 'write' ? 'write' : 'read');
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

/**
 * Operations with no payload (prepare, remove, checkpoint) finish in well
 * under a second; one that runs this long is blocked, e.g. opening a FIFO
 * swapped in after the regular-file check. Payload writes are bounded by the
 * caller's signal instead, since a large export on a slow disk is legitimate.
 */
export const SHORT_OPERATION_TIMEOUT_MS = 60_000;

/**
 * A cancelled write stops feeding the helper, which then refuses the short
 * payload and removes its own partial file. One still running this long
 * after that is hung and is killed.
 */
export const CANCEL_GRACE_MS = 5_000;

interface RunOptions {
  readonly payload?: Uint8Array;
  readonly signal?: AbortSignal;
}

function helperStartFailure(error: unknown): ToolExecutionError {
  const code = (error as NodeJS.ErrnoException).code;
  return new ToolExecutionError({
    code: ToolErrorCode.INTERNAL_ERROR,
    message: `The safe output helper could not start (${code ?? 'unknown error'}): it runs this server's Node binary at '${process.execPath}' as a child process.`,
    hint: code === 'ENOENT'
      ? 'The Node binary was removed or replaced (for example by a Node upgrade); restart the MCP server.'
      : code === 'ERR_ACCESS_DENIED'
        ? 'Under Node\'s permission model, allow child processes (--allow-child-process).'
        : undefined,
    details: { reason: 'helper-start', errno: code },
  });
}

async function runChild<T>(
  config: SafeWritePlan & Record<string, unknown>,
  { payload = new Uint8Array(0), signal }: RunOptions = {},
): Promise<T> {
  const timeoutMs = config.operation === 'write' ? undefined : SHORT_OPERATION_TIMEOUT_MS;
  const cancelled = (detail: string) => new ToolExecutionError({
    code: ToolErrorCode.CANCELLED,
    message: `The ${String(config.operation)} of '${config.path}' was cancelled ${detail}.`,
  });
  if (signal?.aborted) throw cancelled('before it started');
  const header = Buffer.from(JSON.stringify({ ...config, payloadLength: payload.byteLength }), 'utf-8');
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(header.length);
  // Host preloads (NODE_OPTIONS --require/--import) must not run in, or write
  // to the stdout of, the helper whose stdout is the structured response.
  // ELECTRON_RUN_AS_NODE: an Electron host's execPath must run the helper as
  // plain Node, not launch the app. It has no effect under Node itself.
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(process.execPath, ['--eval', SAFE_WRITE_CHILD_SOURCE], {
      cwd: config.anchor,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    // Node's permission model refuses the spawn synchronously.
    throw helperStartFailure(error);
  }
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  // Killing a helper mid-swap could leave a partial or missing destination,
  // so it is killed only when it is hung: past the timeout of a payload-free
  // operation, or past the grace period after a cancelled write.
  let stopped: ToolExecutionError | undefined;
  let aborted = false;
  let grace: NodeJS.Timeout | undefined;
  const stop = (reason: ToolExecutionError) => {
    stopped ??= reason;
    child.kill('SIGKILL');
  };
  const onAbort = () => {
    aborted = true;
    // Unsent payload is dropped; the helper sees a short body and cleans up.
    child.stdin.destroy();
    grace = setTimeout(() => stop(cancelled('and its helper was stopped')), CANCEL_GRACE_MS);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => stop(new ToolExecutionError({
    code: ToolErrorCode.TIMEOUT,
    message: `The safe output helper did not finish within ${timeoutMs / 1000} s and was stopped.`,
  })), timeoutMs);
  const completion = new Promise<void>((resolve, reject) => {
    child.once('error', (error: NodeJS.ErrnoException) => {
      // spawn reports a missing cwd and a missing executable both as ENOENT.
      if (error.code === 'ENOENT' && !existsSync(config.anchor)) {
        reject(new ToolExecutionError({
          code: ToolErrorCode.PERMISSION_DENIED,
          message: 'The allowed-root directory changed before the write.',
          details: { reason: 'path-changed' },
        }));
      } else {
        reject(child.pid === undefined ? helperStartFailure(error) : error);
      }
    });
    child.once('close', () => resolve());
  }).finally(() => {
    signal?.removeEventListener('abort', onAbort);
    if (timer) clearTimeout(timer);
    if (grace) clearTimeout(grace);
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
  if (stopped) throw stopped;
  if (inputError && !aborted) throw inputError;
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
  // A cancel that arrived after the helper finished does not undo its work.
  if (response.ok) return response.result;
  if (aborted) throw cancelled('before it finished; nothing was written');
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
