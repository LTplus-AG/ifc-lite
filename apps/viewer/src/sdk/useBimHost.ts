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
import { createBimContext, BimHost, type BimContext, type SdkRequest, type SdkResponse } from '@ifc-lite/sdk';
import { useViewerStore } from '../store/index.js';
import { LocalBackendCore } from './local-backend-core.js';
import { createExportAdapterWithWriter } from './adapters/export-adapter-core.js';
import { sdkStepWriter, type SdkStepWriter } from './sdk-step-writer.js';

const BROADCAST_CHANNEL = 'ifc-lite';

export type BroadcastRequestReplay = (data: unknown) => void;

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

  /** Replay a request buffered before BimHost attached without re-broadcasting it to other tabs. */
  async replayBroadcastRequest(channelName: string, data: unknown, isClosed: () => boolean): Promise<void> {
    const request = data as SdkRequest;
    if (!request || typeof request !== 'object' || !('id' in request) || !('namespace' in request)) return;
    let response: SdkResponse;
    try {
      const dispatched = this.dispatch(request);
      response = dispatched.error ? dispatched : { id: dispatched.id, result: await dispatched.result };
    } catch (cause) {
      const err = cause instanceof Error ? cause : new Error(String(cause));
      response = { id: request.id, error: { message: err.message, stack: err.stack } };
    }
    if (isClosed() || typeof BroadcastChannel === 'undefined') return;
    let replyChannel: BroadcastChannel | null = null;
    try {
      replyChannel = new BroadcastChannel(channelName);
      replyChannel.postMessage(response);
    } catch (error) {
      if (replyChannel) {
        const err = error instanceof Error ? error : new Error(String(error));
        replyChannel.postMessage({ id: request.id, error: { message: err.message, stack: err.stack } });
      } else {
        console.warn('[useBimHost] Could not open BroadcastChannel to reply to buffered request', error);
      }
    } finally {
      replyChannel?.close();
    }
  }
}

/**
 * Initialize the SDK with a local backend and start the BimHost.
 * Returns the BimContext for internal use.
 */
export function useBimHost(
  stepWriter = sdkStepWriter,
  onBroadcastReady?: (replay: BroadcastRequestReplay) => void,
): BimContext {
  const hostRef = useRef<BimHost | null>(null);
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

    try {
      host.listenBroadcast(BROADCAST_CHANNEL);
      if (onBroadcastReady) {
        // Defer by one microtask so React StrictMode's synchronous mount → cleanup → remount
        // cancels Pass 1 before consuming buffered messages, while still running before any
        // BroadcastChannel macrotask event can arrive.
        queueMicrotask(() => {
          if (!cancelled) {
            onBroadcastReady((payload) => {
              void host.replayBroadcastRequest(BROADCAST_CHANNEL, payload, () => cancelled);
            });
          }
        });
      }
    } catch (error) {
      console.warn('[useBimHost] Could not start the BroadcastChannel host', error);
    }

    hostRef.current = host;
    void stepWriter.load().catch(error => console.warn('[useBimHost] STEP export unavailable', error));

    return () => {
      cancelled = true;
      host.close();
      hostRef.current = null;
    };
  }, [stepWriter, onBroadcastReady]);

  return bim;
}
