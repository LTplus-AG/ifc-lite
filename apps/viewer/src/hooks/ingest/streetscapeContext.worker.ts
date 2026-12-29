/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StreetscapeWorkerReply, StreetscapeWorkerRequest } from '@/lib/site-context/streetscape-plan';
import { readPlanLayers } from './streetscapePlanRead';

const scope = self as typeof self & {
  onmessage: ((event: MessageEvent<StreetscapeWorkerRequest>) => void) | null;
  postMessage(reply: StreetscapeWorkerReply): void;
};

scope.onmessage = async ({ data }: MessageEvent<StreetscapeWorkerRequest>) => {
  try {
    scope.postMessage({ ok: true, plan: await readPlanLayers(data) });
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
