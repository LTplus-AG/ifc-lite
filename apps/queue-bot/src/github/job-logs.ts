/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Log excerpts for failed queue jobs, the input `classify()` matches its
 * signatures against.
 *
 * The excerpt is a window around the FIRST failure marker in the log
 * (`not ok`, `FAIL`, `Error:`, `##[error]`, a Rust panic, a compiler
 * error), not the plain tail: in turbo-wrapped jobs the last lines are the
 * summary and the exit, and the failing assertion sits far above them. With
 * no marker the tail is used. Lines lose GitHub's timestamp prefix and are
 * clipped, so an excerpt stays under ~8 KB.
 */

import type { GitHubClient } from './client.js';

export const EXCERPT_LINES = 40;
/** Lines kept before the first marker, for context. */
const LEAD = 10;
const MAX_LINE = 300;

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

export const FAILURE_MARKERS: readonly RegExp[] = [
  /^not ok\b/,
  /(^|\s)FAIL(\s|$)/,
  /\bError:/,
  /##\[error\]/,
  /panicked at/,
  /^error(\[E\d+\])?:/,
];

function clean(line: string): string {
  const s = line.replace(TIMESTAMP, '').replace(/\r$/, '');
  return s.length > MAX_LINE ? `${s.slice(0, MAX_LINE - 1)}…` : s;
}

export function excerptAroundFirstFailure(log: string, lines = EXCERPT_LINES): string {
  const all = log.split('\n').map(clean);
  while (all.length > 0 && all[all.length - 1] === '') all.pop();
  const first = all.findIndex((l) => FAILURE_MARKERS.some((m) => m.test(l)));
  if (first < 0) return all.slice(-lines).join('\n');
  const start = Math.max(0, first - LEAD);
  return all.slice(start, start + lines).join('\n');
}

/**
 * Downloads one job's log (GitHub answers with a redirect to signed storage,
 * which `fetch` follows) and returns its excerpt. Any failure gives
 * `undefined`: classification then works from the job and step names only.
 */
export async function readJobExcerpt(client: GitHubClient, api: string, jobId: number): Promise<string | undefined> {
  try {
    const res = await client.get<unknown>(`${api}/actions/jobs/${jobId}/logs`, { cache: false, accept: 'text/plain' });
    return typeof res.data === 'string' ? excerptAroundFirstFailure(res.data) : undefined;
  } catch {
    return undefined;
  }
}
