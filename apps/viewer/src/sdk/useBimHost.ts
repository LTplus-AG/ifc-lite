/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * useBimHost — React hook that initializes the SDK and BimHost.
 *
 * This hook:
 * 1. Creates a LocalBackend backed by the Zustand store
 * 2. Creates a BimContext (the `bim` object)
 * 3. Starts a BimHost listening on BroadcastChannel 'ifc-lite'
 * 4. External tools (ifc-scripts, ifc-flow) can connect to control the viewer
 *
 * Usage:
 *   function App() {
 *     const bim = useBimHost();
 *     // bim is available for internal use
 *     // External tools can connect via BroadcastChannel 'ifc-lite'
 *   }
 */

import { useRef, useEffect, useMemo } from 'react';
import { createBimContext, BimHost, type BimContext, type BimEventType, type SdkRequest, type SdkResponse } from '@ifc-lite/sdk';
import { useViewerStore } from '../store/index.js';
import { LocalBackendCore } from './local-backend-core.js';
import { createExportAdapterWithWriter } from './adapters/export-adapter-core.js';
import { sdkStepWriter, type SdkStepWriter } from './sdk-step-writer.js';
import { broadcastError, postViewerResponse, type SetViewerBroadcastHandler } from './viewer-broadcast.js';

const BROADCAST_CHANNEL = 'ifc-lite';

const BROADCAST_EVENTS = {
  'selection:changed': true,
  'visibility:changed': true,
  'model:loaded': true,
  'model:removed': true,
  'mutation:changed': true,
  'lens:changed': true,
} satisfies Record<BimEventType, true>;

class ViewerBimHost extends BimHost {
  constructor(backend: LocalBackendCore, private readonly stepWriter: SdkStepWriter) { super(backend); }
  override dispatch(request: SdkRequest) {
    if (request.namespace !== 'export' || request.method !== 'ifc') return super.dispatch(request);
    // BimHost awaits the result before replying to a channel request.
    const result = this.stepWriter.load().then(() => {
      const response = super.dispatch(request);
      if (response.error) throw Object.assign(new Error(response.error.message), response.error);
      return response.result;
    });
    return { id: request.id, result };
  }

  /** Reply on the existing viewer receiver, including requests buffered while cold. */
  async replyOnBroadcast(channel: BroadcastChannel, request: SdkRequest, isClosed: () => boolean): Promise<void> {
    let response: SdkResponse;
    try {
      const dispatched = this.dispatch(request);
      response = dispatched.error ? dispatched : { id: dispatched.id, result: await dispatched.result };
    } catch (cause) {
      response = broadcastError(request.id, cause);
    }
    if (!isClosed()) postViewerResponse(channel, response);
  }
}

/**
 * Initialize the SDK with a local backend and start the BimHost.
 * Returns the BimContext for internal use.
 */
export function useBimHost(
  stepWriter = sdkStepWriter,
  setBroadcastHandler?: SetViewerBroadcastHandler,
): BimContext {
  const backendRef = useRef<LocalBackendCore | null>(null);

  // Create local backend and BimContext once — single shared backend
  const bim = useMemo(() => {
    const backend = new LocalBackendCore(useViewerStore, createExportAdapterWithWriter(useViewerStore, stepWriter.get));
    backendRef.current = backend;
    return createBimContext({ backend });
  }, [stepWriter]);

  // Start BimHost for external connections — reuse the same backend
  useEffect(() => {
    const backend = backendRef.current;
    if (!backend) return;
    let cancelled = false;
    const host = new ViewerBimHost(backend, stepWriter);

    const unsubscribe: Array<() => void> = [];
    let attached = false;
    if (setBroadcastHandler) {
      // StrictMode cleans up the first effect before the handoff runs.
      queueMicrotask(() => {
        if (cancelled) return;
        const channel = setBroadcastHandler((request, receiver) => {
          void host.replyOnBroadcast(receiver, request, () => cancelled);
        });
        if (!channel) return;
        attached = true;
        for (const type of Object.keys(BROADCAST_EVENTS) as BimEventType[]) {
          unsubscribe.push(backend.subscribe(type, (data) => channel.postMessage({ type, data })));
        }
      });
    } else {
      try {
        host.listenBroadcast(BROADCAST_CHANNEL);
      } catch (error) {
        console.warn('[useBimHost] Could not start the BroadcastChannel host', error);
      }
    }

    void stepWriter.load().catch(error => console.warn('[useBimHost] STEP export unavailable', error));

    return () => {
      cancelled = true;
      if (attached) setBroadcastHandler?.(null);
      for (const stop of unsubscribe) stop();
      host.close();
    };
  }, [stepWriter, setBroadcastHandler]);

  return bim;
}
