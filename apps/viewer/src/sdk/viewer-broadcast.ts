/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SdkRequest, SdkResponse } from '@ifc-lite/sdk';

export type ViewerBroadcastHandler = (request: SdkRequest, channel: BroadcastChannel) => void;
export type SetViewerBroadcastHandler = (handler: ViewerBroadcastHandler | null) => BroadcastChannel | null;

export function isViewerSdkRequest(data: unknown): data is SdkRequest {
  return data !== null && typeof data === 'object' && 'id' in data
    && typeof data.id === 'string' && 'namespace' in data && 'method' in data;
}

export function broadcastError(id: string, cause: unknown): SdkResponse {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  return { id, error: { message: error.message, stack: error.stack } };
}

export function postViewerResponse(channel: BroadcastChannel, response: SdkResponse): void {
  try {
    channel.postMessage(response);
  } catch (error) {
    try {
      channel.postMessage(broadcastError(response.id, error));
    } catch (postError) {
      console.warn('[ViewerBroadcast] Could not reply to SDK request:', postError);
    }
  }
}
