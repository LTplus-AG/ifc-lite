/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

type NodeProcessLike = {
  versions?: { node?: unknown };
  release?: { name?: unknown };
  env?: Record<string, string | undefined>;
  stderr?: { write?: unknown };
  stdout?: { write?: unknown };
};

function nodeProcess(): NodeProcessLike | undefined {
  if (typeof window !== 'undefined') return undefined;
  const g = globalThis as {
    importScripts?: unknown;
    WorkerGlobalScope?: unknown;
    process?: NodeProcessLike;
  };
  if (typeof g.importScripts === 'function' || typeof g.WorkerGlobalScope === 'function') return undefined;
  const proc = g.process;
  if (
    typeof proc?.versions?.node === 'string' &&
    proc.release?.name === 'node' &&
    typeof proc.stderr?.write === 'function' &&
    typeof proc.stdout?.write === 'function'
  ) {
    return proc;
  }
  return undefined;
}

/** Routine debug telemetry: quiet in Node unless IFC_DEBUG=true, console.debug in browsers. */
export function writeDebug(...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.debug(...args);
  else if (proc.env?.IFC_DEBUG === 'true') console.error(...args);
}

/** Explicit opt-in debug (caller passed `{ debug: true }`): stderr in Node, console.debug in browsers. */
export function writeExplicitDebug(...args: unknown[]): void {
  if (nodeProcess()) console.error(...args);
  else console.debug(...args);
}

/** Per-storey info summary: quiet in Node unless explicit debug or IFC_DEBUG=true, console.info in browsers. */
export function writeInfo(explicit: boolean, ...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.info(...args);
  else if (explicit || proc.env?.IFC_DEBUG === 'true') console.error(...args);
}
