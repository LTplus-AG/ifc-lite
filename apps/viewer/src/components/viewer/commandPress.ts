/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #6232: one viewport press belongs to the command/context that received it. */
import { commandPointerCancel, getCommandRuntime, type CommandRuntimeState } from '@/lib/commands/modeling/runtime';
import { refuseCaptureHeldPick } from '@/lib/viewport-capture';
import { releasePointer } from '@/lib/pointer-capture';
import { useViewerStore } from '@/store';
import { isGeometryHeld, isGeometryRestoreHeld } from '@/lib/pick-gating';
import { cancelCommandPointer, routeCommandPointer } from './commandPointer.js';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';

interface Press {
  pointerId: number;
  runtime: CommandRuntimeState;
  onPress: boolean;
  held: boolean;
  cancelled: boolean;
}

export function createCommandPressController(ctx: MouseHandlerContext) {
  let press: Press | null = null;
  const sameRuntime = (owner: Press) => {
    const current = getCommandRuntime();
    return current.command === owner.runtime.command && current.ctx === owner.runtime.ctx;
  };
  const feed = (kind: 'move' | 'down' | 'up', event: PointerEvent, owner: Press) => {
    const rect = ctx.canvas.getBoundingClientRect();
    return routeCommandPointer(ctx, kind, event.clientX - rect.left, event.clientY - rect.top, event, () => !owner.cancelled);
  };
  const cancel = (event?: PointerEvent): boolean => {
    if (!press || (event && event.pointerId !== press.pointerId)) return false;
    const owner = press;
    press = null;
    owner.cancelled = true;
    cancelCommandPointer(ctx);
    if (owner.onPress && sameRuntime(owner)) commandPointerCancel();
    ctx.mouseState.didDrag = true; // A cancelled press cannot become a placement click.
    ctx.mouseState.isDragging = false;
    releasePointer(ctx.canvas, owner.pointerId);
    return true;
  };
  const unsubscribe = useViewerStore.subscribe(() => {
    if (press && (!sameRuntime(press) || useViewerStore.getState().activeTool !== 'command')) cancel();
  });
  return {
    hasPress: () => press !== null,
    captured: () => press !== null && ctx.canvas.hasPointerCapture(press.pointerId),
    begin(event: PointerEvent): boolean {
      cancel();
      if (refuseCaptureHeldPick(ctx.renderer)) { ctx.mouseState.didDrag = true; ctx.mouseState.isDragging = false; return false; }
      const runtime = getCommandRuntime();
      if (!runtime.command || !runtime.ctx) return false;
      cancelCommandPointer(ctx);
      press = { pointerId: event.pointerId, runtime, onPress: runtime.command.pointerDownOnPress?.(runtime.gesture) === true,
        held: isGeometryHeld(useViewerStore.getState()), cancelled: false };
      if (press.onPress) feed('down', event, press);
      return true;
    },
    move(event: PointerEvent): boolean {
      if (!press || event.pointerId !== press.pointerId) return false;
      if (press.held) return true;
      if (!sameRuntime(press) || (event.buttons & 1) === 0) { cancel(); return true; }
      feed('move', event, press);
      return true;
    },
    end(event: PointerEvent): boolean {
      if (!press || event.pointerId !== press.pointerId) return false;
      if (refuseCaptureHeldPick(ctx.renderer)) { cancel(); return true; }
      const owner = press;
      press = null; // Clear before releasePointer emits lostpointercapture.
      const current = sameRuntime(owner);
      const restoreHeldAtRelease = isGeometryRestoreHeld(useViewerStore.getState());
      cancelCommandPointer(ctx);
      ctx.mouseState.didDrag = owner.held || owner.onPress || !current || restoreHeldAtRelease;
      // A press taken before a restore hold and released during it: its 'up' would be held back, leaving the drag grabbed.
      if (owner.onPress && current && !owner.held) {
        if (isGeometryHeld(useViewerStore.getState())) { owner.cancelled = true; commandPointerCancel(); }
        else feed('up', event, owner);
      } else if (!current || restoreHeldAtRelease) {
        owner.cancelled = true;
      }
      return true;
    },
    cancel,
    dispose() { unsubscribe(); cancel(); cancelCommandPointer(ctx); },
  };
}
