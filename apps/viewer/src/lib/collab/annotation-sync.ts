/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Annotation sync bridge (collab markup).
 *
 *   local create/edit/delete ─▶ annotationsSlice ─▶ mirrorAnnotation*() ─▶
 *       session.transact(createAnnotation / deleteAnnotation)  (y-websocket)
 *   peer's annotations Y.Map update ─▶ observeDeep (txn.local=false) ─▶
 *       upsert/remove into the slice (marked `remote`, never re-mirrored)
 *
 * Mirrors the property mutation-bridge: the slice invokes the mirror
 * imperatively (so only genuine local edits go out) and inbound applies via the
 * slice's `remote` setters (which never mirror) — so edits can't echo. Annotations
 * are position-anchored (entityPath reserved for a later entity-anchor pass).
 * The collab runtime is injected (never eager-imported here).
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { Annotation } from '@/store/slices/annotationsSlice';

/** Wire shape stored in the CRDT (see packages/collab `doc/annotation.ts`). */
export interface CrdtAnnotationFields {
  position: { x: number; y: number; z: number };
  note: string;
  entityPath?: string | null;
  authorId: string;
  authorName: string;
  authorColor: string;
  createdAt: number;
  updatedAt: number;
}
export interface CrdtAnnotationRecord extends CrdtAnnotationFields {
  id: string;
}

/** Minimal observable Y.Map surface (avoids a direct yjs dep in the viewer). */
interface ObservableMap {
  observeDeep(fn: (events: unknown, txn: { local?: boolean }) => void): void;
  unobserveDeep(fn: (events: unknown, txn: { local?: boolean }) => void): void;
  /**
   * The last item yjs holds for each key. A deleted key keeps its item, marked
   * `deleted`, in every copy of the room (server and saved copies included), so
   * this tells "a peer deleted it" from "the room never had it".
   */
  readonly _map: ReadonlyMap<string, { readonly deleted: boolean }>;
}

/** The CRDT annotation helpers this bridge needs (injected from the collab module). */
export interface AnnotationDocApi {
  annotationsMap(doc: CollabSession['doc']): ObservableMap;
  createAnnotation(doc: CollabSession['doc'], id: string, fields: CrdtAnnotationFields): unknown;
  deleteAnnotation(doc: CollabSession['doc'], id: string): boolean;
  iterAnnotations(doc: CollabSession['doc']): IterableIterator<CrdtAnnotationRecord>;
}

/** Local annotation → CRDT fields. v1 anchors by world position (entityPath null). */
export function annotationToCrdtFields(a: Annotation): CrdtAnnotationFields {
  return {
    position: { x: a.position.x, y: a.position.y, z: a.position.z },
    note: a.note,
    entityPath: null,
    authorId: a.authorId ?? '',
    authorName: a.authorName ?? '',
    authorColor: a.authorColor ?? '',
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

function recordToAnnotation(r: CrdtAnnotationRecord, myId: string): Annotation {
  return {
    id: r.id,
    position: { x: r.position.x, y: r.position.y, z: r.position.z },
    note: r.note,
    entityExpressId: null,
    modelId: null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    authorId: r.authorId || undefined,
    authorName: r.authorName || undefined,
    authorColor: r.authorColor || undefined,
    // Ownership is by author, not by where the change arrived from: a pin I
    // authored stays "mine" (persisted to localStorage) even when a peer's edit
    // to it flows back through here; everyone else's pins are session-only.
    remote: r.authorId !== myId,
  };
}

export interface AnnotationInboundCtx {
  /** This client's collab identity id, to decide which pins are ours. */
  myId(): string;
  /** Current local annotation map. */
  getLocal(): Map<string, Annotation>;
  upsertRemote(a: Annotation): void;
  removeRemote(id: string): void;
}

/**
 * Observe the room's annotations and reflect peers' pins into the local slice.
 * Skips our own writes (`txn.local`) and never overwrites a locally-authored pin
 * with its echo. A pin a peer deletes goes here too, whoever wrote it and also
 * when we were away at the time; one of ours that has not reached the room yet
 * stays. Does an initial pull so a late joiner sees existing pins.
 * Returns a teardown.
 */
export function attachAnnotationInbound(
  session: CollabSession,
  api: AnnotationDocApi,
  ctx: AnnotationInboundCtx,
): () => void {
  const doc = session.doc;
  const map = api.annotationsMap(doc);

  const apply = () => {
    const remote = new Map<string, CrdtAnnotationRecord>();
    for (const r of api.iterAnnotations(doc)) remote.set(r.id, r);
    const myId = ctx.myId();
    const local = ctx.getLocal();
    for (const r of remote.values()) {
      const incoming = recordToAnnotation(r, myId);
      const existing = local.get(r.id);
      // Apply the room's version (the source of truth) whenever it differs —
      // including a peer's edit to a pin we authored. Skip only true no-ops so
      // we don't churn the map every awareness/doc tick.
      if (existing && existing.note === incoming.note && existing.updatedAt === incoming.updatedAt) {
        continue;
      }
      ctx.upsertRemote(incoming);
    }
    for (const [id, a] of local) {
      // Gone from the room. One of our own pins was deleted there only if the room
      // remembers it as deleted: otherwise it may just not have reached the room yet.
      if (!remote.has(id) && (a.remote || map._map.get(id)?.deleted)) ctx.removeRemote(id);
    }
  };

  const onChange = (_events: unknown, txn: { local?: boolean }) => {
    if (!txn?.local) apply(); // our own mirror writes — ignore (no echo)
  };
  map.observeDeep(onChange);
  apply(); // initial pull of the room's pins and deletions
  return () => map.unobserveDeep(onChange);
}
