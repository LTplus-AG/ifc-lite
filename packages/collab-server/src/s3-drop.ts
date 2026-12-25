/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Crash-recoverable, concurrent-safe `drop()` protocol for `S3Persistence`.
 *
 * A drop records the log keys that existed when it began in a transient
 * manifest, stamps `.snap` with an empty 2-byte tombstone (`snap-dropped: '1'`
 * and a fresh `snap-gen`) via conditional PUT, deletes only those recorded
 * keys, and deletes the manifest. `.snap` itself is NOT deleted at the end:
 * leaving the empty tombstone avoids conditional `DeleteObject` (which not
 * every S3-compatible store enforces or allows) and prevents a slow drop from
 * ever deleting a newer room's snapshot. Any later `load()`, `compact()`, or
 * `drop()` that sees a tombstone whose manifest still exists finishes deleting
 * those keys idempotently; once the manifest is gone, `load()` treats the
 * tombstone as an empty room and the next `compact()` overwrites it with a
 * conditional PUT.
 */

import {
  EMPTY_YJS_UPDATE,
  isNotFound,
  isPreconditionFailed,
  parseDropManifest,
  randomToken,
  swallowNotFound,
  type SnapMeta,
} from './s3-snap-meta.js';

const MAX_DROP_ATTEMPTS = 4;

export interface S3DropHost {
  snapKey(roomId: string): string;
  logPrefix(roomId: string): string;
  dropManifestKey(roomId: string, dropGen: string): string;
  checkSnap(roomId: string, reference: SnapMeta | null): Promise<SnapMeta | null>;
  getObjectBytes(key: string): Promise<Uint8Array | null>;
  listAllKeys(prefix: string): Promise<string[]>;
  putObject(input: {
    Key: string;
    Body: Buffer;
    ContentType: string;
    Metadata?: Record<string, string>;
    IfMatch?: string;
    IfNoneMatch?: string;
  }): Promise<unknown>;
  deleteObject(key: string): Promise<void>;
}

export async function dropManifestOverlaps(
  host: S3DropHost,
  manifestKey: string | undefined,
  keys: readonly string[],
): Promise<boolean> {
  if (!manifestKey || keys.length === 0) return false;
  const manifestBytes = await host.getObjectBytes(manifestKey);
  if (manifestBytes === null) return false;
  const droppedSet = new Set(parseDropManifest(manifestBytes));
  return keys.some((k) => droppedSet.has(k));
}

/**
 * If `markerSnap` still has a live manifest in S3 (crashed or in-flight drop),
 * delete the manifest's recorded keys and then the manifest itself. Returns
 * `true` if a manifest was found and cleaned up, `false` if the drop was
 * already finished.
 */
export async function finishDropManifest(host: S3DropHost, markerSnap: SnapMeta): Promise<boolean> {
  if (!markerSnap.dropManifest) return false;
  const manifestBytes = await host.getObjectBytes(markerSnap.dropManifest);
  if (manifestBytes === null) return false;
  const oldKeys = parseDropManifest(manifestBytes);
  await deleteOldKeysAndManifest(host, oldKeys, markerSnap.dropManifest);
  return true;
}

export async function deleteOldKeysAndManifest(
  host: S3DropHost,
  oldKeys: readonly string[],
  manifestKey: string | undefined,
): Promise<void> {
  if (oldKeys.length > 0) {
    await Promise.all(oldKeys.map((k) => host.deleteObject(k).catch(swallowNotFound)));
  }
  if (manifestKey) {
    await host.deleteObject(manifestKey).catch(swallowNotFound);
  }
}

export async function deleteTrackedLogKeys(
  host: S3DropHost,
  knownLogKeys: Map<string, Set<string>>,
  roomId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  const settled = await Promise.allSettled(
    keys.map((k) => host.deleteObject(k).catch(swallowNotFound)),
  );
  const tracked = knownLogKeys.get(roomId);
  let firstError: unknown;
  for (let i = 0; i < keys.length; i++) {
    const result = settled[i];
    if (result.status === 'fulfilled') {
      tracked?.delete(keys[i]);
    } else if (firstError === undefined) {
      firstError = result.reason;
    }
  }
  if (tracked && tracked.size === 0) {
    knownLogKeys.delete(roomId);
  }
  if (firstError !== undefined) throw firstError;
}

export async function dropRoom(host: S3DropHost, roomId: string): Promise<void> {
  for (let attempt = 0; attempt < MAX_DROP_ATTEMPTS; attempt++) {
    const beforeSnap = await host.checkSnap(roomId, null);
    if (beforeSnap?.dropped) {
      await finishDropManifest(host, beforeSnap);
    }
    const oldKeys = await host.listAllKeys(host.logPrefix(roomId));
    if (oldKeys.length === 0 && (beforeSnap === null || beforeSnap.dropped)) return;

    const dropGen = randomToken();
    const manifestKey = oldKeys.length > 0 ? host.dropManifestKey(roomId, dropGen) : undefined;
    if (manifestKey) {
      await host.putObject({
        Key: manifestKey,
        Body: Buffer.from(JSON.stringify({ keys: oldKeys }), 'utf8'),
        ContentType: 'application/json',
      });
    }

    const condition = beforeSnap
      ? (beforeSnap.etag ? { IfMatch: beforeSnap.etag } : {})
      : { IfNoneMatch: '*' };
    try {
      await host.putObject({
        Key: host.snapKey(roomId),
        Body: Buffer.from(EMPTY_YJS_UPDATE),
        ContentType: 'application/octet-stream',
        Metadata: {
          'snap-gen': dropGen,
          'snap-dropped': '1',
          ...(manifestKey ? { 'snap-drop-manifest': manifestKey } : {}),
        },
        ...condition,
      });
    } catch (err) {
      if (isPreconditionFailed(err) || (beforeSnap !== null && isNotFound(err))) {
        // If our own marker PUT succeeded before a lost reply triggered an SDK
        // retry, `.snap` already carries `dropGen` — finish the drop instead of
        // deleting our own manifest.
        const current = await host.checkSnap(roomId, { gen: dropGen, dropped: true });
        if (current?.dropped && current.gen === dropGen) {
          await deleteOldKeysAndManifest(host, oldKeys, manifestKey);
          return;
        }
        if (manifestKey) {
          await host.deleteObject(manifestKey).catch(swallowNotFound);
        }
        continue;
      }
      throw err;
    }

    await deleteOldKeysAndManifest(host, oldKeys, manifestKey);
    return;
  }

  throw new Error(
    `@ifc-lite/collab-server: S3 drop conflict for room "${roomId}" after ${MAX_DROP_ATTEMPTS} attempts`,
  );
}
