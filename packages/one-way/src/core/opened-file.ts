/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityScanReport, IfcDataStore } from '@ifc-lite/parser';
import type { OpenOptions, Part, Point, Problem } from '../types/model.js';
import { notMoved, type Alignment } from './alignment.js';
import { cancelled, whileOpen } from './ending.js';
import { readIds, type Ids, type Key } from './ids.js';
import type { MissingParts } from './missing-parts.js';
import { Reports } from './reports.js';

/** The data of a file and what the parser said about it as a whole. */
export interface FileData {
  readonly store: IfcDataStore;
  readonly scan: EntityScanReport | null;
  readonly messages: readonly string[];
  /** What the reader couldn't read or follow, with the elements it knows. Each state puts it into its `reports`. */
  readonly notRead?: readonly { readonly keys: readonly Key[]; readonly message: string }[];
  /** Only for IFCX: its layers as they came, in the order they were given. Writing needs them. An IFC file has its bytes in `store.source`. */
  readonly layers?: readonly { readonly name: string; readonly bytes: Uint8Array }[];
}

/** What an edit gives. `touched`: every element that may look different in list(), read() or in the picture, with added and removed ones. null = it could be any. */
export interface EditedData extends FileData {
  readonly touched: ReadonlySet<Key> | null;
  /** true = no element came or went, and no id changed. Then the ids aren't read again. */
  readonly sameObjects?: boolean;
}

/**
 * The whole model at one moment, complete in itself: after an edit, `store` holds the edited data, as if the file had been
 * saved and opened again. So there is one way to read, and nobody needs to know about changes. Never changes: each edit
 * makes a new one and undo goes back to an old one. Whoever reads an older one isn't disturbed, and it's a safe key for a WeakMap.
 */
export interface State extends FileData {
  /** Never twice in one file, also not after an undo and another edit. */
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
  /**
   * The volumes the engine has proved, in m³ of the model itself, before any scale of `alignment`. Once for each complete
   * element; none = not proved. A cut that failed can leave a closed body, so a volume only counts together with missing().
   */
  volumes(options: { signal: AbortSignal }): Promise<ReadonlyMap<Key, number>>;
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
  change(make: (before: State) => Promise<EditedData>): Promise<State>;
  /** Only for undo: makes `to` the current state again. true = it is the current one now, also if it already was. false = something else was edited since, and nothing happened. */
  goBack(from: State, to: State): Promise<boolean>;
  /**
   * Calls `listener` after each edit and each undo, with the new current state and what may look different. Gives back how to
   * stop that. Not called for an edit that fails or changes nothing.
   */
  onChange(listener: (state: State, touched: ReadonlySet<Key> | null) => void): () => void;
  /** false as soon as the first edit is asked for, also while it's running. `firstShapes` only count as long as this is true. */
  untouched(): boolean;
  readonly alignment: Promise<Alignment>;
  /** `Part.zero` of all parts, in the shared coordinates. Finds it itself if nobody has asked for shapes yet, also with 'none'. */
  zero(): Promise<Point>;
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
  zero?: (signal: AbortSignal) => Promise<Point>;
  signal?: AbortSignal;
}

/** A failure is thrown by every call that needs the result. Until somebody asks, it isn't an unhandled one. */
function kept<T>(work: Promise<T>): Promise<T> {
  work.catch(() => { /* swallow-ok: whoever awaits this promise gets the error */ });
  return work;
}

/** What was said about the ids when they were read, for the states that take them over. */
const idNotes = new WeakMap<Ids, readonly Problem[]>();

function makeState(revision: number, data: FileData, shapes: ShapeSource, before: State | null, sameObjects = false): State {
  const reports = new Reports();
  const { ids, notes } = before && sameObjects ? { ids: before.ids, notes: idNotes.get(before.ids) ?? [] } : readIds(data.store, before?.ids);
  idNotes.set(ids, notes);
  for (const note of notes) reports.add(note);
  for (const { keys, message } of data.notRead ?? []) {
    reports.add({ code: 'not-read', message, ids: keys.map((key) => ids.id(key)).filter((id) => id !== undefined) });
  }
  return { ...data, shapes, ids, reports, revision };
}

export function openedFile(parts: OpenedParts): OpenedFile {
  const { name, schema, prepared, firstShapes, shapesOf, signal } = parts;
  const ending = new AbortController();
  const onCancel = () => ending.abort(cancelled(signal?.reason));
  if (signal?.aborted) onCancel();
  else signal?.addEventListener('abort', onCancel, { once: true });

  const listeners = new Set<(state: State, touched: ReadonlySet<Key> | null) => void>();
  /** For each state after an edit: the one before, and what was touched in between. Weak: only whoever can still undo keeps an old state. */
  const edits = new WeakMap<State, { before: WeakRef<State>; touched: ReadonlySet<Key> | null }>();
  let untouched = true;
  let revisions = 0;
  const tell = (now: State, touched: ReadonlySet<Key> | null) => { for (const listener of [...listeners]) listener(now, touched); };

  let state = kept(parts.data.then((data) => makeState(0, data, firstShapes, null)));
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
    zero: () => whileOpen(ending.signal, async () => parts.zero?.(ending.signal) ?? { x: 0, y: 0, height: 0 }),
    ended: ending.signal,
    now: () => state,
    async change(make) {
      untouched = false;
      const now = await next(async (old) => {
        const { touched, sameObjects, ...data } = await make(old);
        const made = makeState(++revisions, data, shapesOf(data), old, sameObjects);
        edits.set(made, { before: new WeakRef(old), touched });
        return made;
      });
      tell(now, edits.get(now)?.touched ?? null);
      return now;
    },
    async goBack(from, to) {
      let wentBack = false;
      const now = await next(async (current) => {
        wentBack = current === from && current !== to;
        return wentBack ? to : current;
      });
      const edit = edits.get(from);
      if (wentBack) tell(to, edit?.before.deref() === to ? edit.touched : null);
      return now === to;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    untouched: () => untouched,
    end(reason) {
      signal?.removeEventListener('abort', onCancel);
      ending.abort(reason);
    },
  };
}
