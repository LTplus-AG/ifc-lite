/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `landXml.worker.ts` on this thread: the real parser and its messages, one at a time.
 * Keep it in step with that file.
 */

import { streamLandXmlBlobWithSink } from '@/hooks/ingest/landXmlBlobStreamDriver.js';
import { withLandXmlWasmApi } from '@/hooks/ingest/landXmlWasmInit.js';

/** `say` sends one message and waits for the page's answer, which never comes once the page ended the worker. */
export async function runLandXmlWorker(file: Blob, say: (message: object) => Promise<{ federatedStreaming?: boolean }>): Promise<void> {
  const tell = async (message: object) => { await say(message); };
  await withLandXmlWasmApi(async (api) => {
    const { preflight, droppedPrimaryComponents } = await streamLandXmlBlobWithSink(api, file, {
      onPreflight: async (preflight, sourceCoordinateInfo, spatialReference, declaredCrs) =>
        (await say({ preflight, sourceCoordinateInfo, spatialReference, declaredCrs })).federatedStreaming === true,
      onPreflightComponent: (preflightComponent) => tell({ preflightComponent }),
      onPreflightComplete: () => tell({ preflightComplete: true }),
      onFederatedAdmissionComponent: (federatedAdmissionComponent) => tell({ federatedAdmissionComponent }),
      onFederatedAdmissionComplete: () => tell({ federatedAdmissionComplete: true }),
      onComponent: (component) => tell({ component }),
      onSkippedComponent: (skippedComponent) => tell({ skippedComponent }),
      onSurfaceDiagnostics: (surfaceDiagnostics) => tell({ surfaceDiagnostics }),
      onSourceEvent: (sourceEvent) => tell({ sourceEvent }),
    }, { wantsFederatedStreaming: true });
    void say({ ok: true, streamed: { preflight, droppedPrimaryComponents } });
  });
}
