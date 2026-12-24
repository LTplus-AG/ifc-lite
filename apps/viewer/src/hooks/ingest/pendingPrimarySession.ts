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

/**
 * The RTC offset an added IFC is meshed against. While the primary has not decided its own this waits
 * for that, not for its registration, so both still load side by side. It cannot be corrected later:
 * GPU-instanced geometry cannot be moved into another frame (`federationRtcRebase.ts`). Null when `signal` aborted first.
 */
export async function sharedRtcOffsetForAdd(models: () => Iterable<FrameCandidate>, signal: AbortSignal): Promise<{ rtcOffset?: Vec3 } | null> {
  for (const { frame } of unregisteredPrimaries) {
    if (!await waitForPrimaryInitialization(frame, signal)) return null;
  }
  if (signal.aborted) return null;
  // What a loading primary has in the store may still be its preview, whose offset comes from the start of the file alone.
  const loading = [...unregisteredPrimaries].at(-1);
  return { rtcOffset: loading ? loading.rtcOffset : chooseSharedRtcOffset(models()) };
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
