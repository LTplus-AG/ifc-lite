/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityScanReport, IfcDataStore } from '@ifc-lite/parser';
import type { OpenOptions, Part, Point } from '../types/model.js';
import { notMoved, type Alignment } from './alignment.js';
import { cancelled } from './ending.js';
import { readIds, type Ids, type Key } from './ids.js';
import type { MissingParts } from './missing-parts.js';
import { Reports } from './reports.js';

/** The data of a file and what the parser said about it as a whole. */
export interface FileData {
  readonly store: IfcDataStore;
  readonly scan: EntityScanReport | null;
  readonly messages: readonly string[];
}

/**
 * The whole model at one moment, complete in itself: after an edit, `store` holds the edited data, as if the file had been
 * saved and opened again. So there is one way to read, and nobody needs to know about changes. Never changes: each edit
 * makes a new one and undo goes back to an old one. Whoever reads an older one isn't disturbed, and it's a safe key for a WeakMap.
 */
export interface State extends FileData {
  readonly revision: number;
  readonly ids: Ids;
  readonly shapes: ShapeSource;
  /** What is missing in the model in this state. A new state starts with a new list. */
  readonly reports: Reports;
}

/** A part as the engine gives it. It can come before the data is read, so it only has the number inside, not yet its id or its wholes. */
export type RawPart = Omit<Part, 'id' | 'partOf' | 'record'> & { key: Key };

/** The shapes of one state, in the coordinates of `OpenedFile.alignment`. */
export interface ShapeSource {
  /** null = everything that stands in the building. An empty set gives nothing. 'quick' is only for the viewer of a model opened with 'quick'. */
  parts(keys: ReadonlySet<Key> | null, options: { detail: 'full' | 'quick'; signal: AbortSignal }): AsyncIterable<RawPart>;
  /**
   * Checks all shapes and waits for it, also if nobody collects parts. undefined = the engine doesn't say. That is
   * "unknown", not "nothing is missing". With 'quick', cut-outs skipped on purpose aren't in it. A model opened with 'none'
   * computes its shapes here: problems() must not call it then, measure() may.
   */
  missing(options: { detail: 'full' | 'quick'; signal: AbortSignal }): Promise<MissingParts | undefined>;
}

/** What `open` hands to every other call. Internal. Everything that takes time is a promise of its own, so `open` can come back before it's done. */
export interface OpenedFile {
  readonly name: string;
  readonly schema: string;
  readonly prepared: NonNullable<OpenOptions['shapes']>;
  /** The current state. Read it once at the start of a call and stay with it. */
  now(): Promise<State>;
  /** The shapes of the first state. For the viewer, which draws them while the data is still being read. */
  readonly firstShapes: ShapeSource;
  /** Only for edit(): makes the next state from the edited data. One after the other; if `make` fails, everything stays as it was. */
  change(make: (before: State) => Promise<FileData>): Promise<State>;
  /** Only for undo: makes `to` the current state again. Refuses, with false, if the current state isn't `from` any more. */
  goBack(from: State, to: State): Promise<boolean>;
  readonly alignment: Promise<Alignment>;
  /** `Part.zero` of all parts, in the shared coordinates. */
  readonly zero: Promise<Point>;
  /** Aborted as soon as the model is closed or cancelled; `reason` is what every later call throws. */
  readonly ended: AbortSignal;
  end(reason: unknown): void;
}

export interface OpenedParts {
  name: string;
  schema: string;
  prepared: OpenedFile['prepared'];
  /** All data. May still be on its way. */
  data: Promise<FileData>;
  firstShapes: ShapeSource;
  /** For the states after an edit. */
  shapesOf: (data: FileData) => ShapeSource;
  alignment?: Promise<Alignment>;
  zero?: Promise<Point>;
  signal?: AbortSignal;
}

/** A failure is thrown by every call that needs the result. Until somebody asks, it isn't an unhandled one. */
function kept<T>(work: Promise<T>): Promise<T> {
  work.catch(() => { /* swallow-ok: whoever awaits this promise gets the error */ });
  return work;
}

function makeState(data: FileData, shapes: ShapeSource, before: State | null): State {
  const reports = new Reports();
  const { ids, notes } = readIds(data.store, before?.ids);
  for (const note of notes) reports.add(note);
  return { ...data, shapes, ids, reports, revision: before ? before.revision + 1 : 0 };
}

export function openedFile(parts: OpenedParts): OpenedFile {
  const { name, schema, prepared, firstShapes, shapesOf, signal } = parts;
  const ending = new AbortController();
  const onCancel = () => ending.abort(cancelled(signal?.reason));
  if (signal?.aborted) onCancel();
  else signal?.addEventListener('abort', onCancel, { once: true });

  let state = kept(parts.data.then((data) => makeState(data, firstShapes, null)));
  /** One after the other. A failure, or the end of the model, leaves the state as it was. */
  const next = (make: (before: State) => Promise<State>): Promise<State> => {
    const before = state;
    const after = before.then(async (old) => {
      ending.signal.throwIfAborted();
      const made = await make(old);
      ending.signal.throwIfAborted();
      return made;
    });
    state = kept(after.catch(() => before));
    return after;
  };
  return {
    name, schema, prepared, firstShapes,
    alignment: kept(parts.alignment ?? Promise.resolve(notMoved)),
    zero: kept(parts.zero ?? Promise.resolve({ x: 0, y: 0, height: 0 })),
    ended: ending.signal,
    now: () => state,
    change: (make) => next(async (old) => {
      const data = await make(old);
      return makeState(data, shapesOf(data), old);
    }),
    async goBack(from, to) {
      const now = await next(async (current) => (current === from ? to : current));
      return now === to;
    },
    end(reason) {
      signal?.removeEventListener('abort', onCancel);
      ending.abort(reason);
    },
  };
}
