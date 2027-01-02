/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One small synthetic case per classifier rule. The agreement with hand
 * labels on real failed queue runs is measured in test/classify/.
 */

import { describe, expect, it } from 'vitest';

import { classifyBatch, classifyJob, type FailureClass } from '../src/core/classify.js';
import type { JobState } from '../src/core/world.js';
import { POLICY, job, policy } from './helpers.js';

const cases: { name: string; job: JobState; want: FailureClass; rule?: RegExp }[] = [
  {
    name: 'Detect changes runner failure is infra',
    job: job('Detect changes', 'failure', { failedStep: 'runner' }),
    want: 'infra',
    rule: /Detect changes:runner/,
  },
  { name: 'OOM kill (exit 137) is infra', job: job('Viewer tests (shard 0)', 'failure', { failedStep: 'Run tests', logExcerpt: 'Process completed with exit code 137.' }), want: 'infra' },
  {
    name: 'runner shutdown is infra',
    job: job('Build + WASM + Rust + Node', 'failure', { failedStep: 'Build', logExcerpt: 'The runner has received a shutdown signal.' }),
    want: 'infra',
  },
  { name: 'registry 5xx is infra', job: job('Build + WASM + Rust + Node', 'failure', { failedStep: 'Install', logExcerpt: 'GET https://registry.npmjs.org/x HTTP 502' }), want: 'infra' },
  {
    name: 'registry 403 is infra',
    job: job('Build + WASM + Rust + Node', 'failure', { failedStep: 'Install', logExcerpt: '403 Forbidden - GET https://registry.npmjs.org/x' }),
    want: 'infra',
  },
  { name: 'failure in Set up job is infra', job: job('Rust tests (feature builds)', 'failure', { failedStep: 'Set up job' }), want: 'infra', rule: /setup step/ },
  { name: 'cancelled with no step is infra', job: job('Viewer tests (shard 0)', 'cancelled'), want: 'infra' },
  { name: 'a failing test step is the PR', job: job('Viewer tests (shard 0)', 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'AssertionError: expected 3 to be 4' }), want: 'pr' },
  { name: 'a failing build step is the PR', job: job('Build + WASM + Rust + Node', 'failure', { failedStep: 'Typecheck', logExcerpt: "error TS2322: Type 'string'" }), want: 'pr' },
  { name: 'HTTP 404 in a test log is not infra', job: job('Viewer tests (shard 0)', 'failure', { failedStep: 'Run viewer tests', logExcerpt: 'HTTP 404 Not Found' }), want: 'pr' },
  {
    name: 'a Playwright test interrupted by the shard cap is a flake suspect',
    job: job('Viewer E2E smoke (1/8)', 'failure', { failedStep: 'Run E2E smoke', logExcerpt: '    Test was interrupted.\n\n    Error: page.waitForFunction: Test ended.\n' }),
    want: 'flake-suspect',
  },
  {
    name: 'a Playwright test timeout stays the PR when a later test is interrupted by the shard cap',
    job: job('Viewer E2E smoke (1/8)', 'failure', {
      failedStep: 'Run E2E smoke',
      logExcerpt: '  1) a\n    Test timeout of 30000ms exceeded.\n\n    Error: page.waitForFunction: Test timeout of 30000ms exceeded.\n  2) b\n    Test was interrupted.\n\n    Error: page.goto: Test ended.\n',
    }),
    want: 'pr',
  },
  {
    name: 'a Playwright assertion failure stays the PR when a later test is interrupted by the shard cap',
    job: job('Viewer E2E smoke (1/8)', 'failure', {
      failedStep: 'Run E2E smoke',
      logExcerpt: '  1) a\n    Error: expect(locator).toBeVisible() failed\n  2) b\n    Test was interrupted.\n\n    Error: page.goto: Test ended.\n',
    }),
    want: 'pr',
  },
  { name: 'timed out with no step retries', job: job('Rust tests (feature builds)', 'timed_out'), want: 'flake-suspect' },
  { name: 'timed out inside a step retries', job: job('Rust tests (feature builds)', 'timed_out', { failedStep: 'cargo test' }), want: 'flake-suspect' },
  { name: 'failure with no step is unknown', job: job('Viewer tests (shard 0)', 'failure'), want: 'unknown' },
];

