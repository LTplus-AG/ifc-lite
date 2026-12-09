/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { EXCERPT_LINES, HEAD_BYTES, MAX_READ_BYTES, TAIL_BYTES, TAIL_LINES, excerptAroundFirstFailure, readJobLog, scrub } from '../../src/github/job-logs.js';
import { classifyJob } from '../../src/core/classify.js';
import { POLICY, job } from '../helpers.js';
import { API, harness, TOKEN } from '../github/fake-github.js';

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
    const window = kept.slice(0, EXCERPT_LINES);
    expect(window[10]).toBe('not ok 3 - mesh count matches');
    expect(window[0]).toBe('setup 40');
    expect(window.join('\n')).not.toContain('Tasks:');
    // The runner's own verdict on the last lines follows the window.
    expect(kept[EXCERPT_LINES]).toBe('…');
    expect(kept.slice(EXCERPT_LINES + 1)).toHaveLength(TAIL_LINES);
    expect(kept.at(-1)).toBe('ERROR: command finished with error: command exited (1)');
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

it('keeps an exit-137 verdict that sits below an earlier marker (OOM after test errors)', () => {
  const lines = ['setup', 'Error: ECONNRESET retrying', ...Array.from({ length: 300 }, (_, i) => `test ${i}`), 'Killed', '##[error]Process completed with exit code 137.', 'Cleaning up orphan processes'];
  const out = excerptAroundFirstFailure(log(lines));
  expect(out.split('\n')[1]).toBe('Error: ECONNRESET retrying');
  expect(out).toContain('##[error]Process completed with exit code 137.');
});

it('scrubs tokens, signed-URL signatures and emails', () => {
  // A bearer token that is NOT GitHub-shaped, so only the bearer rule can remove it.
  const BEARER = 'abcDEF123456.opaque-bearer';
  const out = scrub(`curl -H "Authorization: Bearer ${TOKEN}" -H "Authorization: Bearer ${BEARER}" https://x.blob.core.windows.net/a?sv=1&sig=abc%2Fdef&se=2 by dev@example.com`);
  expect(out).not.toContain(TOKEN);
  expect(out).not.toContain(BEARER);
  expect(out).not.toContain('abc%2Fdef');
  expect(out).not.toContain('dev@example.com');
});

describe('scrub email redaction', () => {
  // The plain pattern scrub() used before: quadratic on long runs of
  // local-part characters, kept here as the oracle for what gets redacted.
  const PLAIN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

  it('redacts exactly what the plain email pattern redacts', () => {
    const cases = [
      'by dev@example.com',
      'a@b.cd+e@f.gh adjacent',
      'x.y+z%w-1@sub.example.co.uk, then',
      'no-domain@ and @alone and a@b and a@b.c',
      '<dev@example.com>"quoted@example.org"',
      'mid@dle@example.com',
    ];
    // Deterministic pseudo-random strings over the characters that matter.
    const alphabet = 'ab1._%+-@ .c\t"';
    let seed = 7;
    for (let n = 0; n < 2000; n++) {
      let s = '';
      for (let i = 0; i < 24; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        s += alphabet[seed % alphabet.length];
      }
      cases.push(s);
    }
    for (const c of cases) expect(scrub(c)).toBe(c.replace(PLAIN, '<email>'));
  });

  it('stays linear on a long line with no email (base64, minified output)', () => {
    // 256 KB in one run: the plain pattern needs tens of seconds here, so a
    // regression trips the test timeout; the linear form takes well under 1 ms.
    const line = `blob ${'A'.repeat(256 * 1024)} end dev@example.com`;
    expect(scrub(line)).toBe(`blob ${'A'.repeat(256 * 1024)} end <email>`);
  });
});

const BLOB = 'https://results.blob.example.test/logs/job-5.txt?sv=1&sig=SIGNED';
const LOG_137 = log(['Run .sandbox/job.sh', 'simulated oom', '##[error]Process completed with exit code 137.', 'Cleaning up orphan processes']);

