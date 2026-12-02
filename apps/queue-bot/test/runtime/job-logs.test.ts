/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { EXCERPT_LINES, excerptAroundFirstFailure, readJobExcerpt } from '../../src/github/job-logs.js';
import { API, harness } from '../github/fake-github.js';

const ts = (i: number) => `2026-12-01T10:00:${String(i % 60).padStart(2, '0')}.1234567Z`;

function log(lines: string[]): string {
  return lines.map((l, i) => `${ts(i)} ${l}`).join('\n');
}

describe('excerptAroundFirstFailure', () => {
  it('centres on the first failure marker, not the tail (turbo-wrapped jobs)', () => {
    const lines = [
      ...Array.from({ length: 50 }, (_, i) => `setup ${i}`),
      'not ok 3 - mesh count matches',
      '  expected 12, got 11',
      ...Array.from({ length: 200 }, (_, i) => `later ${i}`),
      ' Tasks:    12 successful, 13 total',
      'ERROR: command finished with error: command exited (1)',
    ];
    const out = excerptAroundFirstFailure(log(lines));
    const kept = out.split('\n');
    expect(kept).toHaveLength(EXCERPT_LINES);
    expect(kept[10]).toBe('not ok 3 - mesh count matches');
    expect(kept[0]).toBe('setup 40');
    expect(out).not.toContain('Tasks:');
    // GitHub's timestamp prefix is gone.
    expect(out).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('recognises the other markers', () => {
    for (const marker of [' FAIL  src/a.test.ts > case', 'Error: boom', '##[error]Process completed with exit code 1.', "thread 'main' panicked at src/lib.rs:1:1", 'error[E0425]: cannot find value']) {
      // 60 lines after the marker: only a marker window, never the tail, still contains it.
      const out = excerptAroundFirstFailure(log(['a', 'b', marker, ...Array.from({ length: 60 }, (_, i) => `after ${i}`)]));
      expect(out.split('\n')[2]).toBe(marker);
    }
  });

  it('falls back to the tail when no marker is present', () => {
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    const kept = excerptAroundFirstFailure(log(lines)).split('\n');
    expect(kept[0]).toBe('line 60');
    expect(kept.at(-1)).toBe('line 99');
  });

  it('clips very long lines', () => {
    const out = excerptAroundFirstFailure(log([`Error: ${'x'.repeat(1000)}`]));
    expect(out.length).toBeLessThanOrEqual(300);
  });
});

describe('readJobExcerpt', () => {
  it('downloads the job log and returns its excerpt; failures give undefined', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 200, body: log(['ok', 'Error: exit code 137', 'done']) });
    gh.on('GET', `${API}/actions/jobs/6/logs`, { status: 410, body: { message: 'Gone' } });
    expect(await readJobExcerpt(client, API, 5)).toContain('Error: exit code 137');
    expect(await readJobExcerpt(client, API, 6)).toBeUndefined();
  });
});
