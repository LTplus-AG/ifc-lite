/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { PickOptions, Renderer } from '@ifc-lite/renderer';
import { useViewerStore, type ViewerState } from '@/store';

type PickChannel = 'selection' | 'hover' | 'agent';
const requests = new WeakMap<HTMLCanvasElement, Partial<Record<PickChannel, number>>>();

/** Independent callers share validity rules without superseding each other. */
export function invalidateViewportPick(canvas: HTMLCanvasElement, channel: PickChannel): number {
  const channels = requests.get(canvas) ?? {};
  const request = (channels[channel] ?? 0) + 1;
  channels[channel] = request;
  requests.set(canvas, channels);
  return request;
}

function sceneStamp(state: ViewerState): readonly unknown[] {
  return [state.geometryResult, state.geometryUpdateTick, state.mutationVersion,
    state.referenceRevision, state.modelPlacement, state.sectionPlane, state.hiddenEntities,
    state.isolatedEntities, state.ghostExceptEntities, state.activeTool];
}

/**
 * Compare only pick-relevant model fields so non-visual metadata updates
 * (such as attaching a background spatial index or source content hash via
 * `updateModel`) do not discard an in-flight viewport pick (#12878).
 */
function sameModelsForPick(before: ViewerState['models'], after: ViewerState['models']): boolean {
  if (before === after) return true;
  if (before.size !== after.size) return false;
  for (const [id, prev] of before) {
    const next = after.get(id);
    if (!next) return false;
    if (
      prev.geometryResult !== next.geometryResult
      || prev.ifcDataStore !== next.ifcDataStore
      || prev.visible !== next.visible
      || prev.idOffset !== next.idOffset
      || prev.maxExpressId !== next.maxExpressId
      || prev.loadState !== next.loadState
      || prev.geometryLoadState !== next.geometryLoadState
      || Boolean(prev.geometryRestorePending) !== Boolean(next.geometryRestorePending)
      || prev.pointCloudHandleId !== next.pointCloudHandleId
      || prev.gaussianSplat !== next.gaussianSplat
      || prev.landXmlDocument !== next.landXmlDocument
      || prev.federationAlignmentStatus !== next.federationAlignmentStatus
    ) {
      return false;
    }
  }
  return true;
}

/** Capture the selection contract once for asynchronous viewport consumers (#6881). */
export function captureViewportPick(options: {
  canvas: HTMLCanvasElement; renderer: Renderer; channel: PickChannel;
  getTool: () => string; getPickOptions: () => PickOptions;
  isOwnerCurrent?: () => boolean;
  /** false: independent reads on this channel do not supersede each other. */
  exclusive?: boolean;
}) {
  const { canvas, renderer, channel } = options;
  const request = options.exclusive === false ? null : invalidateViewportPick(canvas, channel);
  const camera = renderer.getCamera(), tool = options.getTool();
  const matrix = Array.from(camera.getViewProjMatrix().m);
  const before = useViewerStore.getState(), stamp = sceneStamp(before);
  const pickOptions = options.getPickOptions(), rect = canvas.getBoundingClientRect();
  const current = () => {
    const next = options.getPickOptions(), bounds = canvas.getBoundingClientRect();
    const state = useViewerStore.getState();
    return (request === null || requests.get(canvas)?.[channel] === request) && options.getTool() === tool
      && (options.isOwnerCurrent?.() ?? true)
      && matrix.every((value, index) => value === camera.getViewProjMatrix().m[index])
      && sameModelsForPick(before.models, state.models)
      && sceneStamp(state).every((value, index) => Object.is(value, stamp[index]))
      && next.isStreaming === pickOptions.isStreaming && next.hiddenIds === pickOptions.hiddenIds && next.isolatedIds === pickOptions.isolatedIds
      && bounds.left === rect.left && bounds.top === rect.top && bounds.width === rect.width && bounds.height === rect.height;
  };
  return { before, pickOptions, rect, camera, current };
}
