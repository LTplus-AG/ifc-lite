/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MutablePropertyView } from './mutable-property-view.js';
import type { CompoundInverse } from './compound-inverse.js';
import type { MutableOverlayState } from './mutable-overlay-state.js';
import type { ShapelessEdit } from './overlay-revisions.js';

export type OverlaySnapshot = ReturnType<MutableOverlayState['copyOverlayState']>;
/** @internal Capability registered by MutablePropertyView; absent from package exports. */
interface OverlayAccess {
  readonly modelId: string;
  transact<T>(edit: (draft: MutablePropertyView) => T, record: boolean): { result: T; inverse?: CompoundInverse; written: string[] };
  capture(): OverlaySnapshot;
  hasGlobalId(id: number): boolean;
  rebuild(snapshot: OverlaySnapshot): OverlaySnapshot;
  /** Derive the reference candidates of these elements from their current edits. */
  reindex(ids: readonly number[]): void;
  matches(snapshot: OverlaySnapshot): boolean;
  /** `minNextExpressId` keeps a clear in the draft from handing out lower ids again. */
  draft(snapshot: OverlaySnapshot, minNextExpressId?: number): MutablePropertyView;
  /** Rebase pending set edits in `snapshot` onto merged `Name` / `@2` overrides (#15089). */
  rebaseSetRenames(
    snapshot: OverlaySnapshot,
    mergedAttributes: OverlaySnapshot['attributeMutations'],
    mergedPositionals: OverlaySnapshot['positionalAttrMutations'],
    renamedIds: ReadonlySet<number>,
  ): { readonly snapshot: OverlaySnapshot; readonly movedKeys: ReadonlyMap<string, string> };
  /** `shapeless`: every edit in it is of such a kind; without it the publication counts as one that can change a shape. */
  publish(snapshot: OverlaySnapshot, changedIds?: ReadonlySet<number> | null, shapeless?: ShapelessEdit): void;
}
const access = new WeakMap<MutablePropertyView, OverlayAccess>();
/** Package-private capability; no mutable graph is exposed by the public handle. */
export function registerCooperativeOverlay(view: MutablePropertyView, capabilities: OverlayAccess): void {
  access.set(view, capabilities);
}
export function cooperativeOverlay(view: MutablePropertyView): OverlayAccess {
  const result = access.get(view);
  if (!result) throw new Error('Unregistered mutation view.');
  return result;
}
