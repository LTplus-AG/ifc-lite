/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { authenticateControl, signWebhook, timingSafeEqual, verifyWebhookSignature } from '../../src/runtime/auth.js';
import type { Env, WebhookNote } from '../../src/runtime/cf.js';
import { parseControl } from '../../src/runtime/control.js';
import { statusBody } from '../../src/runtime/status-page.js';
import worker, { MAX_CONTROL_BYTES, MAX_WEBHOOK_BYTES, handleWebhook, noteOf } from '../../src/runtime/worker.js';
import { MemoryQueue } from './doubles.js';

const SECRET = 'webhook-secret-for-tests';
const enc = new TextEncoder();

function rig(over: Partial<Env> = {}) {
  const queue = new MemoryQueue<WebhookNote>();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const env: Env = {
    QUEUE_DO: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (url: string, init?: RequestInit) => {
          calls.push({ url, init });
          return new Response(url.endsWith('/status') || url.includes('/status?') ? JSON.stringify({ grokManagerEnabled: false }) : null, { status: 200 });
        },
      }),
    },
    WEBHOOK_QUEUE: queue,
    GITHUB_REPOSITORY: 'acme/widgets',
    GITHUB_APP_ID: '1',
    GITHUB_INSTALLATION_ID: '2',
    GITHUB_WEBHOOK_SECRET: SECRET,
    ...over,
  };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  return { env, ctx, queue, calls, waits };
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

describe('/webhook', () => {
  const payload = JSON.stringify({ action: 'labeled', pull_request: { number: 42 }, sender: { login: 'x' } });

  it('accepts a correctly signed delivery: queues a pointer and pokes the queue object', async () => {
    const r = rig();
    const res = await worker.fetch(await delivery(payload), r.env, r.ctx);
    expect(res.status).toBe(202);
    expect(r.queue.sent).toHaveLength(1);
    expect(r.queue.sent[0]).toMatchObject({ delivery: 'd-1', event: 'pull_request', action: 'labeled', pr: 42 });
    expect(JSON.stringify(r.queue.sent[0])).not.toContain('sender');
    await Promise.all(r.waits);
    expect(r.calls.map((c) => c.url)).toEqual(['https://queue/poke']);
  });

  it('rejects a bad, missing or malformed signature with 401 and queues nothing', async () => {
    const r = rig();
    const tampered = await delivery(payload, await signWebhook(SECRET, enc.encode(`${payload} `)));
    expect((await worker.fetch(tampered, r.env, r.ctx)).status).toBe(401);
    expect((await worker.fetch(await delivery(payload, 'sha256=zz'), r.env, r.ctx)).status).toBe(401);
    expect((await worker.fetch(await delivery(payload, 'sha1=abcd'), r.env, r.ctx)).status).toBe(401);
    const wrongKey = await delivery(payload, await signWebhook('other-secret', enc.encode(payload)));
    expect((await worker.fetch(wrongKey, r.env, r.ctx)).status).toBe(401);
    expect(r.queue.sent).toHaveLength(0);
    expect(r.calls).toHaveLength(0);
  });

  it('fails closed without a configured secret', async () => {
    const r = rig({ GITHUB_WEBHOOK_SECRET: undefined });
    expect((await worker.fetch(await delivery(payload), r.env, r.ctx)).status).toBe(503);
  });

  it('answers ping without queuing and refuses GET', async () => {
    const r = rig();
    expect((await worker.fetch(await delivery('{"zen":"x"}', undefined, 'ping'), r.env, r.ctx)).status).toBe(200);
    expect(r.queue.sent).toHaveLength(0);
    expect((await worker.fetch(new Request('https://bot.example/webhook'), r.env, r.ctx)).status).toBe(405);
  });

  it('refuses an oversized delivery without Content-Length while streaming it, before checking the signature', async () => {
    const r = rig();
    const max = 1024;
    const { stream, pulled } = finite(64, 256);
    const req = new Request('https://bot.example/webhook', { method: 'POST', headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': 'sha256=00' }, body: stream, duplex: 'half' } as RequestInit);
    expect(req.headers.get('content-length')).toBeNull();
    expect((await handleWebhook(req, r.env, r.ctx, 0, max)).status).toBe(413);
    // Read just past the limit, then cancelled: never buffered whole.
    expect(pulled()).toBeLessThanOrEqual(max / 256 + 2);
    expect(r.queue.sent).toHaveLength(0);
    expect(MAX_WEBHOOK_BYTES).toBe(25 * 1024 * 1024);
  });

  it('reduces issue_comment deliveries to the issue number', () => {
    const note = noteOf('issue_comment', 'd', enc.encode(JSON.stringify({ action: 'created', issue: { number: 7 }, comment: { body: '/queue hold' } })), 5);
    expect(note).toEqual({ delivery: 'd', event: 'issue_comment', action: 'created', pr: 7, receivedAt: 5 });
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

  it('the queue consumer pokes once per batch and acks every message', async () => {
    const r = rig();
    const acked: number[] = [];
    const messages = [1, 2, 3].map((i) => ({ body: { delivery: String(i), event: 'push', action: null, pr: null, receivedAt: i }, ack: () => void acked.push(i) }));
    await worker.queue({ messages }, r.env);
    expect(r.calls).toHaveLength(1);
    expect(acked).toEqual([1, 2, 3]);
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
