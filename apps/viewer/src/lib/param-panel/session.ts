/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parameter panel of one occurrence, without its markup: the values it shows, what is wrong with them, and
 * whether the 3D view shows them. A change is checked first and evaluated only when the check passes. One change is
 * worked on at a time, the newest one waits, and a result for values that are no longer shown is dropped.
 *
 * Nothing here writes to the model: ending the session draws the geometry of the file again.
 */

import type { Evaluator, ParametricOccurrence, ParametricScene } from '@ifc-lite/ifcx';
import {
  readDefinition, sameValue, type PanelDefinition, type PanelInput, type StoredValue, type Values,
} from './definition.js';
import type { OccurrencePreview } from './occurrence-preview.js';
import { inputTables, matchingRow, type InputTable } from './rows.js';
import type { OpenDefinition, ValueReport } from './values-check.js';
import type { ValuesClient } from './values-client.js';

/** `fault`: the occurrence cannot be evaluated with any values. */
export type LockReason = 'fault' | 'type' | 'reference' | 'disabled';

export type PanelStatus =
  /** The values are those of the file, and so is the geometry. */
  | { is: 'file' }
  | { is: 'busy' }
  /** The 3D view shows a preview with these values. */
  | { is: 'shown' }
  /** An input, a check or a table refuses the values. */
  | { is: 'invalid' }
  /** A limit stopped the check or the evaluation, so nothing is known about the values. */
  | { is: 'stopped'; message: string }
  | { is: 'failed'; message: string; code?: string }
  /** Evaluated, but the 3D view cannot take the meshes. */
  | { is: 'undrawable' };

export interface PanelState {
  values: Values;
  status: PanelStatus;
  /** Which geometry the 3D view has: of the file, of the shown values, or of values shown before. */
  view: 'file' | 'current' | 'earlier';
  /** The panel shows other values than the file has, or text that is no value. */
  changed: boolean;
  report?: ValueReport;
  /** Keep the typed text with its error, even while a check hides or locks the field. */
  unreadable: ReadonlyMap<string, string>;
  /** Tables none of whose rows has the values. */
  misses: ReadonlySet<string>;
}

export interface PanelSession {
  readonly occurrence: ParametricOccurrence;
  readonly definition: PanelDefinition;
  readonly tables: readonly InputTable[];
  /** Why an input cannot be changed here. */
  lock(input: PanelInput): LockReason | undefined;
  getState(): PanelState;
  subscribe(listener: () => void): () => void;
  /** `undefined` unsets an input. */
  set(values: Values): void;
  /** The text typed for an input is no value: the last valid geometry stays. */
  setUnreadable(input: string, text: string): void;
  reset(): void;
  dispose(): void;
}

export interface PanelServices {
  checker: Pick<ValuesClient, 'check'>;
  evaluator: Evaluator;
  preview: OccurrencePreview;
}

