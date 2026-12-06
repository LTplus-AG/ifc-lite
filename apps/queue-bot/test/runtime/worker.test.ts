/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { authenticateControl, signWebhook, timingSafeEqual, verifyWebhookSignature } from '../../src/runtime/auth.js';
import type { Env } from '../../src/runtime/cf.js';
import { parseControl } from '../../src/runtime/control.js';
import { statusBody } from '../../src/runtime/status-page.js';
import { classifyDelivery, labelSet } from '../../src/runtime/webhook-filter.js';
import worker, { MAX_CONTROL_BYTES, MAX_WEBHOOK_BYTES, PokeGate, handleWebhook } from '../../src/runtime/worker.js';
import { POLICY } from '../helpers.js';
import { RecordingD1 } from './doubles.js';

const SECRET = 'webhook-secret-for-tests';
const enc = new TextEncoder();
const T = 1_800_000_000_000;

function rig(over: Partial<Env> = {}, pokeStatus = 202) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const env: Env = {
    QUEUE_DO: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (url: string, init?: RequestInit) => {
          calls.push({ url, init });
          if (url.endsWith('/poke')) return new Response(null, { status: pokeStatus });
          return new Response(url.endsWith('/status') || url.includes('/status?') ? JSON.stringify({ grokManagerEnabled: false }) : null, { status: 200 });
        },
      }),
    },
    GITHUB_REPOSITORY: 'acme/widgets',
    GITHUB_APP_ID: '1',
    GITHUB_INSTALLATION_ID: '2',
    GITHUB_WEBHOOK_SECRET: SECRET,
    ...over,
  };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  const gate = new PokeGate();
  const send = async (req: Request, now = T) => {
    const res = await handleWebhook(req, env, ctx, now, gate);
    await Promise.all(waits);
    return res;
  };
  const pokes = () => calls.filter((c) => c.url === 'https://queue/poke').length;
  return { env, ctx, calls, waits, gate, send, pokes };
}

async function delivery(body: string, signature?: string, event = 'pull_request') {
  const headers: Record<string, string> = { 'x-github-event': event, 'x-github-delivery': 'd-1', 'content-type': 'application/json' };
  headers['x-hub-signature-256'] = signature ?? (await signWebhook(SECRET, enc.encode(body)));
  return new Request('https://bot.example/webhook', { method: 'POST', headers, body });
}

/**
 * A finite body stream of `chunks` pieces of `size` bytes (kept small: a
 * reverted limit must fail the test, not buffer a huge body); `pulled()`
 * counts the pieces read.
 */
function finite(chunks: number, size: number): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let n = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (n === chunks) return controller.close();
      n++;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return { stream, pulled: () => n };
}

const queued = { number: 42, labels: [{ name: 'queue' }] };
const plain = { number: 43, labels: [{ name: 'bug' }] };

