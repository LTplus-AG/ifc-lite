/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loader for the hand-labelled failure fixtures in `fixtures/`. Each file is
 * one failed job of a real `Test` run on a `mergify/merge-queue/*` head of
 * LTplus-AG/ifc-lite, 2026-11-24..2026-12-01, with a scrubbed log excerpt.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FailureClass } from '../../src/core/classify.js';
import type { JobState } from '../../src/core/world.js';

/**
 * Hand label. `pipeline-false-positive` marks a failure that is `pr`-class by
 * job and step but was caused by the pipeline (a gate reading the wrong base,
 * a gate replaying a cancelled verdict). It is not a classifier output.
 */
export type Label = FailureClass | 'pipeline-false-positive';

export interface FailureFixture {
  /** GitHub job id. */
  id: string;
  runId: number;
  date: string;
  /** The PR under test in the queue run (`merge queue: checking #N`). */
  queuePr: number | null;
  job: string;
  failedStep: string;
  conclusion: 'failure' | 'cancelled' | 'timed_out';
  /** Last lines of the failed step's log, scrubbed. */
  logExcerpt: string;
  /** The run's aggregate gate job (`Gate on dependencies`), when it also failed. */
  aggregate: { job: string; failedStep: string } | null;
  label: Label;
  reason: string;
  evidence: string;
  /**
   * What the classifier must say today when that differs from the label's
   * class because the pipeline was fixed since (the label stays what happened).
   */
  expectNow?: { class: FailureClass; since: string; why: string };
}

export const LABELS: readonly Label[] = ['pr', 'flake-suspect', 'infra', 'unknown', 'pipeline-false-positive'];

/** What the classifier is expected to say for a fixture: `expectNow` when set, else its label's class. */
export function expectedOf(f: FailureFixture): FailureClass {
  return f.expectNow?.class ?? expectedClass(f.label);
}

/** What the classifier is expected to say for each label. */
export function expectedClass(label: Label): FailureClass {
  // A pipeline false positive must never eject the PR: it counts as infra, so the
  // breaker pauses and pages instead of blaming the PR (see the PR description).
  return label === 'pipeline-false-positive' ? 'infra' : label;
}

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function loadFixtures(): FailureFixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as FailureFixture);
}

export function toJob(f: FailureFixture): JobState {
  return {
    name: f.job,
    status: 'completed',
    conclusion: f.conclusion,
    failedStep: f.failedStep,
    logExcerpt: f.logExcerpt,
    url: `https://github.com/LTplus-AG/ifc-lite/actions/runs/${f.runId}/job/${f.id}`,
  };
}

export function aggregateJob(f: FailureFixture): JobState | null {
  return f.aggregate ? { name: f.aggregate.job, status: 'completed', conclusion: 'failure', failedStep: f.aggregate.failedStep } : null;
}