describe('classifyJob', () => {
  for (const c of cases) {
    it(c.name, () => {
      const got = classifyJob(c.job, POLICY);
      expect(got.class).toBe(c.want);
      if (c.rule) expect(got.rule).toMatch(c.rule);
    });
  }

  it('flake signatures from policy mark a flake suspect, but infra wins', () => {
    const p = policy((x) => (x.failure.flakeSignatures = ['ECONNRESET', 'Test timed out in \\d+ms']));
    expect(classifyJob(job('Viewer tests (shard 0)', 'failure', { failedStep: 'Run', logExcerpt: 'read ECONNRESET' }), p).class).toBe('flake-suspect');
    expect(classifyJob(job('Viewer tests (shard 0)', 'failure', { failedStep: 'Run', logExcerpt: 'ECONNRESET then exit code 137' }), p).class).toBe('infra');
  });

  it('setup steps come from policy', () => {
    const p = policy((x) => (x.failure.setupSteps = ['Install toolchain']));
    expect(classifyJob(job('X', 'failure', { failedStep: 'install toolchain' }), p).class).toBe('infra');
    expect(classifyJob(job('X', 'failure', { failedStep: 'Set up job', logExcerpt: 'not ok 1' }), p).class).toBe('pr');
  });

  it('rerun_unclassified_once turns only the catch-all "step failed" into a flake suspect', () => {
    const p = policy((x) => (x.failure.rerunUnclassifiedOnce = true));
    const plain = job('Viewer tests (shard 0)', 'failure', { failedStep: 'Run .sandbox/job.sh', logExcerpt: '##[error]simulated flake' });
    expect(classifyJob(plain, POLICY)).toMatchObject({ class: 'pr' });
    expect(classifyJob(plain, p)).toMatchObject({ class: 'flake-suspect', rule: expect.stringContaining('rerun_unclassified_once') });
    // Signatures still decide first: infra stays infra, and no step stays unknown.
    expect(classifyJob(job('X', 'failure', { failedStep: 'Run', logExcerpt: 'exit code 137' }), p).class).toBe('infra');
    expect(classifyJob(job('X', 'failure'), p).class).toBe('unknown');
    expect(classifyJob(job('X', 'timed_out', { failedStep: 'Run' }), p).class).toBe('flake-suspect');
  });

  it('refuses a job that did not fail', () => {
    expect(() => classifyJob(job('X', 'success'), POLICY)).toThrow(/did not fail/);
    expect(() => classifyJob(job('X', null), POLICY)).toThrow(/did not fail/);
  });
});

describe('classifyJob without a log excerpt', () => {
  const sandbox = policy((x) => (x.failure.rerunUnclassifiedOnce = true));
  const noLog = (over: Partial<JobState> = {}) => job('Build', 'failure', { failedStep: 'Run .sandbox/job.sh', logError: { stage: 'logs-request', status: 415 }, ...over });

  it('is unknown, never the catch-all pr or a rerun_unclassified_once flake suspect', () => {
    expect(classifyJob(noLog(), POLICY)).toEqual({ class: 'unknown', rule: 'no log excerpt (logs-request 415); no job/step signature matched' });
    expect(classifyJob(noLog(), sandbox).class).toBe('unknown');
    expect(classifyJob(job('Build', 'failure', { failedStep: 'Run' }), POLICY).rule).toContain('no log excerpt (not read)');
  });

  it('still lets job/step signatures decide', () => {
    const p = policy((x) => (x.failure.setupSteps = ['Install toolchain']));
    expect(classifyJob(noLog({ failedStep: 'Install toolchain' }), p).class).toBe('infra');
    expect(classifyJob(job('D', 'cancelled'), POLICY).class).toBe('infra');
  });
});

describe('classifyBatch', () => {
  const infra = job('A', 'failure', { failedStep: 'Set up job' });
  const real = job('B', 'failure', { failedStep: 'Run tests', logExcerpt: 'not ok 1 - mesh count' });
  const unknown = job('C', 'failure');

  it('any PR failure makes the batch pr', () => expect(classifyBatch([infra, unknown, real], POLICY).class).toBe('pr'));
  it('unknown beats infra', () => expect(classifyBatch([infra, unknown], POLICY).class).toBe('unknown'));
  it('only all-infra is infra', () => expect(classifyBatch([infra, job('D', 'cancelled')], POLICY).class).toBe('infra'));
  it('keeps per-job results', () => expect(classifyBatch([infra, real], POLICY).jobs.map((j) => j.class)).toEqual(['infra', 'pr']));
  it('refuses an empty list', () => expect(() => classifyBatch([], POLICY)).toThrow());
});
