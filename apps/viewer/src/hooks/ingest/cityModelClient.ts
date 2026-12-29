/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSnapshot } from '@ifc-lite/site-context';
import { runContextWorker } from './runContextWorker';

type Reply = { ok: true; snapshot: ContextSnapshot; source: ArrayBuffer } | { ok: false; error: string };

/** One owned worker per bounded import. Termination cancels Rust work as well as reads. */
export function readCityModelInWorker(file: File, signal: AbortSignal): Promise<{ snapshot: ContextSnapshot; source: ArrayBuffer }> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (file.size > 64 * 1024 * 1024) return Promise.reject(new Error('City model input exceeds the 64 MiB snapshot import limit'));
  return runContextWorker<{ file: File }, Reply, { snapshot: ContextSnapshot; source: ArrayBuffer }>({
    request: { file }, signal, inputBytes: file.size,
    createWorker: () => new Worker(new URL('./cityModel.worker.ts', import.meta.url), { type: 'module' }),
    readReply: reply => {
      if (!reply.ok) throw new Error(reply.error);
      return { snapshot: reply.snapshot, source: reply.source };
    },
    errorMessage: 'City model decoder worker failed', cancelMessage: 'City model import cancelled',
  });
}
