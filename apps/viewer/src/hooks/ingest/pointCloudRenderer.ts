/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import { resolve } from '@/i18n/registry';
import { webGPUUnavailable } from '../useWebGPU.js';
import type { LoadFailureReporter } from './loadFailureReport.js';
import { mountedRenderer, rendererDeadline, rendererStart } from './rendererStart.js';

interface PointCloudRendererRequest {
  isStale: () => boolean;
  showLoadError: LoadFailureReporter;
  updateModelError: (loadError: string) => void;
  settleLoadUi: () => void;
}

/**
 * The renderer a point cloud streams into, once it is ready. Null ends the load: it was
 * cancelled, which its canceller settles, or it was refused here.
 *
 * A start that fails is not a decode or stream failure, so it is refused here rather than
 * thrown to the loader's outer catch, which would capture an exception for it. Two reasons read
 * differently to a user. `RendererDestroyedError`: the viewport unmounted (a layout swap, or a
 * StrictMode remount), and `Viewport` builds a new Renderer per mount, so this one will never be
 * ready. `RendererDeviceLostError`: the GPU device died, and nothing can stream into it.
 */
export async function pointCloudRenderer({ isStale, showLoadError, updateModelError, settleLoadUi }: PointCloudRendererRequest): Promise<Renderer | null> {
  const refuse = (message: string, code: string, loadError: string, retry?: null) => {
    showLoadError(message, code, retry);
    updateModelError(loadError);
    settleLoadUi();
    return null;
  };
  const deadline = rendererDeadline();
  const renderer = await mountedRenderer(isStale, deadline);
  if (isStale()) return null;
  // Without WebGPU a retry fails the same way, so it gets no Retry.
  if (!renderer && webGPUUnavailable()) {
    return refuse(resolve('pointCloudLoad.error.webgpu'), 'point_cloud_webgpu_unavailable', 'renderer-missing', null);
  }
  const start = renderer && await rendererStart(renderer, isStale, deadline);
  if (isStale()) return null;
  if (start?.state === 'ready') return renderer;
  if (start?.state !== 'failed') {
    return refuse(resolve('pointCloudLoad.error.rendererUnavailable'), 'renderer_not_ready', 'renderer-not-ready');
  }
  console.warn('[useIfc] renderer was not usable while waiting for readiness:', start.error);
  return start.error instanceof Error && start.error.name === 'RendererDeviceLostError'
    ? refuse('The graphics device was lost during the load — reload the page and drop the point cloud again.', 'renderer_device_lost', 'renderer-device-lost')
    : refuse('Viewer was reinitialised during the load — drop the point cloud again.', 'renderer_destroyed', 'renderer-destroyed');
}
