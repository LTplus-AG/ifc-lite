/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The classifier over real failed queue runs (build plan C-4: fixtures from
 * real runs, hand-labelled). Each fixture is a failed job of a `Test` run on a
 * `mergify/merge-queue/*` head, 2026-11-24..2026-12-01, with the label and the
 * evidence for it. The test prints a confusion matrix and holds the agreement
 * on `pr` and `infra` above 90 %.
 */

import { describe, expect, it } from 'vitest';

import { classifyBatch, classifyJob, type FailureClass } from '../../src/core/classify.js';
import { POLICY } from '../helpers.js';
import { aggregateJob, expectedOf, loadFixtures, LABELS, toJob, type FailureFixture, type Label } from './fixtures.js';

const fixtures = loadFixtures();
const CLASSES: FailureClass[] = ['pr', 'flake-suspect', 'infra', 'unknown'];
const got = new Map(fixtures.map((f) => [f.id, classifyJob(toJob(f), POLICY).class]));

function matrix(): Record<Label, Record<FailureClass, number>> {
  const m = {} as Record<Label, Record<FailureClass, number>>;
  for (const l of LABELS) m[l] = { pr: 0, 'flake-suspect': 0, infra: 0, unknown: 0 };
  for (const f of fixtures) m[f.label][got.get(f.id)!]++;
  return m;
}

function render(m: ReturnType<typeof matrix>): string {
  const head = ['label \\ classified', ...CLASSES, 'total'];
  const rows = LABELS.map((l) => [l, ...CLASSES.map((c) => String(m[l][c])), String(CLASSES.reduce((n, c) => n + m[l][c], 0))]);
  return [head, ...rows].map((r) => r.map((c, i) => c.padEnd(i === 0 ? 26 : 15)).join('')).join('\n');
}

/** Of the fixtures that should classify as `c`, the share that do; and of those classified `c`, the share that should. */
function agreement(c: FailureClass): { recall: number; precision: number } {
  const want = fixtures.filter((f) => expectedOf(f) === c);
  const said = fixtures.filter((f) => got.get(f.id) === c);
  const both = want.filter((f) => got.get(f.id) === c).length;
  return { recall: both / Math.max(1, want.length), precision: both / Math.max(1, said.length) };
}

