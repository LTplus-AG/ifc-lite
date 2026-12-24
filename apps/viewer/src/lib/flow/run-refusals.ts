/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The refusal behind each error a run logged (#14911). The engine reports sentences; this keeps what was thrown. */

import type { NodeReport, RunLogEntry, RunResult } from '@ifc-lite/flow';
import type { Refusal } from '@/lib/refusal';

const refusals = new WeakMap<RunLogEntry, Refusal>();

export function rememberRunRefusal(entry: RunLogEntry, refused: Refusal): void { refusals.set(entry, refused); }

/** What to show for a log entry; an error the engine itself wrote stays in its own words. */
export const logRefusal = (entry: RunLogEntry): Refusal => refusals.get(entry) ?? { reason: entry.message };

/** What to show for a failed node: the entry that failed it as a whole, not one of its lanes. */
export function nodeRefusal(run: Pick<RunResult, 'log'> | null, report: Pick<NodeReport, 'nodeId' | 'error'> | undefined): Refusal | undefined {
  if (report?.error === undefined) return undefined;
  const entry = run?.log.find((e) => e.nodeId === report.nodeId && e.laneKey === null && e.level === 'error' && e.message === report.error);
  return entry ? logRefusal(entry) : { reason: report.error };
}
