/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which run document a host's clash decisions refer to, per listener options
 * object. The publish, submit and decision paths all go through here, so one
 * invariant holds for every listener mode:
 *
 * - When a run starts (published, or submitted to an `on-submit` host), the
 *   remembered document is cleared at once and the run is pending.
 * - A document is remembered only for the latest started run: a builder chunk
 *   that loads late for an older run delivers its event but changes nothing here.
 * - A decision is attributed to a run only while that run's document is the
 *   current one. Otherwise it is delivered unattributed (no findings, no run)
 *   with the reason, never attributed to an earlier run.
 *
 * Eager (the clash slice reaches it on every review), so it stays small.
 */

import type { ClashRunDocument } from '@ifc-lite/clash';
import type { ClashRunListenerOptions } from './host-run-listeners';

/**
 * What a decision is attributed to. `run`: the current run's findings.
 * `run-pending`: a newer run is on screen whose document the host has not
 * been handed (still building, or an `on-submit` run not submitted yet).
 * `no-run`: no document is current (none delivered, or the latest could not be built).
 */
export type ClashDecisionAttribution = 'run' | 'run-pending' | 'no-run';

interface RunState {
  generation: number;
  pending: boolean;
  document: ClashRunDocument | null;
  byLegacyKey: Map<string, Array<{ id: string; key: string | null }>> | null;
}

const states = new WeakMap<ClashRunListenerOptions, RunState>();

function stateOf(options: ClashRunListenerOptions): RunState {
  let state = states.get(options);
  if (!state) { state = { generation: 0, pending: false, document: null, byLegacyKey: null }; states.set(options, state); }
  return state;
}

/** A run starts for these options: the remembered document is cleared now. Returns the run's token. */
export function runStarted(options: ClashRunListenerOptions): number {
  const state = stateOf(options);
  state.generation += 1;
  state.pending = true;
  state.document = null;
  state.byLegacyKey = null;
  return state.generation;
}

/**
 * The run with `token` delivered its document (`null`: it could not be built
 * or loaded). Ignored unless that run is still the latest one started.
 */
export function runDelivered(options: ClashRunListenerOptions, token: number, document: ClashRunDocument | null): void {
  const state = stateOf(options);
  if (state.generation !== token) return;
  state.pending = false;
  state.document = document;
  state.byLegacyKey = null;
}

/** The findings and run a decision on `legacyKey` is attributed to, copied for the listener. */
export function attributeDecision(options: ClashRunListenerOptions, legacyKey: string): {
  attribution: ClashDecisionAttribution;
  findings: Array<{ id: string; key: string | null }>;
  run: { runId: string | null; createdAt: string } | null;
} {
  const state = stateOf(options);
  if (!state.document) return { attribution: state.pending ? 'run-pending' : 'no-run', findings: [], run: null };
  if (!state.byLegacyKey) {
    // Indexed once per document, on the first decision against it.
    state.byLegacyKey = new Map();
    for (const finding of state.document.findings) {
      const list = state.byLegacyKey.get(finding.legacyKey);
      const item = { id: finding.id, key: finding.key };
      if (list) list.push(item); else state.byLegacyKey.set(finding.legacyKey, [item]);
    }
  }
  return {
    attribution: 'run',
    // Copied item by item: a listener that edits its event must not change what later decisions report.
    findings: (state.byLegacyKey.get(legacyKey) ?? []).map((finding) => ({ ...finding })),
    run: { runId: state.document.runId, createdAt: state.document.createdAt },
  };
}
