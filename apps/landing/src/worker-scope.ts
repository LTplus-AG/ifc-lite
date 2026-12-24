/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What this page's workers use of their own scope. Its types know the page only: loading both sets makes them clash. */
export interface WorkerScope<In, Out> {
  postMessage(message: Out, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<In>) => void): void;
}

function isWorkerScope<In, Out>(scope: unknown): scope is WorkerScope<In, Out> {
  return typeof scope === 'object' && scope !== null && 'postMessage' in scope && 'addEventListener' in scope && !('document' in scope);
}

/** The scope of the worker that calls this. */
export function workerScope<In, Out>(scope: unknown = globalThis): WorkerScope<In, Out> {
  if (!isWorkerScope<In, Out>(scope)) throw new Error('This file runs in a worker only');
  return scope;
}
