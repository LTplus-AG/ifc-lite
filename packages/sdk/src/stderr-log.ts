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

/** Package-internal debug log: quiet in Node unless IFC_DEBUG=true (then stderr), console.debug in browsers. */
export function writeDebug(...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.debug(...args);
  else if (proc.env?.IFC_DEBUG === 'true') console.error(...args);
}