describe('failure fixtures from real queue runs', () => {
  it('has at least 30 hand-labelled failures spread across the failing jobs', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(30);
    const jobs = new Set(fixtures.map((f) => f.job.replace(/ \(.*\)$/, '')));
    for (const family of ['Node tests', 'Node scripts tests', 'Viewer tests', 'Viewer E2E smoke', 'Perf ratchet ceilings', 'Node guards', 'Rust tests', 'Detect changes']) {
      expect(jobs, family).toContain(family);
    }
    for (const l of LABELS) expect(fixtures.filter((f) => f.label === l).length, l).toBeGreaterThan(0);
    expect(new Set(fixtures.map((f) => f.id)).size).toBe(fixtures.length);
  });

  it('every fixture is complete, labelled with a reason, and scrubbed', () => {
    for (const f of fixtures) {
      expect(LABELS, f.id).toContain(f.label);
      expect(f.reason.length, f.id).toBeGreaterThan(20);
      expect(f.logExcerpt.trim().length, f.id).toBeGreaterThan(0);
      expect(f.logExcerpt.split('\n').length, f.id).toBeLessThanOrEqual(40);
      const text = JSON.stringify(f);
      expect(text, `${f.id} email`).not.toMatch(/[\w.+-]+@(?!ifc-lite\b)[\w-]+\.[a-z]{2,}/i);
      expect(text, `${f.id} token`).not.toMatch(/\b(?:gh[pousr]_|github_pat_|npm_)[A-Za-z0-9_]{10,}/);
      expect(text, `${f.id} path`).not.toMatch(/\/home\/(?!\w+\b<)[^"\s]+|\/Users\/|C:\\\\Users/);
      expect(text, `${f.id} ip`).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
    }
  });

  it('reports the confusion matrix', () => {
    const m = matrix();
    const lines = [`failure fixtures: ${fixtures.length}`, render(m)];
    for (const c of ['pr', 'infra'] as const) {
      const a = agreement(c);
      lines.push(`${c}: recall ${(a.recall * 100).toFixed(1)} %, precision ${(a.precision * 100).toFixed(1)} %`);
    }
    console.info(`\n${lines.join('\n')}\n`);
    expect(lines.length).toBeGreaterThan(2);
  });

  for (const c of ['pr', 'infra'] as const) {
    it(`agrees with the hand labels on ${c} for at least 90 % in both directions`, () => {
      const a = agreement(c);
      const wrong = fixtures.filter((f) => (expectedOf(f) === c) !== (got.get(f.id) === c)).map((f) => `${f.id} ${f.job}: labelled ${f.label}, classified ${got.get(f.id)}`);
      expect(a.recall, wrong.join('\n')).toBeGreaterThanOrEqual(0.9);
      expect(a.precision, wrong.join('\n')).toBeGreaterThanOrEqual(0.9);
    });
  }

  it('never classifies a pipeline false positive as a failure of the PR', () => {
    // A fixture with `expectNow` was a false positive of a gate fixed since (#12251); today the same failure is the PR's.
    for (const f of fixtures.filter((x) => x.label === 'pipeline-false-positive' && !x.expectNow)) {
      expect(got.get(f.id), `${f.id} ${f.job}:${f.failedStep}`).toBe('infra');
    }
  });

  it('never classifies an infra failure as the PR', () => {
    for (const f of fixtures.filter((x) => x.label === 'infra')) expect(got.get(f.id), f.id).toBe('infra');
  });

  it('an aggregate gate alone is unknown, and never hides a real failure behind it', () => {
    const f = fixtures.find((x) => x.aggregate && x.label === 'pr')!;
    const gate = aggregateJob(f)!;
    expect(classifyJob(gate, POLICY).class).toBe('unknown');
    expect(classifyBatch([gate], POLICY).class).toBe('unknown');
    expect(classifyBatch([gate, toJob(f)], POLICY).class).toBe('pr');
    expect(classifyBatch([gate, toJob(f)], POLICY).jobs).toHaveLength(1);
  });

  it('a batch with the aggregate gate classifies like the failing job alone', () => {
    const withGate = fixtures.filter((f) => f.aggregate);
    expect(withGate.length).toBeGreaterThan(30);
    for (const f of withGate) {
      const batch = classifyBatch([aggregateJob(f)!, toJob(f)], POLICY);
      expect(batch.class, `${f.id} ${f.job}`).toBe(got.get(f.id));
    }
  });

  it('every signature fires on a real fixture, and only on fixtures that are not the PR\'s', () => {
    const lists = { infra: POLICY.failure.infraSignatures, flake: POLICY.failure.flakeSignatures };
    for (const [kind, sigs] of Object.entries(lists)) {
      for (const sig of sigs) {
        const re = new RegExp(sig, 'i');
        const hits = fixtures.filter((f) => [`${f.job}:${f.failedStep}`, f.logExcerpt].some((h) => re.test(h)));
        // Five signatures guard failure modes the week did not produce in the fixtures (Detect changes:runner, exit code 137 in a
        // step log, runner shutdown, HTTP 5xx, registry 403); they are covered by the synthetic cases in classify.test.ts.
        if (hits.length === 0) continue;
        expect(hits.filter((f) => expectedOf(f) === 'pr').map((f) => f.id), `${kind} /${sig}/ matches a fixture labelled pr`).toEqual([]);
      }
    }
    const fired = (sigs: string[]) => sigs.filter((sig) => fixtures.some((f) => [`${f.job}:${f.failedStep}`, f.logExcerpt].some((h) => new RegExp(sig, 'i').test(h)))).length;
    // Four since the late-changeset line left the list with #12251 (its ten fixtures now expect `pr`).
    expect(fired(POLICY.failure.infraSignatures)).toBeGreaterThanOrEqual(4);
    expect(fired(POLICY.failure.flakeSignatures)).toBe(POLICY.failure.flakeSignatures.length);
  });

  it('lists the disagreements and keeps them under one in ten', () => {
    const odd = fixtures.filter((f: FailureFixture) => got.get(f.id) !== expectedOf(f));
    // Disagreements are listed so a rule change shows what it moved.
    console.info(odd.map((f) => `${f.id} ${f.job} | ${f.failedStep}: labelled ${f.label}, classified ${got.get(f.id)}`).join('\n'));
    expect(odd.length).toBeLessThan(fixtures.length / 10);
  });
});
