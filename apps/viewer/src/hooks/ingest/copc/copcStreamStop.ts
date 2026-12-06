/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Decoupled stop hook for active COPC LOD streams. Lets `useIfcLoader` and
 * `usePointCloudLifecycle` stop a running COPC stream without statically
 * importing `copcLodStream` or `@ifc-lite/pointcloud` into the boot bundle.
 */

let stopper: ((handleId: number) => void) | null = null;

export function registerCopcStreamStopper(fn: (handleId: number) => void): void {
  stopper = fn;
}

export function stopCopcLodStream(handleId: number): void {
  stopper?.(handleId);
}
