/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Modeling command framework: shared types (charter #6232, WP2).
 *
 * A modeling command is a small state machine over a gesture value `G`
 * (`init` → `pointerMove`/`pointerDown`/typed fields → `commit`). The command
 * never touches the store while the gesture runs: per-frame state lives in the
 * vanilla runtime (`runtime.ts`), and a commit runs inside ONE
 * `AuthoringTransaction` (`transaction.ts`), which is one undo step.
 */

import type { ComponentType } from 'react';
import type { StoreApi } from 'zustand';
import type { MeshData } from '@ifc-lite/geometry';
import type { TranslationKey } from '@/i18n';
import type { RemeshCause } from '@/lib/remesh/affected-set';
import type { KeyCommandId } from '@/lib/commands/keyboard-commands';
import type { SnapProfile, SnapQuery, SnapResult, Vec2 } from '@/lib/snap/types';
import type { ViewerState } from '@/store';

/** Render-space 3D point (viewer Y-up), the shape `SnapResult.render` carries. */
export type Vec3 = readonly [number, number, number];

/** Named snap profiles a command can ask for (WP3 owns the profiles themselves). */
export type SnapProfileId = 'modeling';

/** A registered command's id (`wall.place`, `element.split`, …); see `registry.ts`. */
export type CommandId = string;

/** Which plane a session draws on. Storey planes are the only kind built today. */
export type WorkplaneSpec =
  | { kind: 'storey'; storeyId: number; offset: number }
  | { kind: 'section'; planeId: string };

export interface Ray { origin: Vec3; direction: Vec3 }

/**
 * A resolved workplane: maps workplane-local metres (x, y on the plane, z
 * along its normal) to render space and back, for one model.
 */
export interface Workplane {
  readonly spec: WorkplaneSpec;
  readonly modelId: string;
  localToRender(p: Vec3): Vec3;
  renderToLocal(p: Vec3): Vec3;
  readonly plane: { origin: Vec3; normal: Vec3; u: Vec3; v: Vec3 };
  intersectRay(ray: Ray): { local: Vec2; render: Vec3 } | null;
}

/** What a command sees of the session while its gesture runs. */
export interface CommandContext {
  readonly get: () => ViewerState;
  readonly modelId: string;
  readonly storeyId: number | null;
  /** Null until the session's workplane resolves (or when it was refused). */
  readonly workplane: Workplane | null;
}

export type CommandSignal = { commit: true } | { exit: true };

export function isCommandSignal(value: unknown): value is CommandSignal {
  if (value === null || typeof value !== 'object') return false;
  const keys = Object.keys(value);
  return keys.length === 1 && ((value as { commit?: unknown }).commit === true || (value as { exit?: unknown }).exit === true);
}

/**
 * A typed value the HUD's fields bar edits (length, angle, …). A gesture lock
 * lives in `G`; a dimension the command builds with lives in the defaults
 * slice, which `read` / `write` reach through `ctx` (`defaultsField`).
 */
export interface CommandField<G> {
  readonly id: string;
  readonly labelKey: TranslationKey;
  readonly unit: 'm' | 'deg' | 'count';
  /** Fields with different groups get a divider between them in the bar. */
  readonly group?: string;
  /** Not shown (and skipped by Tab) for this gesture, e.g. Width in polygon mode, or a rectangle's Width once a section is picked. */
  hidden?(g: G, ctx: CommandContext): boolean;
  /** Optional guard for a typed value: when false, Enter leaves the editor open instead of committing a stale value. */
  accepts?(v: number, g: G, ctx: CommandContext): boolean;
  read(g: G, ctx: CommandContext): number | null;
  write(g: G, v: number, ctx: CommandContext): G;
}

export interface CommitResult {
  /**
   * The model the ids below name, when the command wrote to another model
   * than the session's (a split of an element selected in another federated
   * model). Default: `tx.modelId`.
   */
  modelId?: string;
  created: number[];
  deleted: number[];
  /** Express ids whose mesh must be rebuilt (WP1 `requestRemesh`). */
  remesh: number[];
  /**
   * Why they are rebuilt. Default: `created` when the commit created elements,
   * else `shape` (the elements' own bodies). `hostsChanged` also rebuilds what
   * they host: a wall that moved carries its openings, doors and windows.
   */
  remeshCause?: RemeshCause;
  /** Express ids to select after the commit. */
  select?: number[];
  /**
   * New elements that take the session's per-kind type and layer-set
   * defaults (`authored-defaults.ts`), in the same undo step. Opt-in, so
   * default none: a command whose new elements continue an existing one (a
   * split's pieces keep the source's type and material) leaves it out.
   */
  authored?: readonly number[];
}

export interface CommandHudProps<G> {
  gesture: G;
  ctx: CommandContext;
  /**
   * The offscreen copy the bar only measures (`useHudBarTier`): draw what takes
   * room, open nothing (a popover would open twice), register nothing.
   */
  measuring?: boolean;
}

/** A command's layer in the 2D plan: `toScreen` maps workplane-local metres to plan pixels. */
export interface CommandPlanProps<G> extends CommandHudProps<G> {
  toScreen: (p: Vec2) => readonly [number, number];
}

export interface ModelingCommand<G = unknown> {
  readonly id: CommandId;
  readonly labelKey: TranslationKey;
  readonly hud: {
    /** What the bar calls the command when that depends on the session; `labelKey` otherwise. */
    title?: (s: ViewerState) => TranslationKey | undefined;
    Bar?: ComponentType<CommandHudProps<G>>;
    Scene?: ComponentType<CommandHudProps<G>>;
    /** Drawn inside the plan's SVG, above the footprint of the `ghost` meshes the plan draws for every command. */
    Plan?: ComponentType<CommandPlanProps<G>>;
    /** `Plan` draws the whole preview, so no footprint goes under it: a footprint wraps a mesh in its hull, which would fill a ghost of separate parts. */
    planReplacesFootprint?: boolean;
    hint?: (g: G) => TranslationKey;
  };
  readonly fields?: readonly CommandField<G>[];
  readonly snap: SnapProfile | SnapProfileId;
  /** Per-command keys: rows in the `command.<id>` context of `KEY_COMMANDS`. */
  readonly keys?: readonly { commandKey: KeyCommandId; run(g: G, ctx: CommandContext): G | CommandSignal }[];
  init(ctx: CommandContext): G;
  /** Command-specific editing plane; null gives a visible refusal in its HUD. */
  workplane?(ctx: CommandContext): Workplane | null;
  /** Editable bodies excluded from picking (e.g. a space covering the roof target). */
  pickExclusions?(g: G): readonly { modelId: string; expressId: number }[];
  /** What the snap solver constrains against: the anchor, the chain so far, typed locks. */
  snapQuery?(g: G): Pick<SnapQuery, 'anchor' | 'chain' | 'locks'>;
  /**
   * With neither aim predicate true, the gesture places a free workplane
   * point, including move/copy targets, and may use world increments.
   *
   * This gesture points at a region of the workplane, not a position on it, so
   * the pointer stays on the plane, unsnapped: nothing in front of the plane
   * and no target nearby moves it, and a click reads what the hover read.
   */
  aimsAtRegion?(g: G): boolean;
  /**
   * This gesture picks an element from the point under the pointer, so with
   * snapping suspended it keeps reading the surface instead of aiming through
   * to the workplane (#9201): a wall seen at eye height has to stay under it.
   */
  aimsAtElement?(g: G): boolean;
  pointerMove(g: G, s: SnapResult, ctx: CommandContext): G;
  pointerDown(g: G, s: SnapResult, ctx: CommandContext): G | CommandSignal;
  /** Handle this gesture on the actual press/release instead of a browser click. */
  pointerDownOnPress?(g: G): boolean;
  /**
   * With `pointerDownOnPress`: a press here, its point hovered, grabs
   * something a drag moves (a room corner). A touch drag from it is the
   * command's; from anywhere else a finger orbits and presses nothing (#9092),
   * since touch has no other one-finger orbit. Absent = a finger always orbits.
   */
  pressDrags?(g: G): boolean;
  /**
   * The button's release, where the pointer source reports one (plan or 3D):
   * e.g. drop a dragged corner. Absent = releases are ignored.
   */
  pointerUp?(g: G, s: SnapResult, ctx: CommandContext): G | CommandSignal;
  /**
   * The press was lost without a release (`pointercancel`, or the pointer
   * capture was taken away): drop whatever the press started, writing nothing.
   */
  pointerCancel?(g: G, ctx: CommandContext): G;
  /**
   * The second click of a double-click (`event.detail >= 2`), instead of
   * `pointerDown`: e.g. close a polygon. Absent = a plain `pointerDown`.
   */
  doubleClick?(g: G, ctx: CommandContext): G | CommandSignal;
  /** Backspace: drop the last placed point. Absent = the key falls through. */
  undoPoint?(g: G): G;
  ghost?(g: G, ctx: CommandContext): MeshData[];
  validate?(g: G, ctx: CommandContext): { ok: true } | { ok: false; reasonKey: TranslationKey; reason?: string };
  commit(g: G, tx: AuthoringTransaction): CommitResult;
  /** The gesture after a successful commit. Default: a fresh `init`. */
  afterCommit?(g: G, result: CommitResult, ctx: CommandContext): G | CommandSignal;
  /** Escape. Default: reset a gesture that has progressed, otherwise exit. */
  cancel?(g: G): 'reset' | 'exit';
}

/**
 * The one mutation scope a command's `commit` gets. Everything written through
 * `store` actions while `commit` runs becomes ONE undo step.
 */
export interface AuthoringTransaction {
  readonly modelId: string;
  readonly storeyId: number | null;
  readonly workplane: Workplane | null;
  /**
   * The undo batch every mutation of this commit is tagged with. Pass it to
   * batch-aware actions (`resizeWall(…, batchId)`) so their per-batch
   * bookkeeping (undo mesh rebuilds, WP1's remesh registry) keys on it.
   */
  readonly batchId: string;
  /** Live store state; re-read after each action, it changes as you write. */
  readonly store: ViewerState;
  /** The store itself, for writers that record their own undo history (`recordModellingEdit`). */
  readonly api: Pick<StoreApi<ViewerState>, 'getState' | 'setState' | 'subscribe'>;
}
