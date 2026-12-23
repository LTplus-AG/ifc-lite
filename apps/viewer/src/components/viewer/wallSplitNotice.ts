/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The user-facing notices a committed split emits: a wall split and a
 * linear-element split. (A refused split is a command refusal: transient and
 * scoped to the running command, `lib/commands/modeling/runtime.ts`.)
 *
 * `MutationSlice.splitWallAtDistance` is reached from TWO places — the
 * `element.split` command's click and its cursor distance entry
 * (`tools/SplitCursorInput.tsx`) — and both must report the same split
 * the same way. They previously each inlined their own copy of the
 * "(N openings reassigned)" wording, and #3023 taught only the click handler to
 * also surface `openings.skipped`, so committing the identical split by typing
 * a distance instead of clicking silently dropped that warning.
 *
 * This module is the single definition of both notices. Call
 * {@link notifyWallSplit} rather than composing the toasts at a call site: a
 * shared formatter is still one a new call site can forget to call, which is
 * precisely how the two paths came apart. A shared EMITTER cannot be half-used.
 *
 * It deliberately imports nothing but the toast surface and its texts, so a call site does
 * not take on `selectionHandlers.ts`'s store, geometry and measurement imports
 * just to announce a split.
 */

import { resolve as translate } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import { shortcutLabel } from '@/lib/commands/shortcut-label';

/**
 * `OpeningReassignSummary` as far as the notices care: how many of the source
 * wall's openings moved to each half, and how many were left on neither.
 *
 * Produced by `reassignWallOpenings` (`@/lib/wall-opening-reassign.ts`) and
 * forwarded verbatim by `splitWallAtDistance`
 * (`store/slices/mutationSlice.ts:1981`), which also substitutes an all-zero
 * summary when either half's placement chain does not resolve and the
 * reassignment is therefore never attempted.
 */
export interface OpeningReassignCounts {
  toLeft: number;
  toRight: number;
  skipped: number;
}

/**
 * Announce a wall split that has already been committed.
 *
 * Always emits the success toast. Additionally warns when
 * `openings.skipped > 0`: those openings stay attached to the source wall,
 * unchanged, even when they now lie in the new piece (#6233: the source is
 * the larger piece, reshaped in place), so they can end up misplaced.
 *
 * `skipped` is incremented at twelve distinct sites in
 * `@/lib/wall-opening-reassign.ts` (lines 123-203), only one of which is an
 * unresolvable placement chain. The rest are an attribute the reader could not
 * read or a reference the opening does not carry — and one is not a fault at
 * all: an opening whose `PlacementRelTo` points somewhere other than the source
 * wall is skipped on purpose, because rewriting its parent placement would
 * teleport it. Zero is the ordinary outcome, which is why this stays quiet
 * then; it must not be quiet on ONE of the two commit paths when it is not.
 */
export function notifyWallSplit(op: OpeningReassignCounts): void {
  const moved = op.toLeft + op.toRight;
  const shortcut = shortcutLabel('edit.undo');
  // "0 openings reassigned" is noise for a wall with no doors or windows.
  toast.success(moved > 0
    ? translate('notices.split.wallWithOpenings', { count: moved, shortcut })
    : translate('notices.split.wall', { shortcut }));
  if (op.skipped > 0) {
    toast.info(translate('multiSplit.openingsSkipped', { count: op.skipped, countDisplay: op.skipped }));
  }
}

/** Announce a committed split: a wall split carries its opening counts, a linear one none. */
export function notifySplitCommitted(result: { ok: true; openings?: OpeningReassignCounts }): void {
  if (result.openings) notifyWallSplit(result.openings);
  else toast.success(translate('notices.split.element', { shortcut: shortcutLabel('edit.undo') }));
}

