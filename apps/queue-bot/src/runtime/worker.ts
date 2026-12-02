/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker entry (build plan D-6). Routes:
 *
 * - `POST /webhook`: GitHub's only ingress. Verifies `X-Hub-Signature-256`
 *   (HMAC-SHA256 over the raw body, constant-time compare); a bad or missing
 *   signature is 401, a missing secret 503. A verified delivery is reduced to
 *   a pointer (`WebhookNote`: event, action, PR number; never the payload),
 *   sent to the Cloudflare Queue, and the Durable Object is poked. The queue
 *   consumer pokes again, so a dropped poke costs at most one alarm period.
 * - `GET /status`: queue state, JSON by default and HTML for browsers,
 *   including `grokManagerEnabled` for the kill-switch script.
 * - `POST /control`: maintainer CLI, bearer token (checked in the object).
 * - `GET /healthz`: liveness only; touches nothing.
 *
 * Webhooks only make the next tick come sooner. The tick reads GitHub
 * itself, so a forged, lost or replayed delivery cannot change a decision.
 */

import { verifyWebhookSignature } from './auth.js';
import { QUEUE_OBJECT_NAME, type DoStub, type Env, type QueueBatch, type WebhookNote } from './cf.js';

export { QueueDurableObject } from './queue-do.js';

/** GitHub caps deliveries at 25 MB; anything larger is not GitHub. */
export const MAX_WEBHOOK_BYTES = 25 * 1024 * 1024;
/** A `/control` command is a small JSON object; the token is only checked inside the object. */
export const MAX_CONTROL_BYTES = 16 * 1024;

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

function queueObject(env: Env): DoStub {
  return env.QUEUE_DO.get(env.QUEUE_DO.idFromName(QUEUE_OBJECT_NAME) as never);
}

function poke(env: Env): Promise<unknown> {
  return queueObject(env).fetch('https://queue/poke', { method: 'POST' });
}

/**
 * The request body, read with a running byte count: null as soon as it passes
 * `max` (the stream is cancelled), so an unsigned or unauthenticated upload
 * never gets buffered whole, with or without a `Content-Length`.
 */
export async function readBounded(req: Request, max: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get('content-length') ?? '0') > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return body;
}

/** Event, action and PR number from a verified payload. A body that is not JSON yields nulls. */
export function noteOf(event: string, delivery: string, body: Uint8Array, now: number): WebhookNote {
  let action: string | null = null;
  let pr: number | null = null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    if (typeof payload.action === 'string') action = payload.action.slice(0, 64);
    const subject = (payload.pull_request ?? payload.issue) as { number?: unknown } | undefined;
    if (subject && typeof subject.number === 'number') pr = subject.number;
  } catch {
    // swallow-ok: signed but not JSON (form-encoded hooks); the note still pokes the queue.
  }
  return { delivery: delivery.slice(0, 64), event: event.slice(0, 64), action, pr, receivedAt: now };
}

/** `maxBytes` is a parameter so tests can exercise the limit with small bodies. */
export async function handleWebhook(req: Request, env: Env, ctx: WaitUntil, now: number, maxBytes = MAX_WEBHOOK_BYTES): Promise<Response> {
  if (!env.GITHUB_WEBHOOK_SECRET) return new Response('webhook secret not configured', { status: 503 });
  const body = await readBounded(req, maxBytes);
  if (body === null) return new Response('payload too large', { status: 413 });
  if (!(await verifyWebhookSignature(env.GITHUB_WEBHOOK_SECRET, body, req.headers.get('x-hub-signature-256')))) {
    return new Response('bad signature', { status: 401 });
  }
  const event = req.headers.get('x-github-event') ?? 'unknown';
  if (event === 'ping') return new Response('pong', { status: 200 });
  const note = noteOf(event, req.headers.get('x-github-delivery') ?? '', body, now);
  await env.WEBHOOK_QUEUE.send(note);
  ctx.waitUntil(
    poke(env).catch(() => {
      /* swallow-ok: the queue consumer pokes again, so a lost poke costs at most one alarm period */
    }),
  );
  return new Response(null, { status: 202 });
}

export default {
  async fetch(req: Request, env: Env, ctx: WaitUntil): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === '/healthz' && req.method === 'GET') return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    if (pathname === '/webhook') {
      if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });
      return handleWebhook(req, env, ctx, Date.now());
    }
    if (pathname === '/status' && req.method === 'GET') {
      const url = new URL(req.url);
      return queueObject(env).fetch(`https://queue/status${url.search}`, { headers: { accept: req.headers.get('accept') ?? '' } });
    }
    if (pathname === '/control') {
      if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });
      const body = await readBounded(req, MAX_CONTROL_BYTES);
      if (body === null) return new Response('payload too large', { status: 413 });
      return queueObject(env).fetch('https://queue/control', {
        method: 'POST',
        headers: { authorization: req.headers.get('authorization') ?? '', 'content-type': 'application/json' },
        body: new TextDecoder().decode(body),
      });
    }
    return new Response('not found', { status: 404 });
  },

  /** Queue consumer: one poke per batch, however many deliveries it holds. */
  async queue(batch: QueueBatch<WebhookNote>, env: Env): Promise<void> {
    if (batch.messages.length > 0) await poke(env);
    for (const m of batch.messages) m.ack();
  },
};
