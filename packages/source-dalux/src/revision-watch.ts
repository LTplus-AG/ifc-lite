/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ListOptions, PluginContext, RevisionEvent, RevisionWatchResult, SourceFileRef } from '@ifc-lite/plugin-api';
import { decodeFile, type DaluxFile } from './dalux-types.js';
import { DaluxHttpError, fetchAllPages, type BrowserDaluxApiClient } from './http-client.js';
import {
  LATEST_REVISION,
  convertListLenient,
  currentRevisionId,
  decodeContainerId,
  enc,
  nonEmptyString,
} from './mapping.js';

/**
 * Poll only the referenced file areas, once per area: Dalux has no delta feed.
 * Isolate area failures so healthy areas still emit events. Only HTTP 404
 * proves deletion; other failures leave that area's refs and caches untouched.
 * Buffer cache writes until every area finishes, so advancing a baseline
 * cannot swallow a change whose event has not yet been returned.
 */
export async function watchFileAreaRevisions(
  ctx: PluginContext,
  client: BrowserDaluxApiClient,
  refs: readonly SourceFileRef[],
  options?: ListOptions,
): Promise<RevisionWatchResult> {
  const events: RevisionEvent[] = [];
  const pendingSets = new Map<string, string>();
  const pendingDeletes = new Set<string>();

  const areas = new Map<string, { projectId: string; fileAreaId: string; refs: SourceFileRef[] }>();
  for (const ref of refs) {
    const { fileAreaId } = decodeContainerId(ref.containerId);
    const key = `${ref.projectId}::${fileAreaId}`;
    const area = areas.get(key);
    if (area) area.refs.push(ref);
    else areas.set(key, { projectId: ref.projectId, fileAreaId, refs: [ref] });
  }

  for (const { projectId, fileAreaId, refs: areaRefs } of areas.values()) {
    let filesById: Map<string, DaluxFile>;
    try {
      const rawItems = await fetchAllPages(
        client,
        `/6.1/projects/${enc(projectId)}/file_areas/${enc(fileAreaId)}/files`,
        {},
        options?.signal,
      );
      const daluxFiles = convertListLenient<DaluxFile>(ctx, rawItems, decodeFile, 'File');
      filesById = new Map(daluxFiles.filter((file) => !file.deleted).map((file) => [file.fileId, file] as const));
    } catch (err) {
      // This area's sweep failed outright. Never let the failure propagate
      // and take every other area's already-detected events down with it —
      // and never touch this area's caches below, so the next poll compares
      // against the same baseline instead of silently losing whatever
      // change caused the failure.
      //
      // `deleted: true` is contractually "the file is gone upstream", and
      // the host surfaces it to the user as exactly that. Only a definitive
      // not-found says that: a 500, a timeout, an aborted relay or a
      // pagination error say nothing at all about whether the files still
      // exist, so those refs are simply skipped this poll.
      const gone = err instanceof DaluxHttpError && err.status === 404;
      ctx.log.warn(
        gone
          ? 'Dalux: file area not found during watchRevisions, reporting its refs as deleted'
          : 'Dalux: file-area sweep failed during watchRevisions, skipping its refs this poll',
        {
          projectId,
          fileAreaId,
          error: err instanceof Error ? err.message : String(err),
        },
      );
      if (gone) {
        for (const ref of areaRefs) {
          events.push({ fileId: ref.fileId, latestRevisionId: LATEST_REVISION, deleted: true });
        }
      }
      continue;
    }

    for (const ref of areaRefs) {
      const cacheKey = `rev:${projectId}:${fileAreaId}:${ref.fileId}`;
      const match = filesById.get(ref.fileId);

      if (!match) {
        events.push({ fileId: ref.fileId, latestRevisionId: LATEST_REVISION, deleted: true });
        pendingDeletes.add(cacheKey);
        continue;
      }

      const latestRevisionId = currentRevisionId(match);
      // Before the first successful poll there is no cache entry. Falling
      // back to the ref's own `revisionId` — the revision the host is
      // currently holding for this file, produced by `currentRevisionId`
      // too, so directly comparable — is what stops a change made between
      // the file being tracked and the first poll from being swallowed
      // forever: with no baseline, that poll would emit nothing and then
      // cache the newer revision as if it had always been the known one.
      const baseline = (await ctx.storage.get(cacheKey)) ?? nonEmptyString(ref.revisionId);
      if (baseline && baseline !== latestRevisionId) {
        events.push({ fileId: ref.fileId, latestRevisionId, previousRevisionId: baseline });
      }
      pendingSets.set(cacheKey, latestRevisionId);
    }
  }

  // Commit only now that every area's sweep has run to completion (the
  // areas that threw above never reach here, so their caches are left
  // exactly as they were).
  for (const cacheKey of pendingDeletes) await ctx.storage.delete(cacheKey);
  for (const [cacheKey, revisionId] of pendingSets) await ctx.storage.set(cacheKey, revisionId);

  // No delta endpoint to resume from — every call is a fresh poll of the
  // given refs, so there is no cursor to hand back.
  return { events };
}