describe('/webhook', () => {
  const payload = JSON.stringify({ action: 'labeled', label: { name: 'queue' }, pull_request: queued, sender: { login: 'x' } });

  it('accepts a correctly signed relevant delivery: 202 and one poke of the queue object, no queue', async () => {
    const r = rig();
    const res = await r.send(await delivery(payload));
    expect(res.status).toBe(202);
    expect(res.headers.get('x-queue-bot')).toBe('poked');
    expect(r.calls.map((c) => c.url)).toEqual(['https://queue/poke']);
  });

  it('the default export routes /webhook through the same path', async () => {
    const r = rig();
    const res = await worker.fetch(await delivery(payload), r.env, r.ctx);
    await Promise.all(r.waits);
    expect(res.status).toBe(202);
  });

  it('rejects a bad, missing or malformed signature with 401 and pokes nothing', async () => {
    const r = rig();
    const tampered = await delivery(payload, await signWebhook(SECRET, enc.encode(`${payload} `)));
    expect((await r.send(tampered)).status).toBe(401);
    expect((await r.send(await delivery(payload, 'sha256=zz'))).status).toBe(401);
    expect((await r.send(await delivery(payload, 'sha1=abcd'))).status).toBe(401);
    const wrongKey = await delivery(payload, await signWebhook('other-secret', enc.encode(payload)));
    expect((await r.send(wrongKey)).status).toBe(401);
    expect(r.calls).toHaveLength(0);
  });

  it('fails closed without a configured secret', async () => {
    const r = rig({ GITHUB_WEBHOOK_SECRET: undefined });
    expect((await r.send(await delivery(payload))).status).toBe(503);
  });

  it('answers ping without poking and refuses GET', async () => {
    const r = rig();
    expect((await r.send(await delivery('{"zen":"x"}', undefined, 'ping'))).status).toBe(200);
    expect(r.calls).toHaveLength(0);
    expect((await worker.fetch(new Request('https://bot.example/webhook'), r.env, r.ctx)).status).toBe(405);
  });

  it('refuses an oversized delivery without Content-Length while streaming it, before checking the signature', async () => {
    const r = rig();
    const max = 1024;
    const { stream, pulled } = finite(64, 256);
    const req = new Request('https://bot.example/webhook', { method: 'POST', headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': 'sha256=00' }, body: stream, duplex: 'half' } as RequestInit);
    expect(req.headers.get('content-length')).toBeNull();
    expect((await handleWebhook(req, r.env, r.ctx, 0, r.gate, max)).status).toBe(413);
    // Read just past the limit, then cancelled: never buffered whole.
    expect(pulled()).toBeLessThanOrEqual(max / 256 + 2);
    expect(r.pokes()).toBe(0);
    expect(MAX_WEBHOOK_BYTES).toBe(25 * 1024 * 1024);
  });

  it('filtered deliveries get a 202 and no poke', async () => {
    const r = rig();
    const cases: Array<[string, unknown]> = [
      ['check_run', { action: 'completed', check_run: { check_suite: { head_branch: 'feature/x' } } }],
      ['check_suite', { action: 'requested', check_suite: { head_branch: 'queue/main/b-0001' } }],
      ['workflow_run', { action: 'in_progress', workflow_run: { head_branch: 'queue/main/b-0001' } }],
      ['workflow_job', { action: 'completed' }],
      ['status', { state: 'success' }],
      ['installation', { action: 'created' }],
      ['pull_request', { action: 'edited', changes: { title: { from: 'a' } }, pull_request: queued }],
      ['pull_request', { action: 'assigned', pull_request: queued }],
      ['pull_request', { action: 'review_requested', pull_request: queued }],
      ['pull_request', { action: 'synchronize', pull_request: plain }],
      ['pull_request', { action: 'labeled', label: { name: 'bug' }, pull_request: plain }],
      ['issue_comment', { action: 'created', issue: { number: 7 }, comment: { body: 'looks good' } }],
      ['issue_comment', { action: 'created', issue: { ...plain, pull_request: {} }, comment: { body: 'nit: please /queue later' } }],
      ['issue_comment', { action: 'deleted', issue: { ...queued, pull_request: {} }, comment: { body: '/queue' } }],
      ['push', { ref: 'refs/heads/feature/x' }],
      ['push', { ref: 'refs/tags/v1.0.0' }],
      ['label', { action: 'created', label: { name: 'bug' } }],
    ];
    for (const [event, body] of cases) {
      const res = await r.send(await delivery(JSON.stringify(body), undefined, event));
      expect(res.status, `${event} ${JSON.stringify(body)}`).toBe(202);
      expect(res.headers.get('x-queue-bot'), `${event} ${JSON.stringify(body)}`).toBe('ignored');
    }
    expect(r.pokes()).toBe(0);
    expect(r.gate.stats.dropped).toBe(cases.length);
  });

  it('a burst of 500 relevant deliveries pokes a handful of times at most', async () => {
    const r = rig();
    const body = JSON.stringify({ action: 'synchronize', pull_request: queued });
    // 500 deliveries over 2 s (a CI-heavy push fans out into many events).
    for (let i = 0; i < 500; i++) expect((await r.send(await delivery(body), T + i * 4)).status).toBe(202);
    expect(r.pokes()).toBeLessThanOrEqual(3);
    expect(r.gate.stats.poked + r.gate.stats.coalesced).toBe(500);
  });

  it('a poke that fails or answers an error still gets a 202, is counted, and writes one telemetry row per minute', async () => {
    const db = new RecordingD1();
    const r = rig({ TELEMETRY_DB: db }, 500);
    const body = JSON.stringify({ action: 'synchronize', pull_request: queued });
    expect((await r.send(await delivery(body), T)).status).toBe(202);
    expect((await r.send(await delivery(body), T + 2_000)).status).toBe(202);
    expect(r.gate.stats.pokeFailed).toBe(2);
    const rows = db.executed.filter((x) => x.sql.includes('webhook:poke-failed'));
    expect(rows).toHaveLength(1);
    expect(rows[0].values).toEqual([T, '1', expect.stringContaining('poke answered 500')]);
    expect((await r.send(await delivery(body), T + 61_000)).status).toBe(202);
    expect(db.executed.filter((x) => x.sql.includes('webhook:poke-failed')).map((x) => x.values[1])).toEqual(['1', '2']);
  });

  it('a Durable Object that throws still gets a 202', async () => {
    const r = rig({ QUEUE_DO: { idFromName: () => 'x', get: () => { throw new Error('object unavailable'); } } });
    const res = await r.send(await delivery(JSON.stringify({ action: 'synchronize', pull_request: queued })));
    expect(res.status).toBe(202);
    expect(r.gate.stats.pokeFailed).toBe(1);
  });
});

describe('webhook filter', () => {
  const keep = (event: string, body: unknown, labels?: string) => classifyDelivery(event, body as Record<string, unknown>, labelSet(labels)).relevant;

  it('keeps what the planner reacts to', () => {
    for (const action of ['opened', 'reopened', 'closed', 'synchronize', 'ready_for_review', 'converted_to_draft', 'labeled', 'unlabeled']) {
      expect(keep('pull_request', { action, pull_request: queued }), action).toBe(true);
    }
    expect(keep('pull_request', { action: 'edited', changes: { base: { ref: { from: 'dev' } } }, pull_request: queued })).toBe(true);
    // Removing the last queue label: the PR carries none any more, the label says it was the queue's.
    expect(keep('pull_request', { action: 'unlabeled', label: { name: 'queue' }, pull_request: plain })).toBe(true);
    expect(keep('pull_request_review_thread', { action: 'resolved', pull_request: queued })).toBe(true);
    expect(keep('pull_request_review', { action: 'submitted', pull_request: queued })).toBe(true);
    expect(keep('issue_comment', { action: 'created', issue: { number: 1 }, comment: { body: '/queue pause' } })).toBe(true);
    expect(keep('issue_comment', { action: 'edited', issue: { number: 1 }, comment: { body: 'Thanks!\n\n  /queue hold' } })).toBe(true);
    expect(keep('issue_comment', { action: 'created', issue: { ...queued, pull_request: {} }, comment: { body: 'any text' } })).toBe(true);
    for (const ref of ['refs/heads/main', 'refs/heads/queue/main/b-0001', 'refs/heads/queue-build/main/b-0001']) expect(keep('push', { ref }), ref).toBe(true);
    expect(keep('push', { ref: 'refs/heads/main-old' })).toBe(false);
    expect(keep('check_suite', { action: 'completed', check_suite: { head_branch: 'queue/main/b-0001' } })).toBe(true);
    expect(keep('check_run', { action: 'completed', check_run: { check_suite: { head_branch: 'queue/main/b-0001' } } })).toBe(true);
    expect(keep('workflow_run', { action: 'completed', workflow_run: { head_branch: 'queue/main/b-0001' } })).toBe(true);
    expect(keep('label', { action: 'edited', label: { name: 'queue:hold' } })).toBe(true);
  });

  it('WEBHOOK_LABELS replaces the default label rule', () => {
    const trial = { number: 5, labels: [{ name: 'mergify-trial' }] };
    expect(keep('pull_request', { action: 'synchronize', pull_request: trial })).toBe(false);
    expect(keep('pull_request', { action: 'synchronize', pull_request: trial }, 'queue, mergify-trial')).toBe(true);
    expect(keep('pull_request', { action: 'synchronize', pull_request: { number: 6, labels: [{ name: 'queue:other' }] } }, 'queue')).toBe(false);
  });

  it("prod's WEBHOOK_LABELS lists exactly the policy's queue labels", () => {
    const toml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wrangler.toml'), 'utf8');
    const prod = toml.slice(toml.indexOf('[env.prod.vars]'));
    const raw = /^WEBHOOK_LABELS = "([^"]*)"/m.exec(prod)?.[1];
    const { queue, hold, hotfix, halt } = POLICY.labels;
    expect(new Set(raw?.split(','))).toEqual(new Set([...queue, hold, hotfix, halt]));
  });

  it('a body that is not JSON is dropped', () => {
    expect(classifyDelivery('pull_request', null, null).relevant).toBe(false);
  });
});