describe('readJobLog', () => {
  it.each([
    ['Viewer E2E smoke (1/8)', '##[error]Process completed with exit code 137.', 'infra'],
    ['Node scripts tests (shard 2/2)', "  error: 'Command failed: git status --porcelain'", 'flake-suspect'],
  ])('classifies %s using a diagnostic between the excerpt window and the tail', async (name, diagnostic, expectedClass) => {
    const { gh, client } = harness();
    const lines = [
      'Error: first marker',
      ...Array<string>(EXCERPT_LINES + TAIL_LINES).fill('test output'),
      diagnostic,
      '##[error]Process completed with exit code 1.',
      ...Array<string>(TAIL_LINES).fill('retry and cleanup output'),
    ];
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 200, body: log(lines) });
    const result = await readJobLog(client, API, 5);
    if (!result.ok) throw new Error(result.detail);
    expect(result.excerpt.split('\n')).toContain(diagnostic);
    expect(classifyJob(job(name, 'failure', { failedStep: 'Run tests', logExcerpt: result.excerpt }), POLICY).class).toBe(expectedClass);
  });

  it('takes the 302 by hand and fetches the signed blob without credentials or GitHub headers', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', { status: 200, body: LOG_137 });
    const r = await readJobLog(client, API, 5);
    expect(r).toMatchObject({ ok: true, marker: '##[error]Process completed with exit code 137.', truncated: false });
    expect(r.ok && r.excerpt).toContain('exit code 137');
    const [api] = gh.calls('GET', `${API}/actions/jobs/5/logs`);
    expect(api.headers.accept).toBe('application/vnd.github+json');
    expect(api.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const [blob] = gh.calls('GET', '/logs/job-5.txt');
    expect(blob.url).toBe(BLOB);
    expect(blob.headers.authorization).toBeUndefined();
    expect(blob.headers.accept).toBeUndefined();
    expect(blob.headers['x-github-api-version']).toBeUndefined();
  });

  it('asks for the redirect by hand (redirect: manual), never letting fetch carry the token across', async () => {
    const seen: RequestInit[] = [];
    const { gh } = harness();
    const { client: c2 } = harness({
      fetch: async (input, init) => {
        seen.push(init ?? {});
        return gh.fetch(input, init);
      },
    });
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', { status: 200, body: LOG_137 });
    await readJobLog(c2, API, 5);
    expect(seen[0].redirect).toBe('manual');
  });

  it('reads a direct 200 body too', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 200, body: LOG_137 });
    const r = await readJobLog(client, API, 5);
    expect(r.ok && r.excerpt).toContain('exit code 137');
  });

  it('reports a refused blob download with its stage and status', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', { status: 403, body: '<Error><Code>AuthenticationFailed</Code></Error>' });
    expect(await readJobLog(client, API, 5)).toMatchObject({ ok: false, stage: 'blob-fetch', status: 403 });
  });

  it('reports a redirect with no Location', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302 });
    expect(await readJobLog(client, API, 5)).toMatchObject({ ok: false, stage: 'redirect', status: 302 });
  });

  it('reports a missing (404) or expired (410) log and the 415 an Accept header GitHub refuses gets', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/actions/jobs/6/logs`, { status: 404, body: { message: 'Not Found' } });
    gh.on('GET', `${API}/actions/jobs/7/logs`, { status: 410, body: { message: 'Gone' } });
    gh.on('GET', `${API}/actions/jobs/8/logs`, { status: 415, body: { message: "Unsupported 'Accept' header: 'text/plain'." } });
    expect(await readJobLog(client, API, 6)).toMatchObject({ ok: false, stage: 'logs-request', status: 404 });
    expect(await readJobLog(client, API, 7)).toMatchObject({ ok: false, stage: 'logs-request', status: 410 });
    expect(await readJobLog(client, API, 8)).toMatchObject({ ok: false, stage: 'logs-request', status: 415, detail: expect.stringContaining('Accept') });
  });

  it('cuts an oversized log off and reads its real end with a Range request', async () => {
    const { gh, client } = harness();
    const filler = `${'x'.repeat(1023)}\n`;
    const big = `Error: first failure\n${filler.repeat(Math.ceil(MAX_READ_BYTES / 1024) + 64)}`;
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', (req) =>
      req.headers.range ? { status: 206, body: `${filler}${filler}##[error]Process completed with exit code 137.\n` } : { status: 200, body: big },
    );
    const r = await readJobLog(client, API, 5);
    expect(r).toMatchObject({ ok: true, truncated: true, marker: 'Error: first failure' });
    expect(r.ok && r.excerpt).toContain('exit code 137');
    const [, ranged] = gh.calls('GET', '/logs/job-5.txt');
    expect(ranged.headers.range).toMatch(/^bytes=-\d+$/);
    expect(ranged.headers.authorization).toBeUndefined();
  });

  const VERDICT = '##[error]Process completed with exit code 137.';

  it('keeps the first tail line when the kept tail starts on a line boundary (streamed)', async () => {
    const { gh, client } = harness();
    // The head ends exactly on a newline, and the verdict is the first line after it.
    const body = `${`${'a'.repeat(1023)}\n`.repeat(HEAD_BYTES / 1024)}${VERDICT}\nCleaning up orphan processes\n`;
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 200, body });
    const r = await readJobLog(client, API, 5);
    expect(r).toMatchObject({ ok: true, truncated: true, marker: VERDICT });
  });

  it('keeps the first tail line when the ranged end starts on a line boundary', async () => {
    const { gh, client } = harness();
    const filler = `${'x'.repeat(1023)}\n`;
    // The last TAIL_BYTES begin with the verdict; single-byte ASCII keeps the
    // byte offsets exact.
    const end = `${VERDICT}\n${'#'.repeat(TAIL_BYTES - VERDICT.length - 2)}\n`;
    const big = `Error: first failure\n${filler.repeat(Math.ceil(MAX_READ_BYTES / 1024) + 64)}${end}`;
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', (req) => {
      const n = /^bytes=-(\d+)$/.exec(String(req.headers.range ?? ''));
      return n ? { status: 206, body: big.slice(-Number(n[1])) } : { status: 200, body: big };
    });
    const r = await readJobLog(client, API, 5);
    expect(gh.calls('GET', '/logs/job-5.txt').map((req) => req.headers.range))
      .toEqual([undefined, `bytes=-${TAIL_BYTES + 1}`]);
    expect(r.ok && r.excerpt).toContain(VERDICT);
  });

  it('a log past the read cap whose end cannot be read is a read failure, not an excerpt', async () => {
    const { gh, client } = harness();
    const filler = `${'x'.repeat(1023)}\n`;
    const big = `Run tests\n##[error]Process completed with exit code 1.\n${filler.repeat(Math.ceil(MAX_READ_BYTES / 1024) + 64)}`;
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', (req) => (req.headers.range ? { status: 403, body: 'AuthorizationFailure' } : { status: 200, body: big }));
    expect(await readJobLog(client, API, 5)).toMatchObject({ ok: false, stage: 'blob-fetch', status: 403 });
  });

  it('captures a failure marker in the skipped middle past HEAD_BYTES and before TAIL_BYTES', async () => {
    const { gh, client } = harness();
    const headPad = `${'p'.repeat(1023)}\n`.repeat(Math.ceil(HEAD_BYTES / 1024) + 16);
    const middleFailure = [
      "thread 'result_cache::store_tests::a_lock_held_for_a_moment_does_not_skip_publication' panicked at rust/processing/src/result_cache/store_tests.rs:329:5:",
      'not published: SkippedConcurrentWriter',
    ].join('\n');
    const tailPad = `${'q'.repeat(1023)}\n`.repeat(Math.ceil(TAIL_BYTES / 1024) + 16);
    const tailEnd = [
      'FAIL [ 0.020s] ifc-lite-processing result_cache::store_tests::a_lock_held_for_a_moment_does_not_skip_publication',
      '##[error]Process completed with exit code 100.',
    ].join('\n');
    const body = log([headPad.trimEnd(), middleFailure, tailPad.trimEnd(), tailEnd]);
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', { status: 200, body });

    const r = await readJobLog(client, API, 5);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.truncated).toBe(true);
      expect(r.marker).toContain('panicked at');
      expect(r.excerpt).toContain('not published: SkippedConcurrentWriter');
      expect(r.excerpt).toContain('Process completed with exit code 100.');
    }
  });

  it('captures a failure marker between HEAD_BYTES and MAX_READ_BYTES alongside a ranged tail', async () => {
    const { gh, client } = harness();
    const headLines = `${'p'.repeat(1023)}\n`.repeat(Math.ceil(HEAD_BYTES / 1024) + 16);
    const tailLines = `${'q'.repeat(1023)}\n`.repeat(Math.ceil(MAX_READ_BYTES / 1024) + 64);
    const big = `${headLines}Error: mid-stream flake\n${tailLines}${VERDICT}\n`;
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', (req) => {
      const n = /^bytes=-(\d+)$/.exec(String(req.headers.range ?? ''));
      return n ? { status: 206, body: big.slice(-Number(n[1])) } : { status: 200, body: big };
    });

    const r = await readJobLog(client, API, 5);
    expect(r).toMatchObject({ ok: true, truncated: true, marker: 'Error: mid-stream flake' });
    expect(r.ok && r.excerpt).toContain('Error: mid-stream flake');
    expect(r.ok && r.excerpt).toContain('exit code 137');
  });

  it('omits overlapping tail lines and ellipsis when the mid-log window reaches or nears EOF', async () => {
    const { gh, client } = harness();
    const headPad = `${'p'.repeat(1023)}\n`.repeat(Math.ceil(HEAD_BYTES / 1024) + 16);
    const tailPad = `${'q'.repeat(1023)}\n`.repeat(Math.ceil(TAIL_BYTES / 1024) + 16);
    const nearEndBody = `${headPad}${tailPad}before-1\n##[error]boom\nafter-1\nafter-final\n`;
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    gh.on('GET', '/logs/job-5.txt', { status: 200, body: nearEndBody });

    const r1 = await readJobLog(client, API, 5);
    expect(r1).toMatchObject({ ok: true, truncated: true, marker: '##[error]boom' });
    if (r1.ok) {
      expect(r1.excerpt.split('\n')).not.toContain('…');
      expect(r1.excerpt.split('\n').filter((l) => l === 'after-final')).toHaveLength(1);
    }

    const { gh: gh2, client: c2 } = harness();
    const afterWindowCount = 5;
    const windowLines = Array.from({ length: EXCERPT_LINES - 10 }, (_, i) => (i === 0 ? '##[error]boom' : `win-${i}`)).join('\n');
    const tailExtra = Array.from({ length: afterWindowCount }, (_, i) => `tail-only-${i}`).join('\n');
    gh2.on('GET', `${API}/actions/jobs/6/logs`, { status: 302, headers: { location: BLOB } });
    gh2.on('GET', '/logs/job-5.txt', { status: 200, body: `${headPad}${tailPad}${windowLines}\n${tailExtra}\n` });

    const r2 = await readJobLog(c2, API, 6);
    expect(r2).toMatchObject({ ok: true, truncated: true, marker: '##[error]boom' });
    if (r2.ok) {
      expect(r2.excerpt.split('\n')).not.toContain('…');
      for (let i = 0; i < afterWindowCount; i++) {
        expect(r2.excerpt.split('\n').filter((l) => l === `tail-only-${i}`)).toHaveLength(1);
      }
    }
  });

  it('does not classify a partial line at MAX_READ_BYTES cancellation as EOF', async () => {
    const enc = new TextEncoder();
    const padChunk = enc.encode(`${'p'.repeat(1023)}\n`.repeat(1024)); // 1 MiB
    const chunks = Math.floor(MAX_READ_BYTES / padChunk.byteLength);
    // Crossing chunk exceeds MAX_READ_BYTES and ends mid-word "FAIL" (actually "FAILURE ...").
    const crossing = enc.encode(`${'p'.repeat(1023)}\nFAIL`);
    const rest = enc.encode(`URE note: false alarm\n${VERDICT}\n`);
    const streamResponse = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (let i = 0; i < chunks; i++) ctrl.enqueue(padChunk);
        ctrl.enqueue(crossing);
        ctrl.enqueue(rest);
        ctrl.close();
      },
    });
    const rangedEnd = `${'x'.repeat(1024)}\n${VERDICT}\n`;

    const { gh } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    const h = harness({
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (new URL(url).pathname === '/logs/job-5.txt') {
          const range = new Headers(init?.headers).get('range');
          return new Response(range ? rangedEnd : streamResponse, { status: range ? 206 : 200 });
        }
        return gh.fetch(input, init);
      },
    });
    const r = await readJobLog(h.client, API, 5);
    expect(r).toMatchObject({ ok: true, truncated: true, marker: VERDICT });
    expect(r.ok && r.excerpt).not.toContain('\nFAIL\n');
  });

  it('assembles failure markers and scrubs secrets split across streamed chunk boundaries', async () => {
    const enc = new TextEncoder();
    const headPad = enc.encode(`${'p'.repeat(1023)}\n`.repeat(Math.ceil(HEAD_BYTES / 1024) + 16));
    const tailPad = enc.encode(`${'q'.repeat(1023)}\n`.repeat(Math.ceil(TAIL_BYTES / 1024) + 16));
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(headPad);
        ctrl.enqueue(enc.encode("thread 'main' panic"));
        ctrl.enqueue(enc.encode('ked at rust/src/lib.rs:1 by dev@exam'));
        ctrl.enqueue(enc.encode('ple.com using Bearer abcDEF123456.opaque-bearer\n'));
        ctrl.enqueue(tailPad);
        ctrl.close();
      },
    });
    const { gh } = harness();
    gh.on('GET', `${API}/actions/jobs/5/logs`, { status: 302, headers: { location: BLOB } });
    const h = harness({
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (new URL(url).pathname === '/logs/job-5.txt') {
          return new Response(stream, { status: 200 });
        }
        return gh.fetch(input, init);
      },
    });

    const r = await readJobLog(h.client, API, 5);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.truncated).toBe(true);
      expect(r.marker).toContain('panicked at rust/src/lib.rs:1');
      expect(r.marker).toContain('<email>');
      expect(r.marker).not.toContain('dev@example.com');
      expect(r.marker).not.toContain('opaque-bearer');
    }
  });
});
