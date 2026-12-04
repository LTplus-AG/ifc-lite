/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TestContext } from 'node:test';
import { useViewerStore } from '@/store';
import { dataMutationPermission } from '@/store/mutation-permission';

/**
 * Runs `during` once, at loadFile's preflight read: the first `arrayBuffer()` of a
 * Blob that is not a File (loadFile reads the head of its source as a slice) after
 * this call. A throw from `during` fails that read, before the scene is replaced.
 */
export function onPreflightRead(t: TestContext, during: () => void): void {
  let ran = false;
  const realArrayBuffer = Blob.prototype.arrayBuffer;
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (!ran && !(this instanceof File)) { ran = true; during(); }
    return realArrayBuffer.call(this);
  });
}

/** Fails loadFile's next preflight read, as an unreadable source does. */
export function failPreflightRead(t: TestContext): void {
  onPreflightRead(t, () => { throw new DOMException('gone', 'NotReadableError'); });
}

/**
 * #12340: makes a native property edit at loadFile's preflight read, while a publish's recomposition
 * runs, and records whether the edit was accepted and what the edit gate said at that moment.
 */
export function editAtPreflightRead(t: TestContext, modelId: string, entityId: number) {
  const seen: { late?: unknown; permission?: ReturnType<typeof dataMutationPermission> } = {};
  onPreflightRead(t, () => {
    seen.late = useViewerStore.getState().setProperty(modelId, entityId, 'Pset_FireSafety', 'FireRating', 'REI120');
    seen.permission = dataMutationPermission(useViewerStore.getState(), modelId);
  });
  return seen;
}
