/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reading a stored copy for an OPFS instant reopen (`opfsReopen.ts`): its parts as they arrive, whether they
 * suit this renderer, and letting go of a copy that was not used.
 */

import type { LoadTrace } from '@ifc-lite/load-trace';
import type { SceneSnapshot } from '@ifc-lite/renderer/core';
import type { OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { deleteOpfsSnapshotEntry, type OpfsStreamingRead, type RetainedOpfsRead } from '../services/opfs-cache/opfs-store.js';

const SNAPSHOT_KEY_SUFFIX = '~all-meshes';

export function policyOfKey(snapshotKey: string): string {
  return snapshotKey.endsWith(SNAPSHOT_KEY_SUFFIX) ? snapshotKey.slice(0, -SNAPSHOT_KEY_SUFFIX.length) : snapshotKey;
}

export function policyNeedsQuantized(storedPolicy: string): boolean {
  return storedPolicy.split('|')[2] === 'q';
}

export function exceedsBufferLimit({ batches, compactPages }: SceneSnapshot, limit: number): boolean {
  const over = (part: ArrayBufferView | undefined) => part !== undefined && part.byteLength > limit;
  return batches.some((b) => over(b.vertexData) || over(b.indices) || over(b.lod1Indices))
    || (compactPages?.some((p) => over(p.vertexData) || over(p.indices) || over(p.lod1Indices) || over(p.lod1VertexData)) ?? false);
}

/** Waits for the parts of a stored copy. Once one of them is missing, `unreadable` is true: the file is then read anew, which need not wait for the 3D view. */
export function readStoredCopy(stream: OpfsStreamingRead, trace: LoadTrace) {
  let unreadable = false;
  const needed = async <T>(part: Promise<T | null>) => { const got = await part; unreadable ||= !got; return got; };
  const metadata = Promise.all([needed(trace.span('cache.read', () => stream.meta)), needed(stream.source)]);
  metadata.catch(() => { /* swallow-ok: awaited by decodeMetadata, or dropped with the read on a miss */ });
  return { needed, metadata, unreadable: () => unreadable };
}

/**
 * Lets go of a stored copy that was not used. A reopen can end before the whole copy was read, without WebGPU for
 * example (#14752): the read then ends on its own while the file loads, and `entry`'s generation is deleted if a part is missing
 * for another reason than memory that ran out.
 */
export function endUnusedOpfsRead(read: RetainedOpfsRead, entry: OpfsManifestEntry | null): void {
  if (!entry) { read.release(); return; }
  void Promise.all([read.gpu, read.meta, read.source])
    .then((parts) => (parts.includes(null) && !read.outOfMemory() ? deleteOpfsSnapshotEntry(entry.key, entry.dirName) : undefined))
    .finally(read.release);
}
