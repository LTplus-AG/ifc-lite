/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Durable Object `queue:main` (build plan D-5). One instance owns the
 * queue: it ticks from its alarm (every 60 s idle, every 5 s while batches,
 * admitted PRs or decision deadlines are pending), runs one tick at a time,
 * and keeps the core memory, journal and ledger in its storage (`state.ts`).
 *
 * Single flight: a tick and a `/control` command never overlap (one mutex);
 * a poke or alarm that arrives during a tick is coalesced into one follow-up
 * tick about a second later. A poke while an alarm is already due within
 * `POKE_MS` is a no-op that touches no storage (`alarmAt` mirrors the alarm
 * this instance last set or read), so a burst of webhook pokes costs at most
 * one early tick.
 *
 * `/control` applies before it answers: the change is written to storage and
 * the status snapshot inside the lock, its audit row is written in the same
 * order, and a state change brings the next tick forward to now. A pause
 * that arrives during a tick raises `pausesPending` at once; the running tick
 * checks it before every action and starts no new batch from then on. A redeploy only ever loses the in-memory mutex;
 * the next alarm finds the journal and resumes it (`tick.ts`).
 *
 * Internal routes (the Worker forwards to them; the object is not reachable
 * from outside): `POST /poke`, `GET /status`, `POST /control`.
 */

import { GitHubClient } from '../github/client.js';
import type { RepoRef } from '../github/commit-message.js';
import type { readWorld } from '../github/read-world.js';
import { authenticateControl, type ControlIdentity } from './auth.js';
import type { DoState, Env } from './cf.js';
import { executeControl, parseControl, type ControlCommand } from './control.js';
import { loadState } from './state.js';
import { statusBody, statusResponse } from './status-page.js';
import { D1Telemetry, auditControl } from './telemetry.js';
import { runTick, type TelemetrySink } from './tick.js';

export const IDLE_MS = 60_000;
export const BUSY_MS = 5_000;
export const POKE_MS = 1_000;
export const ERROR_MS = 30_000;
export const UNCONFIGURED_MS = 10 * 60_000;
export const DEFAULT_BUDGET = 150;

export interface QueueDoDeps {
  now: () => number;
  /** Null when the Worker is not configured; the object then idles and `/status` says so. */
  createClient: (env: Env) => GitHubClient | null;
  telemetry: (env: Env) => TelemetrySink | undefined;
  readWorld?: typeof readWorld;
  newId?: () => string;
}

/** Why the Worker cannot run ticks yet, or null. Never echoes a secret's value. */
export function configError(env: Env): string | null {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY ?? '')) return 'GITHUB_REPOSITORY is not owner/name';
  if (!/^\d+$/.test(env.GITHUB_APP_ID ?? '')) return 'GITHUB_APP_ID is not set';
  if (!/^\d+$/.test(env.GITHUB_INSTALLATION_ID ?? '')) return 'GITHUB_INSTALLATION_ID is not set';
  if (!env.GITHUB_APP_PRIVATE_KEY) return 'secret GITHUB_APP_PRIVATE_KEY is not set';
  return null;
}

export function repoOf(env: Env): RepoRef {
  const [owner = '', repo = ''] = (env.GITHUB_REPOSITORY ?? '').split('/');
  return { owner, repo };
}

const defaultDeps: QueueDoDeps = {
  now: () => Date.now(),
  createClient: (env) =>
    configError(env)
      ? null
      : new GitHubClient({
          auth: { kind: 'app', appId: env.GITHUB_APP_ID, privateKeyPem: env.GITHUB_APP_PRIVATE_KEY ?? '', installationId: Number(env.GITHUB_INSTALLATION_ID) },
          requestBudget: budgetOf(env),
        }),
  telemetry: (env) => (env.TELEMETRY_DB ? new D1Telemetry(env.TELEMETRY_DB) : undefined),
};

/** GitHub requests one `/control` command may send (a resume reads `main`; a hold adds a label). */
export const CONTROL_BUDGET = 20;

