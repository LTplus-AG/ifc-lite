/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import {
  holdPhotoreal, photorealActive, photorealAutoStartSettled, photorealRequested, photorealStartTicket, requestPhotorealStart,
  settlePhotorealAutoStart, subscribePhotoreal,
  type PhotorealStartOutcome,
} from '@/lib/photoreal/photoreal-state';

/**
 * The automatic start still on its way, shared across panel mounts: a
 * StrictMode replay or a re-docked panel takes it over instead of reading
 * its "rendering" status as a settled start and missing an 'empty' reply.
 * Only while it is still the live request: a stop in between (the panel
 * closed, then reopened) cancelled it, and the new panel starts afresh.
 */
let pendingAutoStart: { attempt: Promise<PhotorealStartOutcome>; ticket: number } | null = null;

/**
 * Render traces while its panel is shown (#12386).
 *
 * Showing the panel starts it once. Nothing to trace yet (a model still
 * loading, everything hidden) is not a refusal: the start waits quietly and
 * tries again when models, geometry or visibility change. A start that ran
 * or failed for another reason is not repeated, so Stop stays stopped while
 * the panel is open. Leaving the panel, however it closes or moves, stops
 * rendering.
 *
 * Returns `settle`: the panel's own Render/Stop button calls it, so a manual
 * choice always ends the automatic start, even when that choice never
 * reached rendering (a Stop while a manual start was still loading).
 */
export function useRenderAutoStart(
  available: boolean,
  /** Tests pass a stand-in to drive outcomes such as 'empty'. */
  startRequest: typeof requestPhotorealStart = requestPhotorealStart,
): () => void {
  const models = useViewerStore((state) => state.models);
  // Instanced-only models carry their geometry here too, with no meshes.
  const geometry = useViewerStore((state) => state.geometryResult);
  // Everything that can hide geometry: an empty scene retries when any changes.
  const hidden = useViewerStore((state) => state.hiddenEntities);
  const isolated = useViewerStore((state) => state.isolatedEntities);
  const visibilityRevision = useViewerStore((state) => state.visibilityRevision);
  const typeVisibility = useViewerStore((state) => state.typeVisibility);
  const classFilter = useViewerStore((state) => state.classFilter);
  const hostHiddenTypes = useViewerStore((state) => state.hostHiddenIfcTypes);
  const structuralView = useViewerStore((state) => state.structuralViewMode);
  const typeViewMode = useViewerStore((state) => state.typeViewMode);
  // One mutable record per mounted panel: whether its start is settled, the
  // scene it last tried, whether that try is still on its way, and a token
  // that retires replies from earlier tries.
  const [record] = useState(() => ({ done: false, scene: null as readonly unknown[] | null, token: 0, trying: false }));
  const [retry, bump] = useReducer((n: number) => n + 1, 0);
  // Settled for this panel and, until the panel closes, for any panel re-docked from it.
  const [settleRecord] = useState(() => () => { record.done = true; settlePhotorealAutoStart(); });
  const active = useSyncExternalStore(subscribePhotoreal, photorealActive, photorealActive);

  // First: the hold clears the ribbon's "opening" mark before the start below reads it.
  useEffect(() => {
    const release = holdPhotoreal();
    return () => {
      // StrictMode remounts in place with this record; a try still on its
      // way is taken over again through pendingAutoStart.
      record.token++;
      record.done = false;
      record.scene = null;
      record.trying = false;
      release();
    };
  }, [record]);

  useEffect(() => {
    const scene = [
      models, geometry, hidden, isolated, visibilityRevision, typeVisibility, classFilter, hostHiddenTypes, structuralView, typeViewMode,
    ] as const;
    // Follow one try's outcome: 'empty' waits for the scene to change, anything else settles.
    const follow = (attempt: Promise<PhotorealStartOutcome>) => {
      record.scene = scene;
      const token = ++record.token;
      record.trying = true;
      void attempt.then((outcome) => {
        if (token !== record.token) return;
        record.trying = false;
        if (outcome === 'empty') bump();
        else settleRecord();
      });
    };
    // A panel re-docked after a Stop (or a start that ran) stays settled.
    if (photorealAutoStartSettled()) record.done = true;
    if (!record.done && !record.trying && pendingAutoStart?.ticket === photorealStartTicket()) follow(pendingAutoStart.attempt);
    // Rendering while shown, whoever started it, settles this panel's start:
    // after a Stop, a visibility change must not start it again. Its own try
    // reads active while it loads, before it knows the scene is empty; that
    // try settles through its outcome instead.
    if (active && !record.trying) settleRecord();
    if (record.done || !available || models.size === 0 || photorealRequested()) return;
    if (record.scene?.every((value, i) => value === scene[i])) return;
    const attempt = startRequest({ quietWhenEmpty: true });
    const pending = { attempt, ticket: photorealStartTicket() };
    pendingAutoStart = pending;
    // Registered before follow's handler, so a retry it triggers sees no pending try.
    void attempt.finally(() => { if (pendingAutoStart === pending) pendingAutoStart = null; });
    follow(attempt);
  }, [
    record, settleRecord, startRequest, active, available, models, geometry, hidden, isolated,
    visibilityRevision, typeVisibility, classFilter, hostHiddenTypes, structuralView, typeViewMode, retry,
  ]);
  return settleRecord;
}
