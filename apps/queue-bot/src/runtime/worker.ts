/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker entry (build plan D-6). Routes:
 *
 * - `POST /webhook`: GitHub's only ingress. Verifies `X-Hub-Signature-256`
 *   (HMAC-SHA256 over the raw body, constant-time compare); a bad or missing
 *   signature is 401, a missing secret 503. A verified delivery the planner
 *   would not react to (`webhook-filter.ts`) is dropped with a 202. For the
 *   rest the Durable Object is poked directly, at most once per `POKE_MS` per
 *   isolate (`PokeGate`); the object itself coalesces pokes into one early
 *   alarm. Every verified delivery gets a 202, whatever happens to the poke:
 *   GitHub retries a 5xx, which would turn an outage into a storm, and the
 *   60 s alarm ticks anyway. A failed poke is counted in D1 (`decisions`,
 *   kind `webhook:poke-failed`, at most one row per minute per isolate).
 *   No Cloudflare Queue: it cost three queue operations per delivery (send,
 *   read, delete) and bought nothing the alarm does not already guarantee;
 *   CI check events once spent the free tier's 10,000 operations a day.
 * - `GET /status`: queue state, JSON by default and HTML for browsers,
 *   including `grokManagerEnabled` for the kill-switch script.
 * - `POST /control`: maintainer CLI, bearer token (checked in the object).
 * - `GET /healthz`: liveness only; touches nothing.
 *
 * Webhooks only make the next tick come sooner. The tick reads GitHub
 * itself, so a forged, lost, dropped or replayed delivery cannot change a
 * decision.
 */

import { verifyWebhookSignature } from './auth.js';
import { QUEUE_OBJECT_NAME, type D1Like, type DoStub, type Env } from './cf.js';
import { POKE_MS } from './queue-do.js';
import { classifyDelivery, labelSet, parsePayload } from './webhook-filter.js';

export { QueueDurableObject } from './queue-do.js';

/** GitHub caps deliveries at 25 MB; anything larger is not GitHub. */
export const MAX_WEBHOOK_BYTES = 25 * 1024 * 1024;
/** A `/control` command is a small JSON object; the token is only checked inside the object. */
export const MAX_CONTROL_BYTES = 16 * 1024;
/** Spacing of `webhook:poke-failed` rows from one isolate. */
const FAILURE_ROW_MS = 60_000;

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

function queueObject(env: Env): DoStub {
  return env.QUEUE_DO.get(env.QUEUE_DO.idFromName(QUEUE_OBJECT_NAME) as never);
}

/** What one isolate did with the deliveries it verified. */
export interface WebhookStats {
  dropped: number;
  poked: number;
  coalesced: number;
  pokeFailed: number;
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

/**
 * Per-isolate poke coalescing and failure counting. A burst of deliveries
 * (a push to a PR fires several events at once) becomes one poke; the
 * object brings its alarm forward to `POKE_MS`, so a delivery inside that
 * window is read by the same tick anyway.
 */
export class PokeGate {
  readonly stats: WebhookStats = { dropped: 0, poked: 0, coalesced: 0, pokeFailed: 0 };
  private lastPoke: number | null = null;
  private unreported = 0;
  private lastRow: number | null = null;
  private lastError = '';

  /** True when this delivery should poke; false when a poke within `POKE_MS` covers it. */
  admit(now: number): boolean {
    if (this.lastPoke !== null && now - this.lastPoke < POKE_MS && now >= this.lastPoke) {
      this.stats.coalesced++;
      return false;
    }
    this.lastPoke = now;
    this.stats.poked++;
    return true;
  }

  /** Counts a failed poke and lets the next delivery try again. Returns a D1 row write when one is due. */
  failed(error: unknown, now: number, db: D1Like | undefined): Promise<unknown> | null {
    this.stats.pokeFailed++;
    this.unreported++;
    this.lastPoke = null;
    this.lastError = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    if (!db || (this.lastRow !== null && now - this.lastRow < FAILURE_ROW_MS)) return null;
    const count = this.unreported;
    this.unreported = 0;
    this.lastRow = now;
    return db
      .prepare(`INSERT INTO decisions (tick_id, at, kind, status, detail) VALUES ('webhook', ?, 'webhook:poke-failed', ?, ?)`)
      .bind(now, String(count), `${count} poke(s) failed; relying on the alarm. Last: ${this.lastError}`)
      .run();
  }
}

/** The isolate's gate. Tests pass their own. */
export const defaultGate = new PokeGate();

async function poke(env: Env): Promise<void> {
  const res = await queueObject(env).fetch('https://queue/poke', { method: 'POST' });
  if (!res.ok) throw new Error(`poke answered ${res.status}`);
}

/** `maxBytes` is a parameter so tests can exercise the limit with small bodies. */
export async function handleWebhook(req: Request, env: Env, ctx: WaitUntil, now: number, gate: PokeGate = defaultGate, maxBytes = MAX_WEBHOOK_BYTES): Promise<Response> {
  if (!env.GITHUB_WEBHOOK_SECRET) return new Response('webhook secret not configured', { status: 503 });
  const body = await readBounded(req, maxBytes);
  if (body === null) return new Response('payload too large', { status: 413 });
  if (!(await verifyWebhookSignature(env.GITHUB_WEBHOOK_SECRET, body, req.headers.get('x-hub-signature-256')))) {
    return new Response('bad signature', { status: 401 });
  }
  const event = req.headers.get('x-github-event') ?? 'unknown';
  if (event === 'ping') return new Response('pong', { status: 200 });
  const verdict = classifyDelivery(event, parsePayload(body), labelSet(env.WEBHOOK_LABELS));
  if (!verdict.relevant) {
    gate.stats.dropped++;
    return new Response(null, { status: 202, headers: { 'x-queue-bot': 'ignored' } });
  }
  if (!gate.admit(now)) return new Response(null, { status: 202, headers: { 'x-queue-bot': 'coalesced' } });
  const attempt = (async () => {
    try {
      await poke(env);
    } catch (error) {
      await gate.failed(error, now, env.TELEMETRY_DB)?.catch(() => {
        /* swallow-ok: the failure row is telemetry; the alarm ticks whether or not it is written */
      });
    }
  })();
  ctx.waitUntil(attempt);
  return new Response(null, { status: 202, headers: { 'x-queue-bot': 'poked' } });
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
};
