/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light hook for server-side IFC parsing.
 *
 * Checks reachability synchronously before dynamically importing
 * `loadFromServerImpl` (`@ifc-lite/server-client`, server converters, and
 * server instancing), so local-only sessions never fetch the server runtime.
 */

import { useCallback } from 'react';
import { isProcessedModelRef } from '@ifc-lite/server-client/processed-model';
import { useViewerStore } from '../store/index.js';
import { IDLE_RUN } from '../lib/runs/run-slot.js';
import type { ProcessedModelSource } from '../lib/processed-model.js';
import { getProcessingServerUrl, hasRuntimeProcessingServer } from '../lib/processing-server.js';
import { isServerReachable } from './ingest/serverAvailability.js';
import { ProcessedModelUnavailable } from './ingest/processedModel.js';

export function useIfcServer() {
  const loadFromServer = useCallback(async (
    file: File | ProcessedModelSource,
    buffer: Pick<ArrayBuffer, 'byteLength'>,
    isStale: (() => boolean) | undefined,
    signal: AbortSignal | undefined,
    modelId: string,
    beforePublish?: () => void,
    sink?: import('./ingest/processedModelLoad.js').ServedModelSink,
  ): Promise<boolean> => {
    const cancelled = () => signal?.aborted || isStale?.();
    if (cancelled()) return false;
    if (!beforePublish && !sink && modelId) {
      useViewerStore.getState().setServerPropertiesRun(modelId, IDLE_RUN);
    }

    const processed = isProcessedModelRef(file);
    const serverUrl = (processed ? file.serverUrl : undefined) ?? getProcessingServerUrl();
    const explicitlyConfigured = (processed && file.serverUrl !== undefined) || hasRuntimeProcessingServer();
    if (!isServerReachable(serverUrl, undefined, explicitlyConfigured)) {
      if (processed) throw new ProcessedModelUnavailable(serverUrl === '' ? 'no-server' : 'unreachable');
      return false;
    }

    let loadFromServerImpl: (typeof import('./ingest/loadFromServerImpl.js'))['loadFromServerImpl'];
    try {
      ({ loadFromServerImpl } = await import('./ingest/loadFromServerImpl.js'));
    } catch (err) {
      if (cancelled()) return false;
      if (processed) throw err;
      console.error('[useIfc] Failed to load server parse module:', err);
      return false;
    }
    if (cancelled()) return false;
    return loadFromServerImpl({ file, buffer, isStale, signal, modelId, beforePublish, sink });
  }, []);

  return { loadFromServer };
}

export default useIfcServer;
