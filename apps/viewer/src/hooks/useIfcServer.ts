/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Thin cold-boot facade for server-side IFC parsing. Keeps
 * `@ifc-lite/server-client`, Parquet decoding, and server data-model adapters
 * off the eager bundle until a server parse is actually invoked.
 */

import { useCallback } from 'react';
import { isProcessedModelRef } from '@ifc-lite/server-client/processed-model';
import type { ProcessedModelSource } from '../lib/processed-model.js';
import { getProcessingServerUrl, hasRuntimeProcessingServer } from '../lib/processing-server.js';
import type { ServedModelSink } from './ingest/processedModelLoad.js';

export function useIfcServer() {
  const loadFromServer = useCallback(async (
    file: File | ProcessedModelSource,
    buffer: Pick<ArrayBuffer, 'byteLength'>,
    isStale: (() => boolean) | undefined,
    signal: AbortSignal | undefined,
    modelId: string,
    beforePublish?: () => void,
    sink?: ServedModelSink,
  ): Promise<boolean> => {
    if (signal?.aborted || isStale?.()) return false;
    const processed = isProcessedModelRef(file);
    if (!processed && getProcessingServerUrl() === '' && !hasRuntimeProcessingServer()) {
      return false;
    }
    const { runLoadFromServer } = await import('./ingest/loadFromServerImpl.js');
    return runLoadFromServer(file, buffer, isStale, signal, modelId, beforePublish, sink);
  }, []);

  return { loadFromServer };
}

export default useIfcServer;
