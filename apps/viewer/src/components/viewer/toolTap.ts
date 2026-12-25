/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tools a click or a touch tap drives at a point without selecting:
 * Section face-pick, a running modeling command and an Annotate pin. A click
 * reaches them through `handleSelectionClick`, a tap through `routeToolTap`
 * (#9042, #9123), so a finger and an Apple Pencil get what the mouse gets.
 */

import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import { viaSurfaceReadback } from './measureReadback.js';
import { markTouchSelection } from './referenceSelection.js';
import { useViewerStore } from '@/store';
import { fromGlobalIdFromModels } from '@/store/globalId';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import { pickViewportAppearanceFace, viewportFacePickError } from './appearance/face-mask/viewport-face-picker.js';
import { disarmWalkStartPick, startWalkAt, walkStartStore } from './walk/walkStart.js';

/**
 * Section-tool face-pick (issue #243): a click or a tap on any visible face
 * places the clip plane through it.
 *
 * Camera-aware orientation: we flip the picked normal if it faces away
 * from the camera, so the kept half-space is the one the user is looking
 * at by default (the most common expectation; if the cut goes the wrong
 * way the existing Flip button still works). This addresses the
 * CodeRabbit minor on PR #581 about face-pick not being camera-aware.
 */
interface Vec3 { x: number; y: number; z: number }

/**
 * A hit normal turned toward the camera: winding is unreliable, so the stored
 * normal may face away from the side that was clicked.
 */
function facingCamera(n: Vec3, p: Vec3, cam: Vec3): Vec3 {
  const sign = (cam.x - p.x) * n.x + (cam.y - p.y) * n.y + (cam.z - p.z) * n.z < 0 ? -1 : 1;
  return { x: sign * n.x, y: sign * n.y, z: sign * n.z };
}

/** Viewport appearance face pick routed through on-demand readback for both mouse clicks and touch taps. */
export function pickAppearanceFaceAt(
  renderer: MouseHandlerContext['renderer'],
  canvas: MouseHandlerContext['canvas'],
  x: number,
  y: number,
  getPickOptions: MouseHandlerContext['getPickOptions'],
  isActive: () => boolean,
): void {
  const run = () => {
    const message = viewportFacePickError(pickViewportAppearanceFace(
      renderer.raycastScene(x, y, getPickOptions())?.intersection ?? null,
    ));
    if (message) toast.error(translate(message));
  };
  if (viaSurfaceReadback({ renderer, canvas, visibility: getPickOptions }, x, y, isActive, run)) return;
  run();
}

export function pickSectionFaceAt(ctx: MouseHandlerContext, x: number, y: number): void {
  const { renderer } = ctx;
  const run = () => {
    const hit = renderer.raycastScene(x, y, {
      hiddenIds:   ctx.hiddenEntitiesRef.current,
      isolatedIds: ctx.isolatedEntitiesRef.current,
    });
    if (hit?.intersection) {
      const p = hit.intersection.point;
      // The cut keeps the side facing the user.
      const n = facingCamera(hit.intersection.normal, p, renderer.getCamera().getPosition());
      const bounds = ctx.modelBoundsRef?.current;
      ctx.setSectionPlaneFromFace?.(
        [n.x, n.y, n.z],
        [p.x, p.y, p.z],
        bounds ? {
          min: [bounds.min.x, bounds.min.y, bounds.min.z],
          max: [bounds.max.x, bounds.max.y, bounds.max.z],
        } : undefined,
      );
    } else {
      // Missed geometry — disarm so the user isn't stuck in pick mode
      // after an errant background click.
      ctx.setSectionPickMode?.(false);
    }
  };
  if (viaSurfaceReadback(
    { renderer, canvas: ctx.canvas, visibility: () => ({ hiddenIds: ctx.hiddenEntitiesRef.current, isolatedIds: ctx.isolatedEntitiesRef.current }) },
    x, y,
    () => ctx.activeToolRef.current === 'section' && ctx.sectionPickModeRef?.current === true,
    run,
  )) return;
  run();
}

/**
 * Annotate: drop a pin at the clicked or tapped world point. A miss opens no
 * draft: annotations are anchored to surface points by design, not floating
 * in space.
 */
function dropAnnotationPin(ctx: MouseHandlerContext, x: number, y: number): void {
  if (!useViewerStore.getState().canCollabComment()) return;
  const run = () => {
    const store = useViewerStore.getState();
    // In a shared room, only commenter/editor/admin may drop pins (solo allowed).
    if (!store.canCollabComment()) return;
    const intersection = ctx.renderer.raycastScene(x, y, ctx.getPickOptions())?.intersection;
    if (!intersection) return;
    // Federated models: resolve which model the hit globalId belongs to, so the
    // annotation carries enough context to render its popover header. With no
    // models loaded the lookup is the legacy sentinel ('legacy', globalId).
    const modelLookup = store.resolveGlobalIdFromModels(intersection.expressId)
      ?? fromGlobalIdFromModels(store.models, intersection.expressId);
    store.beginDraft(
      { x: intersection.point.x, y: intersection.point.y, z: intersection.point.z },
      // No lookup means no loaded model owns the hit: anchor no entity (#11527).
      modelLookup ? modelLookup.expressId : null,
      modelLookup?.modelId ?? null,
    );
  };
  if (viaSurfaceReadback(
    { renderer: ctx.renderer, canvas: ctx.canvas, visibility: () => ctx.getPickOptions() },
    x, y,
    () => ctx.activeToolRef.current === 'annotate',
    run,
  )) return;
  run();
}

/** True while "Walk from a point" waits for its spot on the Select tool. */
function isWalkStartPick(tool: string): boolean {
  return tool === 'select' && walkStartStore.isArmed();
}

/**
 * Walk from a point (#12224): the clicked or tapped spot is where the Walk
 * tool starts, facing the way the camera looked at it. A miss disarms, as a
 * Section face-pick miss does, so a stray click does not leave the pick armed.
 */
function pickWalkStart(ctx: MouseHandlerContext, x: number, y: number): void {
  const run = () => {
    const hit = ctx.renderer.raycastScene(x, y, ctx.getPickOptions())?.intersection;
    if (!hit) {
      disarmWalkStartPick();
      return;
    }
    const p = hit.point;
    const cam = ctx.renderer.getCamera().getPosition();
    // A wall pick backs off on the side it was clicked from.
    startWalkAt({
      point: { x: p.x, y: p.y, z: p.z },
      normal: facingCamera(hit.normal, p, cam),
      look: { x: p.x - cam.x, y: p.y - cam.y, z: p.z - cam.z },
    });
  };
  if (viaSurfaceReadback(
    { renderer: ctx.renderer, canvas: ctx.canvas, visibility: () => ctx.getPickOptions() },
    x, y,
    () => isWalkStartPick(ctx.activeToolRef.current),
    run,
  )) return;
  run();
}

/**
 * A walk-start pick armed on Select takes the point, Section with face-pick
 * armed picks the face, the command tool runs
 * `command` (a click's down, a tap's press), Annotate drops a pin: true when
 * one of them took the point, so it selects nothing.
 */
export function runToolAt(ctx: MouseHandlerContext, tool: string, x: number, y: number, command: () => void): boolean {
  if (isWalkStartPick(tool)) pickWalkStart(ctx, x, y);
  else if (tool === 'section' && ctx.sectionPickModeRef?.current) pickSectionFaceAt(ctx, x, y);
  else if (tool === 'command') command();
  else if (tool === 'annotate') dropAnnotationPin(ctx, x, y);
  else return false;
  return true;
}

/**
 * The tools `runToolAt` drives, and Measure, place something where a click
 * lands, and a click has no time limit: their tap has none short of the long
 * press (#9092, Measure #9228), where tap-to-select keeps its 300 ms.
 */
export function placesOnTap(ctx: MouseHandlerContext | null, tool: string): boolean {
  return tool === 'command' || tool === 'annotate' || tool === 'measure'
    || isWalkStartPick(tool)
    || (tool === 'section' && ctx?.sectionPickModeRef?.current === true);
}

/**
 * A touch tap: what a click does in those tools. `ctx` is the mouse
 * controls' (`viewportHandlerContext`); `command` is the command tool's tap,
 * which `commandTouchPress.ts` owns.
 */
export function routeToolTap(ctx: MouseHandlerContext | null, tool: string, x: number, y: number, command = () => {}): boolean {
  // Null: the mouse controls are not mounted on this canvas
  if (!ctx || !runToolAt(ctx, tool, x, y, command)) return false;
  // Touchend owns the tap: its compatibility click must not run the tool a second time (#4555).
  markTouchSelection(ctx.canvas, x, y);
  return true;
}
