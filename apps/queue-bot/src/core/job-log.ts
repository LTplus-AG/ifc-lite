/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Where a job-log download failed (`github/job-logs.ts`), or `not-read` when the tick's excerpt allowance ran out. */
export type LogStage = 'logs-request' | 'redirect' | 'blob-fetch' | 'parse' | 'not-read';

/** What the reader learned from a failed job's log. Part of `JobState`. */
export interface JobLogFields {
  /** Window around the first failure marker plus the log's last lines, for classification. Bounded by the reader. */
  logExcerpt?: string;
  /** The log's first failure-marker line (trimmed, scrubbed), audited in `ci_runs.jobs_json`. */
  logMarker?: string;
  /**
   * Why a failed job has no excerpt: the download stage and its HTTP status.
   * `classify()` then never blames the PR on the catch-all rule.
   */
  logError?: { stage: LogStage; status: number | null; detail?: string };
}
