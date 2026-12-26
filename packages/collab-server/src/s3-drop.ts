/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Crash-recoverable, concurrent-safe `drop()` protocol for `S3Persistence`.
 *
 * A drop records the log keys that existed when it began in a transient
 * manifest, stamps `.snap` with an empty 32-byte tombstone (`snap-dropped: '1'`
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
  isDifferentRoomLife,
  isNotFound,
  isPreconditionFailed,
  makeDropTombstoneBody,
  parseDropManifest,
  randomToken,
  swallowNotFound,
  type SnapMeta,
} from './s3-snap-meta.js';

const MAX_DROP_ATTEMPTS = 4;
const MANIFEST_GEN_RE = /^[0-9a-f]{32}$/;

/**
 * Only accept exact `<prefix><safeRoom>.drop.<32-hex>` manifest keys.
 * Dots are not escaped by `encodeURIComponent`, so a bare prefix match on
 * `site.drop.` would also match another room named `site.drop.zone2`!
 */
function isOwnDropManifest(prefix: string, key: string): boolean {
  return key.startsWith(prefix) && MANIFEST_GEN_RE.test(key.slice(prefix.length));
}

export interface S3DropHost {
  snapKey(roomId: string): string;
  logPrefix(roomId: string): string;
  dropManifestPrefix(roomId: string): string;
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
  const manifestPrefix = host.dropManifestPrefix(roomId);
  // Bind the room life we are asked to drop BEFORE any manifest or log LIST so a
  // pause before the manifest LIST cannot adopt a newer drop's tombstone as initialSnap.
  const initialSnap = await host.checkSnap(roomId, null);
  for (let attempt = 0; attempt < MAX_DROP_ATTEMPTS; attempt++) {
    // List manifests BEFORE re-checking `beforeSnap` and BEFORE listing log keys:
    //  1. Every manifest seen here predates `beforeSnap`, so it cannot belong to a
    //     newer drop started after `beforeSnap` was replaced.
    //  2. Every log key referenced by any manifest seen here already existed before
    //     our log LIST below.
    const existingManifests = (await host.listAllKeys(manifestPrefix)).filter((k) =>
      isOwnDropManifest(manifestPrefix, k),
    );
    const beforeSnap = await host.checkSnap(roomId, null);
    if (
      (beforeSnap?.dropped && beforeSnap.gen !== initialSnap?.gen) ||
      isDifferentRoomLife(initialSnap, beforeSnap, true)
    ) {
      // Another drop (or drop + recreate) already superseded the room life we started dropping.
      if (beforeSnap?.dropped) await finishDropManifest(host, beforeSnap);
      return;
    }
    if (beforeSnap?.dropped) {
      await finishDropManifest(host, beforeSnap);
    }
    const oldKeys = await host.listAllKeys(host.logPrefix(roomId));
    const orphanManifests = existingManifests.filter((k) => k !== beforeSnap?.dropManifest);
    if (oldKeys.length === 0 && (beforeSnap === null || beforeSnap.dropped)) {
      if (orphanManifests.length > 0) {
        const recheck = await host.checkSnap(roomId, beforeSnap);
        const safeOrphans = orphanManifests.filter((k) => k !== recheck?.dropManifest);
        if (safeOrphans.length > 0) {
          await Promise.all(safeOrphans.map((k) => host.deleteObject(k).catch(swallowNotFound)));
        }
      }
      return;
    }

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
        Body: Buffer.from(makeDropTombstoneBody(dropGen)),
        ContentType: 'application/octet-stream',
        Metadata: {
          'snap-gen': dropGen,
          'snap-dropped': '1',
          ...(manifestKey ? { 'snap-drop-manifest': manifestKey } : {}),
        },
        ...condition,
      });
    } catch (err) {
      const conflict = isPreconditionFailed(err) || (beforeSnap !== null && isNotFound(err));
      // Check whether our tombstone PUT actually committed (e.g. lost reply followed by
      // SDK retry 412 or timeout). Only delete our manifest on an explicit conflict
      // where `.snap` already holds another generation; on every other error (including
      // 503/SlowDown behind a proxy or SDK retry after a timed-out attempt 1), keep the
      // manifest so a late-committing PUT still finds it and the next drop sweeps it.
      let current: SnapMeta | null = null;
      try {
        current = await host.checkSnap(roomId, { gen: dropGen, dropped: true });
      } catch {
        // swallow-ok: S3 unreachable during error recovery; leave manifest for later drop sweep
        throw err;
      }
      if (current?.dropped && current.gen === dropGen) {
        await deleteOldKeysAndManifest(host, oldKeys, manifestKey);
        if (orphanManifests.length > 0) {
          await Promise.all(orphanManifests.map((k) => host.deleteObject(k).catch(swallowNotFound)));
        }
        return;
      }
      if (conflict) {
        // If another drop already superseded this room life (newer tombstone, or a
        // recreated post-drop snapshot), discard only our losing manifest (NEVER delete
        // `oldKeys`, which may have been listed after the superseding drop), finish any
        // pending manifest on `current`, and sweep only proven pre-existing orphans
        // (recorded before `beforeSnap`, excluding `current.dropManifest`).
        const supersededByDrop = current?.dropped && current.gen !== beforeSnap?.gen;
        const supersededByRecreate = isDifferentRoomLife(beforeSnap, current, true);
        if (supersededByDrop || supersededByRecreate) {
          if (manifestKey) {
            await host.deleteObject(manifestKey).catch(swallowNotFound);
          }
          if (current?.dropped) {
            await finishDropManifest(host, current);
          }
          const safeOrphans = orphanManifests.filter((k) => k !== current?.dropManifest);
          if (safeOrphans.length > 0) {
            await Promise.all(safeOrphans.map((k) => host.deleteObject(k).catch(swallowNotFound)));
          }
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
    if (orphanManifests.length > 0) {
      await Promise.all(orphanManifests.map((k) => host.deleteObject(k).catch(swallowNotFound)));
    }
    return;
  }

  throw new Error(
    `@ifc-lite/collab-server: S3 drop conflict for room "${roomId}" after ${MAX_DROP_ATTEMPTS} attempts`,
  );
}
