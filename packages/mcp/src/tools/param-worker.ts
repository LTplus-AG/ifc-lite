/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs the ifcx-param tools in one worker thread per process.
 *
 * A call is synchronous wasm and may take up to 120 s, so on the event loop it
 * would hold up every other request, cancellations included. In a worker the
 * server keeps answering, a cancel stops the work by ending the thread, and a
 * trapped or exhausted evaluator goes away with its thread. The thread and the
 * wasm load on the first call and serve every later one, one call at a time.
 */

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { EvaluationFile } from '@ifc-lite/ifcx';
import type { ToolResult } from 'ifcx-param/tools';
import type { ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError, describeThrown } from '../errors.js';
import { PARAM_WORKER_SOURCE } from './param-worker-source.js';

/** Where the worker finds the evaluator: two file URLs and the path of the wasm. */
export interface ParamModules { evaluator: string; tools: string; wasm: string }

export interface ParamAnswer { result: ToolResult; text: string }

type Reply = ParamAnswer | { error: string };

/** The package stops its flex cases after 120 s; this ends a call that does not stop by itself. Counted from the call's turn, not its arrival. */
const LIMIT_MS = 180_000;
/** Calls waiting or running, process-wide. Each may hold a 4 MiB document. */
const MAX_CALLS = 16;
const PROGRESS_MS = 10_000;

function packageModules(): ParamModules {
  const require = createRequire(import.meta.url);
  const url = (id: string) => pathToFileURL(require.resolve(id)).href;
  return { evaluator: url('ifcx-param'), tools: url('ifcx-param/tools'), wasm: require.resolve('ifcx-param/wasm') };
}

/** No pinned document: what a new thread has. */
const NOTHING: EvaluationFile = { documents: [], meshes: [] };

const sameTexts = (a: readonly string[], b: readonly string[]) => a === b || (a.length === b.length && a.every((text, i) => text === b[i]));

/**
 * The arguments cross as JSON text: a structured clone overflows the stack at
 * a nesting the evaluator itself answers with a diagnostic.
 */
function argsText(args: Record<string, unknown>): string {
  try {
    return JSON.stringify(args);
  } catch (err) {
    throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: `The arguments cannot be written as JSON: ${describeThrown(err)}` });
  }
}

/** Resolves once the calls before this one ended; rejects at once when this one is cancelled first. */
function turn(before: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(cancelled());
    signal.addEventListener('abort', onAbort, { once: true });
    void before.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

const cancelled = () => new ToolExecutionError({ code: ToolErrorCode.CANCELLED, message: 'Call cancelled by the client.' });

export class ParamWorker {
  private worker: Worker | null = null;
  private last: Promise<void> = Promise.resolve();
  private calls = 0;
  /** The documents the thread's tools were made with: sent again only when a call brings others. */
  private held = NOTHING;
  /** A call is using the thread, so a failure of the thread is that call's to report. */
  private busy = false;

  constructor(
    private readonly modules: () => object = packageModules,
    private readonly limitMs = LIMIT_MS,
    private readonly source = PARAM_WORKER_SOURCE,
  ) {}

  /**
   * Runs tool `name` after the calls before it. A pin is found in `file` only, and in none without them: every
   * session shares the thread. `'unused'` is for a tool that looks nothing up, so that the thread keeps those it has.
   */
  async call(
    name: string, args: Record<string, unknown>, ctx: Pick<ToolContext, 'signal' | 'progress' | 'log'>,
    file: EvaluationFile | 'unused' = NOTHING, revision?: Int32Array,
  ): Promise<ParamAnswer> {
    if (ctx.signal.aborted) throw cancelled();
    if (this.calls >= MAX_CALLS) {
      throw new ToolExecutionError({
        code: ToolErrorCode.RATE_LIMITED,
        message: `${MAX_CALLS} parametric calls are already waiting on this server; retry when one finishes.`,
      });
    }
    const text = argsText(args);
    this.calls += 1;
    const startedAt = Date.now();
    const heartbeat = setInterval(() => {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      ctx.progress.report(seconds, `${name}: ${seconds} s`);
    }, PROGRESS_MS);
    heartbeat.unref();
    const before = this.last;
    let done = () => {};
    const ended = new Promise<void>((resolve) => { done = resolve; });
    // Later calls wait for this one and for those before it: a cancelled call ends ahead of its turn.
    this.last = before.then(() => ended);
    try {
      await turn(before, ctx.signal);
      return await this.run(name, text, file, ctx, revision);
    } finally {
      clearInterval(heartbeat);
      this.calls -= 1;
      done();
    }
  }

  private async run(name: string, args: string, file: EvaluationFile | 'unused', ctx: Pick<ToolContext, 'signal' | 'log'>, revision?: Int32Array): Promise<ParamAnswer> {
    if (ctx.signal.aborted) throw cancelled();
    const worker = this.worker ??= this.start();
    // Holds the process only while a call runs; an idle worker does not keep it alive.
    worker.ref();
    const { signal } = ctx;
    let settled: (() => void) | undefined;
    this.busy = true;
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        const onAbort = () => reject(cancelled());
        const onExit = (code: number) => reject(new Error(`the evaluator thread ended with code ${code}`));
        const timer = setTimeout(() => reject(new ToolExecutionError({
          code: ToolErrorCode.TIMEOUT,
          message: `${name} ran for ${this.limitMs / 1000} s without finishing and was stopped. Time spent waiting for earlier calls does not count.`,
          hint: 'Make the definition smaller or give it fewer flex cases or operations.',
        })), this.limitMs);
        settled = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          worker.off('message', resolve).off('error', reject).off('exit', onExit);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        worker.on('message', resolve).on('error', reject).on('exit', onExit);
        const changed = file !== 'unused' && (!sameTexts(file.documents, this.held.documents) || !sameTexts(file.meshes, this.held.meshes));
        worker.postMessage({ name, args, revision, file: changed ? file : undefined });
        if (changed) this.held = file;
      });
      if ('error' in reply) throw new Error(reply.error);
      this.busy = false;
      worker.unref();
      return reply;
    } catch (err) {
      // Whatever went wrong, the instance may be broken or still busy: the next call starts anew.
      this.worker = null;
      this.busy = false;
      await worker.terminate();
      if (err instanceof ToolExecutionError) throw err;
      ctx.log.log('error', `${name}: evaluator restarted after a failure`, { error: describeThrown(err) });
      throw new ToolExecutionError({
        code: ToolErrorCode.INTERNAL_ERROR,
        message: 'The ifcx-param evaluator failed on this call. The next call starts a new one.',
      });
    } finally {
      settled?.();
    }
  }

  private start(): Worker {
    this.held = NOTHING;
    // No host preloads (--require, --import) and no environment: the evaluator reads neither.
    const worker = new Worker(this.source, { eval: true, workerData: this.modules(), execArgv: [], env: {}, name: 'ifcx-param' });
    // For the thread's whole life: an 'error' nobody listens to would end the server, and a
    // thread that ends between calls must not be given the next one. Every session shares the
    // thread, so this goes to the process log (stderr), never to a session's client.
    worker.on('error', (err) => {
      if (!this.busy) console.warn(`[ifc-lite-mcp] ifcx-param evaluator thread failed between calls: ${describeThrown(err)}`);
    });
    worker.on('exit', () => { if (this.worker === worker) this.worker = null; });
    return worker;
  }
}
