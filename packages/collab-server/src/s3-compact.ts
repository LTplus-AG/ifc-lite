/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conditional, merge-on-conflict compaction for `S3Persistence`.
 *
 * Writes `.snap` conditionally (`IfMatch` / `IfNoneMatch`) with `snap-life`
 * and `snap-gen` metadata, merges and retries when another server compacted
 * the same room life (or a new room / unlabelled legacy snapshot, stamping
 * `snap-adopted: '1'` when adopting an unlabelled snapshot), refuses to
 * overwrite a dropped or recreated room (`RoomReplacedError`), and deletes
 * only the log keys this instance loaded or appended before `compact()` began.
 */

import { mergeUpdateFrames } from './persistence.js';
import {
  deleteTrackedLogKeys,
  dropManifestOverlaps,
  finishDropManifest,
  type S3DropHost,
} from './s3-drop.js';
import {
  isDifferentRoomLife,
  isNotFound,
  isPreconditionFailed,
  parseSnapMeta,
  randomToken,
  RoomReplacedError,
  snapChanged,
  toTrackedSnap,
  wrapSnapBody,
  type SnapMeta,
  type SnapObject,
} from './s3-snap-meta.js';

const MAX_COMPACT_ATTEMPTS = 4;

export interface S3CompactHost extends S3DropHost {
  getSnapObject(roomId: string): Promise<SnapObject | null>;
}

export async function compactRoom(
  host: S3CompactHost,
  knownLogKeys: Map<string, Set<string>>,
  knownSnap: Map<string, SnapMeta | null>,
  roomId: string,
  mergedState: Uint8Array,
): Promise<void> {
  // Capture covered keys before any await so appends arriving while writing
  // `.snap` are never deleted by this compaction.
  const toDelete = Array.from(knownLogKeys.get(roomId) ?? []);
  const hadLoadedSnap = knownSnap.has(roomId);
  let expected: SnapMeta | null = knownSnap.get(roomId) ?? null;
  let mergedRemote = Boolean(expected?.mergedRemote);
  let written = false;

  for (let attempt = 0; attempt < MAX_COMPACT_ATTEMPTS; attempt++) {
    let stateToWrite = mergedState;
    let overwritingTombstone = false;
    let afterDrop = expected?.afterDrop;
    const current = await host.checkSnap(roomId, expected);

    if (current?.dropped) {
      const openedAfterThisDrop = expected !== null && expected.dropped === true && !snapChanged(expected, current);
      // A server that loaded before any `.snap` existed has `hadLoadedSnap && expected === null`;
      // seeing a tombstone now means that uncompacted room was dropped (even after manifest cleanup).
      if ((expected !== null && !openedAfterThisDrop) || (expected === null && hadLoadedSnap)) {
        throw new RoomReplacedError(roomId);
      }
      if (expected === null && (await dropManifestOverlaps(host, current.dropManifest, toDelete))) {
        throw new RoomReplacedError(roomId);
      }
      await finishDropManifest(host, current);
      expected = current;
      afterDrop = current.gen;
      overwritingTombstone = true;
    } else if (snapChanged(expected, current) || mergedRemote) {
      if (isDifferentRoomLife(expected, current, hadLoadedSnap)) throw new RoomReplacedError(roomId);
      if (current === null) {
        throw new Error(
          `@ifc-lite/collab-server: S3 compact conflict for room "${roomId}": snapshot disappeared`,
        );
      }
      const currentFull = await host.getSnapObject(roomId);
      if (!currentFull || currentFull.dropped) continue;
      if (isDifferentRoomLife(expected, currentFull, hadLoadedSnap)) throw new RoomReplacedError(roomId);
      // Always merge (even if `currentFull` is an unlabelled `[0, 0]` written by an older
      // server closing an empty room) so `expected.life === undefined` marks the new life adopted.
      // Also record `mergedRemote` so later compactions from this server keep merging remote
      // edits that are not in this server's local `Y.Doc`.
      stateToWrite = mergeUpdateFrames([currentFull.bytes, mergedState]);
      expected = toTrackedSnap(currentFull);
      afterDrop = expected.afterDrop;
      mergedRemote = true;
    }

    const adopted = Boolean(expected && !overwritingTombstone && (expected.adopted || expected.life === undefined));
    const life = overwritingTombstone ? randomToken() : (expected?.life ?? randomToken());
    const gen = randomToken();
    const condition = expected
      ? (expected.etag ? { IfMatch: expected.etag } : {})
      : { IfNoneMatch: '*' };

    let putRes: unknown;
    try {
      putRes = await host.putObject({
        Key: host.snapKey(roomId),
        Body: Buffer.from(wrapSnapBody(stateToWrite, gen)),
        ContentType: 'application/octet-stream',
        Metadata: {
          'snap-life': life,
          'snap-gen': gen,
          ...(adopted ? { 'snap-adopted': '1' } : {}),
          ...(afterDrop ? { 'snap-after-drop': afterDrop } : {}),
        },
        ...condition,
      });
    } catch (err) {
      if (isPreconditionFailed(err) || (expected !== null && isNotFound(err))) continue;
      throw err;
    }

    const resMeta = parseSnapMeta(putRes);
    knownSnap.set(roomId, {
      life,
      adopted: adopted || undefined,
      afterDrop,
      mergedRemote: mergedRemote || undefined,
      gen,
      etag: resMeta.etag,
      versionId: resMeta.versionId,
      bytes: resMeta.etag ? undefined : stateToWrite,
    });
    written = true;
    break;
  }

  if (!written) {
    throw new Error(
      `@ifc-lite/collab-server: S3 compact conflict for room "${roomId}" after ${MAX_COMPACT_ATTEMPTS} attempts`,
    );
  }

  await deleteTrackedLogKeys(host, knownLogKeys, roomId, toDelete);
}
