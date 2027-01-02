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

/** Ordinary pool/stream timing and progress: quiet in Node unless IFC_DEBUG=true, console.log in browsers. */
export function writeGeometryLog(...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.log(...args);
  else if (proc.env?.IFC_DEBUG === 'true') console.error(...args);
}

/** Ordinary native queue info: quiet in Node unless IFC_DEBUG=true, console.info in browsers. */
export function writeGeometryInfo(...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.info(...args);
  else if (proc.env?.IFC_DEBUG === 'true') console.error(...args);
}

/** Rare engine teardown/free failure trace: stderr in Node, console.debug in browsers. */
export function writeGeometryDebug(...args: unknown[]): void {
  if (nodeProcess()) console.error(...args);
  else console.debug(...args);
}