/** Throws when the occurrence cannot be read: the caller shows its `fault` instead. */
export function openPanelSession(
  scene: ParametricScene, occurrence: ParametricOccurrence, { checker, evaluator, preview }: PanelServices,
): PanelSession {
  if (!occurrence.definitionJson) throw new Error('The file does not embed the definition');
  const definition = readDefinition(occurrence.definitionJson);
  const { type } = occurrence;
  const tables = inputTables(definition, type, scene.document);
  const open: OpenDefinition = { definition: occurrence.definitionJson, documents: scene.file.documents, meshes: scene.file.meshes };
  const stated = occurrence.values as Values;
  const fileOwn: Values = Object.fromEntries([...occurrence.own].map((id) => [id, stated[id]]));
  const typeValues = (type?.values ?? {}) as Values;

  let own = fileOwn;
  let revision = 0;
  let running = false;
  let disposed = false;
  let state: PanelState = { values: stated, status: { is: 'busy' }, view: 'file', changed: false, unreadable: new Map(), misses: new Set() };
  const listeners = new Set<() => void>();

  function update(next: Partial<PanelState>): void {
    if (disposed) return;
    state = { ...state, ...next };
    // Subscribers may detach and reattach during notification. Only visit the original set.
    for (const listener of Array.from(listeners)) listener();
  }

  const isFile = () => definition.inputs.every(({ id }) => sameValue(own[id], fileOwn[id]));
  /** Without what is unset, as the evaluator takes it. */
  const present = (values: Values) => Object.fromEntries(
    Object.entries(values).filter((entry): entry is [string, StoredValue] => entry[1] !== undefined));

  function change(nextOwn: Values, unreadable: ReadonlyMap<string, string>): void {
    if (disposed) return;
    own = nextOwn;
    revision++;
    const values: Values = { ...typeValues, ...present(own) };
    const misses = new Set(tables.filter((table) => !table.missing && !matchingRow(table, values)).map(({ name }) => name));
    const changed = unreadable.size > 0 || !isFile();
    // Even an undrawable preview can be waiting for a frame change. Cancel it before waiting on any running job.
    if (!changed && state.changed) void preview.show(null);
    update({
      // The last check's notes and field locks belong to the previous values, even if the new check fails.
      values, unreadable, misses, changed, report: undefined, status: { is: 'busy' },
      view: !changed || state.view === 'file' ? 'file' : 'earlier',
    });
    void work();
  }

  async function work(): Promise<void> {
    if (running) return;
    running = true;
    let done = -1;
    while (!disposed && done !== revision) {
      done = revision;
      const mine = done;
      let next: Partial<PanelState> | undefined;
      try {
        next = await step(() => !disposed && mine === revision);
      } catch (error) {
        next = { status: { is: 'failed', message: error instanceof Error ? error.message : String(error) } };
      }
      if (next && mine === revision) update(next);
    }
    running = false;
  }

  /** Undefined once the values it works on are replaced. */
  async function step(isCurrent: () => boolean): Promise<Partial<PanelState> | undefined> {
    const { values, unreadable, misses } = state;
    const evaluated = own;
    const file = !state.changed;
    const report = await checker.check(open, present(values));
    if (!isCurrent() || !report) return undefined;
    if (report.pending !== undefined) return { report, status: { is: 'stopped', message: report.pending } };
    // The geometry of the file belongs to its values, whatever a check says about them.
    if (file) return { report, status: { is: 'file' } };
    const errors = report.failedChecks.some((id) => definition.checks.find((check) => check.id === id)?.severity !== 'warning');
    if (unreadable.size || misses.size || report.problems.length || errors) return { report, status: { is: 'invalid' } };
    update({ report });
    const result = await scene.evaluate(occurrence.expressId, present(evaluated), evaluator);
    if (!isCurrent()) return undefined;
    if (result.status !== 'ok') {
      const { status, message, code } = result;
      return { status: status === 'pending' ? { is: 'stopped', message } : { is: 'failed', message, ...(code ? { code } : {}) } };
    }
    const drawn = await preview.show(result.meshes, isCurrent);
    // Placement can finish after an edit. Keep the status of the last geometry actually drawn.
    const view = drawn ? 'current' as const : 'file' as const;
    if (!isCurrent()) {
      if (state.changed) update({ view: drawn ? 'earlier' : 'file' });
      return undefined;
    }
    return { status: { is: drawn ? 'shown' : 'undrawable' }, view };
  }

  preview.onRedraw = (drawn) => {
    const { is } = state.status;
    // While other values are worked on, the view has those shown before.
    if (is !== 'shown' && is !== 'undrawable') update({ view: drawn ? 'earlier' : 'file' });
    else update(drawn ? { status: { is: 'shown' }, view: 'current' } : { status: { is: 'undrawable' }, view: 'file' });
  };

  const session: PanelSession = {
    occurrence, definition, tables,
    lock(input) {
      if (occurrence.fault) return 'fault';
      if (type && input.scope === 'type') return 'type';
      if (input.kind === 'reference') return 'reference';
      return state.report?.disabled.includes(input.id) ? 'disabled' : undefined;
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(values) {
      const unreadable = new Map(state.unreadable);
      for (const id of Object.keys(values)) unreadable.delete(id);
      change({ ...own, ...values }, unreadable);
    },
    setUnreadable(input, text) {
      change(own, new Map(state.unreadable).set(input, text));
    },
    reset() {
      change(fileOwn, new Map());
    },
    dispose() {
      disposed = true;
      listeners.clear();
      preview.dispose();
    },
  };
  // The values of the file are checked too: they decide which inputs are hidden, and may be at fault themselves.
  change(fileOwn, new Map());
  return session;
}