describe('other routes', () => {
  it('serves /healthz without touching the queue object', async () => {
    const r = rig();
    const res = await worker.fetch(new Request('https://bot.example/healthz'), r.env, r.ctx);
    expect(await res.text()).toBe('ok');
    expect(r.calls).toHaveLength(0);
  });

  it('forwards /status (with its query) and /control (with the bearer header)', async () => {
    const r = rig();
    await worker.fetch(new Request('https://bot.example/status?format=json'), r.env, r.ctx);
    await worker.fetch(new Request('https://bot.example/control', { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"command":"status"}' }), r.env, r.ctx);
    expect(r.calls[0].url).toBe('https://queue/status?format=json');
    expect(r.calls[1].url).toBe('https://queue/control');
    expect(new Headers(r.calls[1].init?.headers).get('authorization')).toBe('Bearer t');
    expect((await worker.fetch(new Request('https://bot.example/nope'), r.env, r.ctx)).status).toBe(404);
  });

  it('refuses an oversized /control body before buffering or forwarding it', async () => {
    const r = rig();
    const { stream, pulled } = finite(2 * (MAX_CONTROL_BYTES / 4096), 4096);
    const req = new Request('https://bot.example/control', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    expect((await worker.fetch(req, r.env, r.ctx)).status).toBe(413);
    expect(pulled()).toBeLessThanOrEqual(MAX_CONTROL_BYTES / 4096 + 2);
    expect(r.calls).toHaveLength(0);
    const declared = new Request('https://bot.example/control', { method: 'POST', headers: { 'content-length': String(MAX_CONTROL_BYTES + 1) }, body: 'x'.repeat(MAX_CONTROL_BYTES + 1) });
    expect((await worker.fetch(declared, r.env, r.ctx)).status).toBe(413);
    expect(r.calls).toHaveLength(0);
  });

});

describe('auth', () => {
  it('compares in constant time over equal lengths', () => {
    expect(timingSafeEqual(enc.encode('abc'), enc.encode('abc'))).toBe(true);
    expect(timingSafeEqual(enc.encode('abc'), enc.encode('abd'))).toBe(false);
    expect(timingSafeEqual(enc.encode('abc'), enc.encode('ab'))).toBe(false);
  });

  it('verifies the signature GitHub documents', async () => {
    // GitHub's published example: secret "It's a Secret to Everybody", payload "Hello, World!".
    const sig = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
    expect(await verifyWebhookSignature("It's a Secret to Everybody", enc.encode('Hello, World!'), sig)).toBe(true);
    expect(await verifyWebhookSignature(undefined, enc.encode('Hello, World!'), sig)).toBe(false);
  });

  it('matches control tokens by name, ignoring weak ones', () => {
    const strong = 's'.repeat(32);
    const tokens = `louis:${strong},grok-bot:${'g'.repeat(40)},weak:short`;
    expect(authenticateControl(tokens, `Bearer ${strong}`)).toEqual({ name: 'louis', isGrok: false });
    expect(authenticateControl(tokens, `Bearer ${'g'.repeat(40)}`)).toEqual({ name: 'grok-bot', isGrok: true });
    expect(authenticateControl(tokens, 'Bearer short')).toBeNull();
    expect(authenticateControl(tokens, strong)).toBeNull();
    expect(authenticateControl(undefined, `Bearer ${strong}`)).toBeNull();
  });
});

describe('control parsing', () => {
  it('accepts the §4.4 verbs that do not merge', () => {
    expect(parseControl({ command: 'priority', pr: 3, level: 'hotfix' })).toEqual({ ok: true, command: { verb: 'priority', pr: 3, level: 'hotfix' } });
    expect(parseControl({ command: 'decide', id: 'd-0007', verdict: 'admit' })).toMatchObject({ ok: true });
    expect(parseControl({ command: 'decide', id: 'x', verdict: 'admit' })).toMatchObject({ ok: false, status: 400 });
    expect(parseControl({ command: 'priority', pr: 3, level: 'train' })).toMatchObject({ ok: false });
    expect(parseControl({ command: 'hold', pr: -1 })).toMatchObject({ ok: false });
    expect(parseControl({ command: 'retry', pr: 3 })).toMatchObject({ ok: false, status: 501 });
    expect(parseControl('pause')).toMatchObject({ ok: false });
  });
});

describe('status body', () => {
  const snap = {
    at: 0, ok: true, error: null, requests: 3, switches: { queueEnabled: false, grokKill: 'off' as const }, baseSha: 'a'.repeat(40),
    pause: { manual: null, safety: null }, batches: [], checks: { '5': { status: 'waiting', title: 'Waiting: <b>draft</b>' } }, actions: 1, shadowed: 0, holdLabel: 'queue:hold',
  };

  it('grokManagerEnabled is a boolean the kill-switch script can read with jq', () => {
    const body = statusBody({ snapshot: snap, overrides: { grokHalted: false }, envGrokEnabled: true, configured: true, repo: 'acme/widgets', now: 1000 });
    expect(typeof body.grokManagerEnabled).toBe('boolean');
    expect(body.grokManagerEnabled).toBe(true);
    // `jq -r '.grokManagerEnabled'` on the serialized body prints exactly true/false.
    expect(JSON.parse(JSON.stringify(body)).grokManagerEnabled).toBe(true);
  });

  it('every unknown halts Grok', () => {
    const base = { snapshot: snap, overrides: { grokHalted: false }, envGrokEnabled: true, configured: true, repo: 'r', now: 1000 };
    expect(statusBody({ ...base, snapshot: null }).grokManagerEnabled).toBe(false);
    expect(statusBody({ ...base, snapshot: { ...snap, switches: { queueEnabled: true, grokKill: 'unknown' } } }).grokManagerEnabled).toBe(false);
    expect(statusBody({ ...base, snapshot: { ...snap, ok: false } }).grokManagerEnabled).toBe(false);
    expect(statusBody({ ...base, configured: false }).grokManagerEnabled).toBe(false);
  });
});
