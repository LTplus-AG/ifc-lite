/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The visitor's own IFC file on stops `point` and `bits`. Import this only when a file was chosen. The file is read in
 * slices by a worker on this computer. Nothing is sent anywhere.
 */
import { setOwn } from '../source.js';
import type { Told } from './worker.js';

export interface OwnFacts {
  /** The visitor's text: set it as text, never as HTML. */
  name: string;
  bytes: number;
  /** As the header states it, such as IFC4X3_ADD2. */
  schema: string;
  records: number;
  /** The IFCCARTESIANPOINT in the middle, and its line as written. */
  point: { expressId: number; line: string };
  /** The element this point belongs to, if one does. Its type is spelled as in EXPRESS, such as IfcWindow. */
  element: { expressId: number; type: string; name: string; globalId: string } | null;
  /** Name of IfcProject, may be empty. */
  project: string;
  /** False when the file stops before END-ISO-10303-21. */
  complete: boolean;
}

export interface OwnOptions {
  /** Ends the work. The promise then rejects with an AbortError. */
  signal?: AbortSignal;
  /** At once, then at most ten times a second: share of the file read, and records found so far. */
  onStep?(step: { share: number; records: number }): void;
}

let running: AbortController | null = null;

function inWorker(file: File, signal: AbortSignal, onStep: OwnOptions['onStep']): Promise<Extract<Told, { kind: 'done' }>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const end = (finish: () => void): void => {
      worker.terminate();
      signal.removeEventListener('abort', stop);
      finish();
    };
    const stop = (): void => end(() => reject(signal.reason));
    signal.addEventListener('abort', stop);
    worker.onmessage = ({ data }: MessageEvent<Told>) => {
      if (data.kind === 'step') onStep?.({ share: data.share, records: data.records });
      else if (data.kind === 'done') end(() => resolve(data));
      else end(() => reject(new Error(data.message, { cause: data.reason })));
    };
    worker.onerror = (event) => end(() => reject(new Error('The part of this page that reads files did not start.', { cause: event.message })));
    worker.postMessage(file);
  });
}

/**
 * Shows a file. Rejects with an Error whose message can stand on the page; the world then keeps what it showed. A second
 * call ends the first one, whose promise then rejects with an AbortError.
 */
export async function openFile(file: File, { signal, onStep }: OwnOptions = {}): Promise<OwnFacts> {
  running?.abort();
  const mine = (running = new AbortController());
  const both = signal ? AbortSignal.any([signal, mine.signal]) : mine.signal;
  both.throwIfAborted();
  // Something to read from the first moment on, before the worker has started.
  onStep?.({ share: 0, records: 0 });
  const { own, paint } = await inWorker(file, both, onStep);
  both.throwIfAborted();
  setOwn({ field: own.field, paint });
  return own.facts;
}

/** Back to terrace.ifc. */
export function closeFile(): void {
  running?.abort();
  setOwn(null);
}
