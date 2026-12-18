/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StreetscapePlan, StreetscapeWorkerReply, StreetscapeWorkerRequest } from '@/lib/site-context/streetscape-plan';
import { runContextWorker } from './runContextWorker';

export function readStreetscapePlan(request: StreetscapeWorkerRequest, signal: AbortSignal): Promise<StreetscapePlan> {
  return runContextWorker<StreetscapeWorkerRequest, StreetscapeWorkerReply, StreetscapePlan>({
    request, signal, inputBytes: 0,
    createWorker: () => new Worker(new URL('./streetscapeContext.worker.ts', import.meta.url), { type: 'module' }),
    readReply: reply => {
      if (!reply.ok) throw new Error(reply.error);
      return reply.plan;
    },
    errorMessage: 'Street plan preparation failed', cancelMessage: 'Street plan preparation cancelled',
  });
}
