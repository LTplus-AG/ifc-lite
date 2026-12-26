/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isWasmRuntimeTrap } from '@ifc-lite/geometry';
import { runGlbJob, type GlbJob, type GlbResponse } from '@/lib/export/glb-job';
import { dedicatedWorkerScope } from './dedicatedWorkerScope.js';

const scope = dedicatedWorkerScope<GlbJob>();
scope.onmessage = async ({ data }) => {
  let ready = false;
  try {
    const bytes = await runGlbJob(data, { onReady: () => { ready = true; } });
    ready = false;
    scope.postMessage({ type: 'complete', bytes } satisfies GlbResponse, [bytes.buffer]);
  } catch (error) {
    // A failed engine, allocation or post says nothing about the file. A writer
    // refusal (including NO_RENDER_GEOMETRY) must reach the caller unchanged.
    const verdict = ready && !isWasmRuntimeTrap(error) && !(error instanceof RangeError);
    scope.postMessage({ type: 'error', error, verdict } satisfies GlbResponse);
  }
};
