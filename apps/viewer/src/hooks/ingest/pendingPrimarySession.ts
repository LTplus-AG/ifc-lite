/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Vec3 } from '@ifc-lite/geometry';
import { chooseSharedRtcOffset, type FrameCandidate } from '@ifc-lite/geometry/world-frame';
import type { FinalizeModel, RefusableFinalizeModel } from './modelFinalize.js';

/** What adds wait for while a primary loads; each promise also settles when the primary ends without it. */
interface UnregisteredPrimary { ids: Promise<boolean>; frame: Promise<boolean>; rtcOffset?: Vec3 }

/**
 * Primaries that reset the scene and have not registered their id range yet. Their meshes are drawn
 * with raw express ids, right only at offset 0, and the registry hands out offsets in order of
 * registration, so nothing may register before them. Shared by every loader instance: each
 * component that calls `useIfc()` owns one, and an add may come from another than the primary.
 */
const unregisteredPrimaries = new Set<UnregisteredPrimary>();

/** Federated adds may inspect their header while a primary is deciding, but
 * cannot publish into the scene that primary is about to replace (#10264).
 * `claimLeftovers` runs when the primary ends without registering, before any add may: what it drew
 * stays on screen and needs its ids (#14549). */
export function pendingPrimarySession(value: number, claimLeftovers: () => void) {
  let resolveReady!: (initialized: boolean) => void, resolveIds!: (released: boolean) => void, resolveFrame!: (known: boolean) => void;
  const ready = new Promise<boolean>(resolve => { resolveReady = resolve; });
  const ids = new Promise<boolean>(resolve => { resolveIds = resolve; });
  const entry: UnregisteredPrimary = { ids, frame: new Promise<boolean>(resolve => { resolveFrame = resolve; }) };
  /** The range is registered, or never will be: adds may take theirs. */
  const releaseIds = () => { unregisteredPrimaries.delete(entry); resolveFrame(true); resolveIds(true); };
  return {
    value, ready, releaseIds,
    /** Called as the primary takes the scene over. Every end of the load releases it, through `settle(false)`. */
    claimIds() { unregisteredPrimaries.add(entry); },
    /** The offset the primary is meshed against is decided, `undefined` for none: IFC adds may mesh against it too. */
    announceFrame(rtcOffset?: Vec3) { entry.rtcOffset ??= rtcOffset; resolveFrame(true); },
    settle(initialized: boolean) {
      if (!initialized && unregisteredPrimaries.has(entry)) claimLeftovers();
      if (!initialized) releaseIds();
      resolveReady(initialized);
    },
  };
}

export function waitForPrimaryInitialization(ready: Promise<boolean> | undefined, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (!ready) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = (initialized: boolean) => { signal.removeEventListener('abort', abort); resolve(initialized); };
    const abort = () => finish(false);
    signal.addEventListener('abort', abort, { once: true });
    void ready.then(finish);
  });
}

/** Waits until no primary has ids outstanding, one that replaced another included. False when `signal` aborted first. */
export async function waitForPrimaryIds(signal: AbortSignal): Promise<boolean> {
  for (const { ids } of unregisteredPrimaries) { // a Set visits what is added while it is iterated
    if (!await waitForPrimaryInitialization(ids, signal)) return false;
  }
  return !signal.aborted;
}

/** An added IFC until its load ends. At most one has no offset: the one still deciding, for which later adds wait (#14647). */
interface JoiningAdd { signal: AbortSignal; frame: Promise<boolean>; rtcOffset?: Vec3; announceFrame(own?: Vec3): void }
const joiningAdds = new Set<JoiningAdd>();

function joinAdds(rtcOffset: Vec3 | undefined, signal: AbortSignal): JoiningAdd {
  let resolveFrame!: (known: boolean) => void;
  const frame = new Promise<boolean>(resolve => { resolveFrame = resolve; });
  const leave = () => { joiningAdds.delete(add); resolveFrame(true); };
  const add: JoiningAdd = { signal, frame, rtcOffset, announceFrame(own) {
    if (add.rtcOffset) return;
    add.rtcOffset = own;
    if (own) resolveFrame(true); else leave(); // without one, the next add decides
  } };
  joiningAdds.add(add);
  signal.addEventListener('abort', leave, { once: true }); // aborted at every end of a load, after its model registered
  return add;
}

/**
 * The RTC offset an added IFC is meshed against. While the primary or an earlier add has not decided its
 * own this waits for that, not for its registration, so they still load side by side. It cannot be corrected
 * later: GPU-instanced geometry cannot be moved into another frame (`federationRtcRebase.ts`). Without an offset
 * the add decides one, and says so through `announceFrame`. Null when `signal`, the load's own, aborted first.
 */
export async function sharedRtcOffsetForAdd(models: () => Iterable<FrameCandidate>, signal: AbortSignal): Promise<Pick<JoiningAdd, 'rtcOffset' | 'announceFrame'> | null> {
  for (;;) {
    for (const { frame } of unregisteredPrimaries) {
      if (!await waitForPrimaryInitialization(frame, signal)) return null;
    }
    if (signal.aborted) return null;
    const adds = [...joiningAdds], again = adds.find((add) => add.signal === signal); // asked before: its cached copy did not serve
    // What a loading primary has in the store may still be its preview, whose offset comes from the start of the file alone.
    const loading = [...unregisteredPrimaries].at(-1);
    const rtcOffset = again ? again.rtcOffset
      : (loading ? loading.rtcOffset : chooseSharedRtcOffset(models())) ?? adds.find((add) => add.rtcOffset)?.rtcOffset;
    if (again || rtcOffset || adds.length === 0) return { rtcOffset, announceFrame: (again ?? joinAdds(rtcOffset, signal)).announceFrame };
    if (!await waitForPrimaryInitialization(adds[0].frame, signal)) return null;
  }
}

/**
 * The finalizer, in id order: an add parses and meshes beside the primary but aligns and registers
 * after it, so it also finds the primary as its georeference anchor.
 */
export function finalizeInIdOrder(finalize: RefusableFinalizeModel, primary: ReturnType<typeof pendingPrimarySession> | null, signal: AbortSignal): FinalizeModel {
  return async (...args) => {
    if (!primary && !await waitForPrimaryIds(signal)) return;
    const outcome = await finalize(...args);
    if (outcome !== 'refused') primary?.releaseIds(); // nor after a throw: that load may still go on, or its end releases them
  };
}
