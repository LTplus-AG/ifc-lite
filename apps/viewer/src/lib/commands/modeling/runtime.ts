/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The modeling command runtime (charter #6232, WP2): the active command's
 * per-frame gesture state, in a vanilla external store rather than Zustand —
 * a pointer move re-renders only the HUD that reads it (`useCommandRuntime`),
 * not every store subscriber.
 *
 * The session slice starts and ends a command (`beginCommandRuntime` /
 * `endCommandRuntime`); the pointer router and the keyboard bindings feed it.
 * A commit runs through `runTransaction`, so it is one undo step.
 */

import { shownRefusal } from '@/lib/refusal';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { isGeometryRestoreHeld } from '@/lib/pick-gating';
import { useSyncExternalStore } from 'react';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import type { SnapResult } from '@/lib/snap/types';
import { bindCommandKeys } from './keys.js';
import { runTransaction } from '@/lib/commands/modeling/transaction-runner.entry';
import type { TransactionStore } from './transaction.js';
import { isCommandSignal, type CommandContext, type CommandSignal, type ModelingCommand } from './types.js';

export type CommandPhase = 'idle' | 'gesture' | 'committing';

export interface CommandRuntimeHooks {
  /** The gesture moved between idle / in progress / committing. */
  onPhase(phase: CommandPhase): void;
  /** The command asked to end (Escape on an idle gesture, an exit signal). */
  onExit(): void;
}

export interface FieldEditRequest {
  readonly index: number;
  /** Text to start the edit with (a typed digit); absent = the current value. */
  readonly draft?: string;
  /** Distinguishes two requests for the same field. */
  readonly seq: number;
}

export interface CommandRuntimeState {
  readonly command: ModelingCommand | null;
  readonly ctx: CommandContext | null;
  readonly gesture: unknown;
  /** True once the gesture has progressed past `init` (drives Escape and the phase). */
  readonly dirty: boolean;
  readonly snap: SnapResult | null;
  /** The field the HUD should open for typing; the fields bar consumes it. */
  readonly fieldRequest: FieldEditRequest | null;
  /** The field last opened for typing (Tab moves on from here). */
  readonly activeField: number | null;
}

const IDLE: CommandRuntimeState = {
  command: null, ctx: null, gesture: null, dirty: false, snap: null, fieldRequest: null, activeField: null,
};

let state: CommandRuntimeState = IDLE;
let store: TransactionStore | null = null;
let hooks: CommandRuntimeHooks | null = null;
let unbindKeys: (() => void) | null = null;
let requestSeq = 0;
const listeners = new Set<() => void>();
/** Dismissers of the refusals still on screen; they end with the command. */
const openRefusals = new Set<() => void>();
/** How long a refusal stays up while the command keeps running. */
const REFUSAL_MS = 6000;
/** Set while a drag that was refused ends its command: the reason has only just appeared. */
let keepRefusals = false;

/**
 * Report why the running command refused a gesture. The notice is about that
 * gesture, so it is transient and scoped to the command (#6233): it
 * auto-dismisses, and ending the command (Esc, K, a tool switch, another
 * command) clears it — a stale "Couldn't split" must not outlive the tool.
 * Only `releaseCommandDrag` lets it stay after the end, while the session keeps its model.
 */
export function notifyCommandRefusal(message: string): void {
  openRefusals.add(toast.transientError(message, REFUSAL_MS));
}

/** Take down the refusals still on screen, also when their command is over: the session does it when its model goes. */
export function dismissCommandRefusals(): void {
  for (const dismiss of openRefusals) dismiss();
  openRefusals.clear();
}

function publish(next: Partial<CommandRuntimeState>): void {
  const wasDirty = state.dirty;
  state = { ...state, ...next };
  if (state.command && wasDirty !== state.dirty) hooks?.onPhase(state.dirty ? 'gesture' : 'idle');
  for (const listener of listeners) listener();
}

function subscribeCommandRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getCommandRuntime(): CommandRuntimeState {
  return state;
}

export function useCommandRuntime(): CommandRuntimeState {
  return useSyncExternalStore(subscribeCommandRuntime, getCommandRuntime, getCommandRuntime);
}

/** Start `command`; any running command is ended first (without its exit hook). */
export function beginCommandRuntime(
  command: ModelingCommand,
  ctx: CommandContext,
  access: TransactionStore,
  runtimeHooks: CommandRuntimeHooks,
): void {
  endCommandRuntime();
  store = access;
  hooks = runtimeHooks;
  unbindKeys = bindCommandKeys(command, {
    isHeld: () => { const current = store?.getState(); return current ? isGeometryRestoreHeld(current) : false; },
    isActive: () => state.command === command,
    commit: commitCommand,
    cancel: cancelCommand,
    undoPoint: undoCommandPoint,
    nextField: () => requestFieldEdit('next'),
    typeValue: (draft) => requestFieldEdit(state.activeField ?? 0, draft),
    toggleSnap: () => { store?.getState().toggleSnap(); return true; },
    runKey: (run) => applyStep(run(state.gesture, state.ctx ?? ctx)),
  });
  publish({ ...IDLE, command, ctx, gesture: command.init(ctx) });
}

/**
 * The running command's workplane moved up or down: same gesture, new context.
 * The gesture is plan coordinates on the same storey, so it stays good; a new
 * context object is what wakes the ghost and drops a pointer frame still queued
 * against the old plane.
 */
export function rebindCommandContext(ctx: CommandContext): void {
  if (state.command) publish({ ctx });
}

/** Drop the active command's gesture and key bindings. Never calls `onExit`. */
export function endCommandRuntime(): void {
  if (!keepRefusals) dismissCommandRefusals();
  unbindKeys?.();
  unbindKeys = null;
  store = null;
  hooks = null;
  if (state.command) getGlobalRenderer()?.cornerMarkers?.set(null);
  if (state !== IDLE) publish(IDLE);
}

/** A new gesture value, or a signal, from any command step. */
function applyStep(next: unknown): boolean {
  if (!state.command) return false;
  if (!isCommandSignal(next)) {
    publish({ gesture: next, dirty: true });
    return true;
  }
  return settleSignal(next);
}

function settleSignal(signal: CommandSignal): boolean {
  if ('exit' in signal) {
    hooks?.onExit();
    return true;
  }
  return commitCommand();
}

export function commandPointerMove(snap: SnapResult): void {
  const { command, ctx } = state;
  if (!command || !ctx) return;
  publish({ gesture: command.pointerMove(state.gesture, snap, ctx), snap });
}

export function commandPointerDown(snap: SnapResult): void {
  const { command, ctx } = state;
  if (!command || !ctx) return;
  // Down lands where the last move solved; refresh it so a click with no
  // preceding move (touch, synthetic) still commits the clicked point.
  const moved = command.pointerMove(state.gesture, snap, ctx);
  publish({ gesture: moved, snap });
  applyStep(command.pointerDown(moved, snap, ctx));
}

/**
 * A move whose ray meets nothing to land on (the sky past the horizon with
 * Alt held): the last snap is no longer where the pointer is, so the HUD
 * stops marking it (#9201). The gesture keeps its last point.
 */
export function commandPointerMissed(): void {
  if (state.command && state.snap) publish({ snap: null });
}

/** The gesture hovered at `snap`, when a press there would grab something a drag moves (`pressDrags`); else null. Publishes nothing. */
function grabbedAt(snap: SnapResult): unknown {
  const { command, ctx } = state;
  if (!command?.pressDrags || !ctx) return null;
  const moved = command.pointerMove(state.gesture, snap, ctx);
  return command.pressDrags(moved) ? moved : null;
}

/** A touch press would grab something at `snap` (#9092): the long press waits for no drag there. */
export function commandPressGrabs(snap: SnapResult): boolean {
  return grabbedAt(snap) !== null;
}

/**
 * A touch press that starts to drag (#9092): pressed where it landed only when
 * it grabs something there. Otherwise the finger orbits and the gesture is left
 * as it was, unhovered, so Enter cannot commit what an orbit passed over.
 */
export function commandPressDrag(snap: SnapResult): boolean {
  const { command, ctx } = state;
  const moved = grabbedAt(snap);
  if (!command || !ctx || moved === null) return false;
  publish({ gesture: moved, snap });
  applyStep(command.pointerDown(moved, snap, ctx));
  return true;
}

/** A button release, for a command that follows one (a drag); refreshed like a down. */
export function commandPointerUp(snap: SnapResult): void {
  const { command, ctx } = state;
  if (!command?.pointerUp || !ctx) return;
  const moved = command.pointerMove(state.gesture, snap, ctx);
  publish({ gesture: moved, snap });
  applyStep(command.pointerUp(moved, snap, ctx));
}

/** A press that ended without a release (cancelled, or its pointer capture was lost). */
export function commandPointerCancel(): void {
  const { command, ctx } = state;
  if (!command?.pointerCancel || !ctx) return;
  publish({ gesture: command.pointerCancel(state.gesture, ctx) });
}

/**
 * The second click of a double-click: the command's `doubleClick` (close a
 * polygon), else a plain down. The pointer sources (3D, plan) call this for
 * `event.detail >= 2`.
 */
export function commandDoubleClick(snap: SnapResult): void {
  const { command, ctx } = state;
  if (!command || !ctx) return;
  if (!command.doubleClick) { commandPointerDown(snap); return; }
  applyStep(command.doubleClick(state.gesture, ctx));
}

export function writeCommandField(index: number, value: number): void {
  const { command, ctx } = state;
  const field = command?.fields?.[index];
  if (!field || !ctx || !Number.isFinite(value)) return;
  publish({ gesture: field.write(state.gesture, value, ctx), dirty: true, activeField: index });
}

/** A command's own HUD edits its gesture (e.g. a distance typed at the cursor). */
export function updateCommandGesture(update: (g: unknown) => unknown): void {
  if (!state.command) return;
  publish({ gesture: update(state.gesture), dirty: true });
}

/** Enter: validate, then commit the gesture as one transaction. */
export function commitCommand(): boolean {
  const { command, ctx, gesture } = state;
  if (!command || !ctx || !store || !hooks) return false;
  const verdict = command.validate?.(gesture, ctx);
  if (verdict && !verdict.ok) {
    notifyCommandRefusal(verdict.reason ?? translate(verdict.reasonKey));
    return true;
  }
  hooks.onPhase('committing');
  const outcome = runTransaction(store, command, gesture, ctx);
  if (!outcome.ok) {
    hooks.onPhase(state.dirty ? 'gesture' : 'idle');
    notifyCommandRefusal(shownRefusal(outcome));
    return true;
  }
  const next = command.afterCommit ? command.afterCommit(gesture, outcome.result, ctx) : command.init(ctx);
  if (isCommandSignal(next)) {
    publish({ gesture: command.init(ctx), dirty: false, fieldRequest: null, activeField: null });
    if ('exit' in next) hooks.onExit();
    else hooks.onPhase('idle');
    return true;
  }
  publish({ gesture: next, dirty: command.afterCommit !== undefined, fieldRequest: null, activeField: null });
  hooks.onPhase(state.dirty ? 'gesture' : 'idle');
  return true;
}

/**
 * The release of a handle whose command is the drag itself: commit it when it
 * changed something, and end the command. If the commit was refused, the
 * element is back in its place and only the notice says why, so the notice
 * stays until its time is up, the next command starts or the session leaves
 * the model. A notice from earlier in the drag (Enter) is not about the release.
 */
export function releaseCommandDrag(changed: boolean): void {
  const { command } = state;
  dismissCommandRefusals();
  if (changed) commitCommand();
  if (!command || state.command !== command) return; // committed: it ended itself
  keepRefusals = true;
  try {
    hooks?.onExit();
  } finally {
    keepRefusals = false;
  }
}

/** Escape: reset a progressed gesture; on an untouched one, end the command. */
function cancelCommand(): boolean {
  const { command, ctx, gesture, dirty } = state;
  if (!command || !ctx) return false;
  const verdict = command.cancel ? command.cancel(gesture) : dirty ? 'reset' : 'exit';
  if (verdict === 'exit') {
    hooks?.onExit();
    return true;
  }
  publish({ gesture: command.init(ctx), dirty: false, fieldRequest: null, activeField: null });
  return true;
}

/** Backspace: the command's own "drop the last point", when it has one. */
function undoCommandPoint(): boolean {
  const { command } = state;
  if (!command?.undoPoint) return false;
  publish({ gesture: command.undoPoint(state.gesture) });
  return true;
}

/** Ask the fields bar to open field `index` (or the next one) for typing. */
export function requestFieldEdit(target: number | 'next', draft?: string): boolean {
  const fields = state.command?.fields ?? [];
  const count = fields.length;
  const { ctx } = state;
  if (!ctx) return false;
  const shown = (i: number) => !fields[i].hidden?.(state.gesture, ctx);
  if (!fields.some((_, i) => shown(i))) return false;
  let index = target === 'next' ? ((state.activeField ?? -1) + 1) % count : Math.min(Math.max(target, 0), count - 1);
  while (!shown(index)) index = (index + 1) % count;
  requestSeq += 1;
  publish({ fieldRequest: { index, draft, seq: requestSeq }, activeField: index });
  return true;
}

/** The fields bar reports the field the user opened (click) or left (null). */
export function noteActiveField(index: number | null): void {
  if (state.activeField === index) return;
  publish({ activeField: index });
}
