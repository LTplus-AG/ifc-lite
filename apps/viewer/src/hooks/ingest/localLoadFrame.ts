// SPDX-License-Identifier: MPL-2.0
import type { Vec3 } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { instancedShardModelRemoved } from '@/store/instancedShardQueue';
import type { LocalLoadContext } from './localSourceLoad.js';
import { sharedRtcOffsetForAdd } from './pendingPrimarySession.js';

export interface LocalLoadFrame {
  rtcOffset?: Vec3;
  removed(): boolean;
  announceFrame(offset?: Vec3): void;
}

/** A primary reserves its frame when it takes over the scene. Removing
 * its placeholder must release the waiters even during a slow read (#16156). */
function watchPrimaryFrame(ctx: LocalLoadContext): void {
  const { modelId, metadataAbort: { signal } } = ctx;
  const check = () => {
    const row = useViewerStore.getState().models.get(modelId);
    if (row && row.loadState !== 'complete' && row.loadState !== 'error') return;
    stop();
    if (!row && ctx.isCurrent()) ctx.primaryRemoved();
  };
  const stop = useViewerStore.subscribe(check);
  signal.addEventListener('abort', stop, { once: true });
  check();
}

/** IFCX, STEP and restored STEP adds share the same pending decision.
 * Adds have no placeholder until finalization. Check their removal token,
 * since checking for a row would reject every new add. */
export async function joinLocalFrame(ctx: LocalLoadContext): Promise<LocalLoadFrame | null> {
  const { modelId, session, metadataAbort: { signal } } = ctx;
  if (signal.aborted || ctx.isStale()) return null;
  const primary = ctx.target.kind === 'primary';
  if (primary) watchPrimaryFrame(ctx);
  const shared = primary ? { rtcOffset: undefined, announceFrame: ctx.announceFrame }
    : await sharedRtcOffsetForAdd(() => useViewerStore.getState().models.values(), signal);
  if (!shared || signal.aborted || ctx.isStale()) return null;
  const removed = () => instancedShardModelRemoved(modelId, session.shardGeneration)
    || (primary && !useViewerStore.getState().models.has(modelId));
  return {
    rtcOffset: shared.rtcOffset,
    removed,
    announceFrame(offset) {
      if (!signal.aborted && ctx.isCurrent() && !removed()) shared.announceFrame?.(offset);
    },
  };
}