function budgetOf(env: Env): number {
  const n = Number(env.REQUEST_BUDGET);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_BUDGET;
}

/** A promise chain: callers run one at a time, in arrival order. */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {
      /* swallow-ok: the caller receives the rejection through `next`; the tail only keeps the order */
    });
    return next;
  }
}

export class QueueDurableObject {
  private readonly deps: QueueDoDeps;
  private readonly mutex = new Mutex();
  private ticking: Promise<void> | null = null;
  private again = false;
  /** `/control` pauses accepted but not yet written (waiting for the lock). */
  private pausesPending = 0;
  private client: GitHubClient | null | undefined;
  /** The alarm this instance last set or read, or null (unknown, or it fired). */
  private alarmAt: number | null = null;
  /** Pokes that changed nothing (an early alarm was already due). For tests and debugging. */
  pokesCoalesced = 0;

  constructor(
    private readonly state: DoState,
    private readonly env: Env,
    deps: Partial<QueueDoDeps> = {},
  ) {
    this.deps = { ...defaultDeps, ...deps };
    // First contact after a deploy: make sure the alarm loop is running.
    void state.blockConcurrencyWhile(async () => {
      if ((await state.storage.getAlarm()) === null) await state.storage.setAlarm(this.deps.now() + POKE_MS);
    });
  }

  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (path === '/poke' && req.method === 'POST') {
      await this.poke();
      return new Response(null, { status: 202 });
    }
    if (path === '/status' && req.method === 'GET') return statusResponse(req, await this.status());
    if (path === '/control' && req.method === 'POST') return this.control(req);
    return new Response('not found', { status: 404 });
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    await this.tick();
  }

  /** Runs a tick now, or marks one as wanted if a tick is already running. */
  tick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = this.mutex.run(() => this.tickOnce()).finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  /** Brings the next alarm forward to about a second from now (coalesced). */
  async poke(): Promise<void> {
    if (this.ticking) {
      if (this.again) this.pokesCoalesced++;
      this.again = true;
      return;
    }
    if (this.alarmAt !== null && this.alarmAt <= this.deps.now() + POKE_MS) {
      this.pokesCoalesced++;
      return;
    }
    await this.schedule(POKE_MS, false);
  }

  private getClient(): GitHubClient | null {
    // Kept across ticks so the installation token cache survives between alarms.
    if (this.client === undefined) this.client = this.deps.createClient(this.env);
    return this.client;
  }

  private grokEnvEnabled(): boolean {
    return this.env.GROK_MANAGER_ENABLED === 'true';
  }

  private async tickOnce(): Promise<void> {
    let next = IDLE_MS;
    const client = this.getClient();
    if (!client) {
      next = UNCONFIGURED_MS;
    } else {
      try {
        const { overrides } = await loadState(this.state.storage, this.deps.now());
        const telemetry = this.deps.telemetry(this.env);
        const result = await runTick({
          storage: this.state.storage,
          client,
          repo: repoOf(this.env),
          now: this.deps.now,
          grokManagerEnabled: this.grokEnvEnabled() && !overrides.grokHalted,
          budget: budgetOf(this.env),
          ...(this.env.GITHUB_BOT_LOGIN ? { botLogin: this.env.GITHUB_BOT_LOGIN } : {}),
          ...(telemetry ? { telemetry } : {}),
          ...(this.deps.readWorld ? { readWorld: this.deps.readWorld } : {}),
          ...(this.deps.newId ? { newId: this.deps.newId } : {}),
          pauseRequested: () => this.pausesPending > 0,
        });
        next = !result.report.ok ? ERROR_MS : result.pendingWork ? BUSY_MS : IDLE_MS;
      } catch {
        next = ERROR_MS;
      }
    }
    if (this.again) {
      this.again = false;
      next = Math.min(next, POKE_MS);
    }
    await this.schedule(next, true);
  }

  private async schedule(delayMs: number, replace: boolean): Promise<void> {
    const at = this.deps.now() + delayMs;
    const current = await this.state.storage.getAlarm();
    if (replace || current === null || current > at) {
      await this.state.storage.setAlarm(at);
      this.alarmAt = at;
    } else {
      this.alarmAt = current;
    }
  }

  private async status() {
    const s = await loadState(this.state.storage, this.deps.now());
    return statusBody({
      snapshot: s.status,
      overrides: s.overrides,
      envGrokEnabled: this.grokEnvEnabled(),
      configured: configError(this.env) === null,
      repo: this.env.GITHUB_REPOSITORY ?? '',
      now: this.deps.now(),
    });
  }

  private async control(req: Request): Promise<Response> {
    const identity = authenticateControl(this.env.CONTROL_TOKENS, req.headers.get('authorization'));
    if (!identity) return Response.json({ error: 'unauthorized' }, { status: 401 });
    let parsed: ReturnType<typeof parseControl>;
    try {
      parsed = parseControl(await req.json());
    } catch {
      parsed = { ok: false, status: 400, error: 'body is not JSON' };
    }
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: parsed.status });
    const command = parsed.command;
    const db = this.env.TELEMETRY_DB;

    // A maintainer's pause takes effect for a tick already running before it
    // waits for the lock. (A Grok token is refused the verb, so it does not count.)
    const signalsPause = command.verb === 'pause' && !identity.isGrok;
    if (signalsPause) this.pausesPending++;
    let result: { status: number; body: Record<string, unknown> };
    try {
      result = await this.mutex.run(async () => {
        const now = this.deps.now();
        const r = await this.applyControl(command, identity, now);
        // Inside the lock: audit rows land in the order the commands were applied.
        if (db) {
          await auditControl(db, now, command.verb, identity.name, r.status, r.effect).catch((error: unknown) => {
            console.warn(`queue-bot: control audit row not written: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
        return { status: r.status, body: r.body };
      });
    } finally {
      if (signalsPause) this.pausesPending--;
    }
    return Response.json(result.body, { status: result.status });
  }

  /** Runs one command under the lock and persists what it changed before returning. */
  private async applyControl(
    command: ControlCommand,
    identity: ControlIdentity,
    now: number,
  ): Promise<{ status: number; body: Record<string, unknown>; effect?: string }> {
    const s = await loadState(this.state.storage, now);
    // An interrupted tick is replayed from its journal, whose memory replaces
    // `memory` when it finishes. Only a pause is safe to fold into it (it only
    // stops new work); anything else waits until the recovery is done.
    if (s.journal && command.verb !== 'status' && command.verb !== 'pause') {
      return { status: 409, body: { error: 'an interrupted tick is being recovered; retry in a few seconds' } };
    }
    const status = await this.status();
    try {
      const client = this.getClient();
      const run = () =>
        executeControl(command, {
          identity,
          grokManagerEnabled: status.grokManagerEnabled,
          envGrokEnabled: this.grokEnvEnabled(),
          memory: s.journal ? s.journal.memory : s.memory,
          overrides: s.overrides,
          client,
          repo: repoOf(this.env),
          holdLabel: s.status?.holdLabel ?? 'queue:hold',
          now,
        });
      // Its own budget: a tick that spent all of its budget must not refuse a hold or a resume.
      const r = client ? await client.withBudget(CONTROL_BUDGET, run) : await run();
      const writes: Record<string, unknown> = {};
      if (r.memory) {
        writes.memory = r.memory;
        if (s.journal) writes.journal = { ...s.journal, memory: r.memory };
        // `/status` shows the pause now, not after the next tick.
        if (s.status) writes.status = { ...s.status, pause: r.memory.pause };
      }
      if (r.overrides) writes.overrides = r.overrides;
      if (Object.keys(writes).length > 0) await this.state.storage.put(writes);
      if (r.poke) await this.schedule(0, false);
      const body = command.verb === 'status' ? { ...r.body, status: await this.status() } : r.body;
      return { status: r.status, body, ...(r.effect ? { effect: r.effect } : {}) };
    } catch (error) {
      return { status: 502, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  }
}
