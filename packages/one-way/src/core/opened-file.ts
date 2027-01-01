/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { EntityScanReport, IfcDataStore } from '@ifc-lite/parser';
import type { OpenOptions, Part, Point } from '../types/model.js';
import { cancelled } from './ending.js';
import { readIds, type Ids, type Key } from './ids.js';
import type { MissingParts } from './missing-parts.js';
import { Reports } from './reports.js';

/** The model at one moment. Never changes: each edit, and each undo, makes a new one. So it's a safe key for anything kept in a WeakMap. */
export interface State {
  readonly revision: number;
  /** The tables and records as they stand in the file. Without `edits` this is the old state. */
  readonly store: IfcDataStore;
  /** What was changed, added and removed since. Hand it to every reader that takes a view. null = nothing yet. */
  readonly edits: MutablePropertyView | null;
  /** With added elements and without removed ones. */
  readonly ids: Ids;
}

/** What the parser said about the file as a whole. */
export interface ReadReport {
  readonly scan: EntityScanReport | null;
  readonly messages: readonly string[];
}

/** Full-detail or quick parts from the engine, in their final place. */
export interface ShapeSource {
  /** null = everything that stands in the building. An empty set gives nothing. 'quick' is only for the viewer of a model opened with 'quick'. */
  parts(keys: ReadonlySet<Key> | null, options: { detail: 'full' | 'quick'; signal: AbortSignal }): AsyncIterable<Part>;
  /** Waits until all shapes are checked. undefined = the engine doesn't say. That is "unknown", not "nothing is missing". */
  missing(): Promise<MissingParts | undefined>;
}

/** Between the model's own project coordinates and those it shares with the model it was aligned to, with turning and scale. */
export interface Alignment {
  toShared(own: Point): Point;
  toOwn(shared: Point): Point;
}
const notMoved: Alignment = { toShared: (point) => point, toOwn: (point) => point };

/** What `open` hands to every other call. Internal. Everything that takes time is a promise of its own, so `open` can come back before it's done. */
export interface OpenedFile {
  readonly name: string;
  readonly schema: string;
  readonly prepared: NonNullable<OpenOptions['shapes']>;
  /** The current state. Read it once at the start of a call and stay with it. */
  now(): Promise<State>;
  /** Only for edit() and undo(). One after the other; if `make` fails, the state stays as it was. */
  change(make: (before: State) => Promise<Omit<State, 'revision' | 'store'>>): Promise<State>;
  readonly read: Promise<ReadReport>;
  readonly shapes: ShapeSource;
  readonly alignment: Promise<Alignment>;
  readonly reports: Reports;
  /** Aborted as soon as the model is closed or cancelled; `reason` is what every later call throws. */
  readonly ended: AbortSignal;
  end(reason: unknown): void;
}

export interface OpenedParts {
  name: string;
  schema: string;
  prepared: OpenedFile['prepared'];
  /** All data. May still be on its way. */
  store: Promise<IfcDataStore>;
  read?: Promise<ReadReport>;
  shapes: ShapeSource;
  alignment?: Promise<Alignment>;
  signal?: AbortSignal;
}

/** A failure is thrown by every call that needs the result. Until somebody asks, it isn't an unhandled one. */
function kept<T>(work: Promise<T>): Promise<T> {
  work.catch(() => { /* swallow-ok: whoever awaits this promise gets the error */ });
  return work;
}

export function openedFile({ name, schema, prepared, store, read, shapes, alignment, signal }: OpenedParts): OpenedFile {
  const ending = new AbortController();
  const reports = new Reports();
  const onCancel = () => ending.abort(cancelled(signal?.reason));
  if (signal?.aborted) onCancel();
  else signal?.addEventListener('abort', onCancel, { once: true });

  let state = kept(store.then((data): State => {
    const { ids, notes } = readIds(data);
    for (const note of notes) reports.add(note);
    return { revision: 0, store: data, edits: null, ids };
  }));
  reports.expect(state);
  return {
    name, schema, prepared, shapes, reports,
    read: kept(read ?? Promise.resolve({ scan: null, messages: [] })),
    alignment: kept(alignment ?? Promise.resolve(notMoved)),
    ended: ending.signal,
    now: () => state,
    change(make) {
      const before = state;
      const after = before.then(async (old) => ({ ...(await make(old)), store: old.store, revision: old.revision + 1 }));
      state = kept(after.catch(() => before));
      return after;
    },
    end(reason) {
      signal?.removeEventListener('abort', onCancel);
      ending.abort(reason);
    },
  };
}
