/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import {
  ACTIVE_FIX_WINDOW_MS,
  DAY_MS,
  evaluateBudgets,
  grokRetryAllowed,
  parseGrokTrailers,
} from '../src/core/budgets.js';
import { emptyGrokMemory, type GrokCommit, type GrokMemory } from '../src/core/world.js';
import { POLICY, T0, policy, pr } from './helpers.js';

const HOUR = 60 * 60_000;

/** `n` Grok commits, one every `gapMs`, the newest `ageMs` before T0. */
function commits(n: number, opts: { ageMs?: number; gapMs?: number; run?: (i: number) => string; finding?: string | null } = {}): GrokCommit[] {
  const { ageMs = 0, gapMs = 10 * 60_000, run = (i) => `run-${i}`, finding = null } = opts;
  return Array.from({ length: n }, (_, i) => ({
    sha: `c${i}`.padEnd(40, '0'),
    at: T0 - ageMs - i * gapMs,
    grokRun: run(i),
    finding,
  }));
}

function breaches(prs: ReturnType<typeof pr>[], grok: GrokMemory = emptyGrokMemory(), p = POLICY) {
  return evaluateBudgets(prs, p, grok, T0);
}

describe('parseGrokTrailers', () => {
  it('reads both trailers, case-insensitively', () => {
    expect(parseGrokTrailers('fix: thing\n\nGrok-Bot-Run: r-1\ngrok-bot-finding: ci:Node tests (shard 4/4)\n')).toEqual({
      grokRun: 'r-1',
      finding: 'ci:Node tests (shard 4/4)',
    });
  });

  it('a Louis-authored commit without the trailer has none', () => {
    expect(parseGrokTrailers('fix: thing\n\nCo-Authored-By: someone')).toEqual({ grokRun: null, finding: null });
  });

  it('a trailer mentioned mid-line does not count', () => {
    expect(parseGrokTrailers('docs: explain the Grok-Bot-Run: trailer').grokRun).toBeNull();
  });
});

describe('max_pushes_per_pr_per_day (5)', () => {
  it('five Grok commits in a day are fine', () => {
    expect(breaches([pr(1, { grokCommits: commits(5) })]).size).toBe(0);
  });

  it('the sixth Grok commit of the day puts the PR over budget', () => {
    const b = breaches([pr(1, { grokCommits: commits(6) })]).get(1);
    expect(b).toMatchObject({ rule: 'pushes_per_day' });
    expect(b?.reason).toMatch(/6 Grok Bot commits in the last 24 h \(limit 5\)/);
  });

  it('commits older than 24 h fall out of the window', () => {
    const old = commits(4, { ageMs: DAY_MS + HOUR });
    expect(breaches([pr(1, { grokCommits: [...commits(5), ...old] })]).size).toBe(0);
  });

  it('a PR without grokCommits (not read yet) is never over budget', () => {
    expect(breaches([pr(1)]).size).toBe(0);
  });

  it('commits up to a maintainer release (ack) do not count', () => {
    const grok = emptyGrokMemory();
    grok.budgetAcks['1'] = T0 - 30 * 60_000;
    // 6 commits, 10 min apart: only the 3 newer than the ack count.
    expect(breaches([pr(1, { grokCommits: commits(6) })], grok).size).toBe(0);
  });

  it('a limit of 0 holds on the first Grok commit', () => {
    const p = policy((x) => {
      x.grok.maxPushesPerPrPerDay = 0;
    });
    expect(breaches([pr(1, { grokCommits: commits(1) })], emptyGrokMemory(), p).get(1)?.rule).toBe('pushes_per_day');
  });
});

describe('max_attempts_per_finding (2)', () => {
  it('two runs at one finding are fine', () => {
    expect(breaches([pr(1, { grokCommits: commits(2, { finding: 'ci:viewer' }) })]).size).toBe(0);
  });

  it('a third run at the same finding is over budget', () => {
    const b = breaches([pr(1, { grokCommits: commits(3, { finding: 'ci:viewer', gapMs: 2 * HOUR }) })]).get(1);
    expect(b).toMatchObject({ rule: 'attempts_per_finding' });
    expect(b?.reason).toMatch(/3 Grok Bot attempts at finding "ci:viewer" \(limit 2\)/);
  });

  it('several commits from one run are one attempt', () => {
    expect(breaches([pr(1, { grokCommits: commits(4, { run: () => 'run-a', finding: 'ci:viewer' }) })]).size).toBe(0);
  });

  it('different findings are counted separately', () => {
    const c = [...commits(2, { finding: 'a', gapMs: 2 * HOUR }), ...commits(2, { finding: 'b', ageMs: HOUR, run: (i) => `other-${i}`, gapMs: 2 * HOUR })];
    expect(breaches([pr(1, { grokCommits: c })]).size).toBe(0);
  });

  it('commits without a finding trailer never count as attempts', () => {
    expect(breaches([pr(1, { grokCommits: commits(5, { gapMs: 2 * HOUR }) })]).size).toBe(0);
  });
});

describe('max_concurrent_fixes (3)', () => {
  const active = (n: number, startedMinAgo: number) => pr(n, { grokCommits: commits(1, { ageMs: startedMinAgo * 60_000 }) });

  it('three active fixes are fine', () => {
    expect(breaches([active(1, 10), active(2, 20), active(3, 30)]).size).toBe(0);
  });

  it('the fix that started last is held when a fourth starts', () => {
    const b = breaches([active(1, 10), active(2, 20), active(3, 30), active(4, 5)]);
    expect([...b.keys()]).toEqual([4]);
    expect(b.get(4)).toMatchObject({ rule: 'concurrent_fixes' });
  });

  it('ties on start time go to the lower PR number', () => {
    const b = breaches([active(9, 10), active(8, 10), active(7, 10), active(6, 10)]);
    expect([...b.keys()]).toEqual([9]);
  });

  it('a fix with no Grok commit in the last hour is not active', () => {
    const idle = pr(5, { grokCommits: commits(1, { ageMs: ACTIVE_FIX_WINDOW_MS + 1 }) });
    expect(breaches([active(1, 10), active(2, 20), active(3, 30), idle]).size).toBe(0);
  });

  it('a PR already over another budget keeps that reason', () => {
    const busy = pr(4, { grokCommits: commits(6, { gapMs: 60_000 }) });
    const b = breaches([active(1, 10), active(2, 20), active(3, 30), busy]);
    expect(b.get(4)?.rule).toBe('pushes_per_day');
  });
});

describe('grokRetryAllowed', () => {
  it('allows max_attempts_per_finding retries per head, then refuses; a new head starts over', () => {
    const g = emptyGrokMemory();
    expect(grokRetryAllowed(g, 1, 'h1', POLICY)).toBe(true);
    g.retries['1'] = { headSha: 'h1', count: 2 };
    expect(grokRetryAllowed(g, 1, 'h1', POLICY)).toBe(false);
    expect(grokRetryAllowed(g, 1, 'h2', POLICY)).toBe(true);
  });
});
