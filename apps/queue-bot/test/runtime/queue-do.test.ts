/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import type { DoMemory } from '../../src/core/world.js';
import type { ReadWorldOptions, ReadWorldResult } from '../../src/github/read-world.js';
import type { Env } from '../../src/runtime/cf.js';
import { BUSY_MS, IDLE_MS, POKE_MS, QueueDurableObject, UNCONFIGURED_MS, configError, type QueueDoDeps } from '../../src/runtime/queue-do.js';
import { API, harness } from '../github/fake-github.js';
import { T0, admitted, batch, memory, pr, world } from '../helpers.js';
import { MemoryStorage, doState } from './doubles.js';

const TOKEN = 'm'.repeat(40);
const GROK_TOKEN = 'g'.repeat(40);

function env(over: Partial<Env> = {}): Env {
  return {
    QUEUE_DO: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response(null) }) },
    WEBHOOK_QUEUE: { send: async () => undefined },
    GITHUB_REPOSITORY: 'acme/widgets',
    GITHUB_APP_ID: '123',
    GITHUB_INSTALLATION_ID: '456',
    GITHUB_APP_PRIVATE_KEY: 'unused: the client is injected',
    GROK_MANAGER_ENABLED: 'true',
    CONTROL_TOKENS: `louis:${TOKEN},grok-bot:${GROK_TOKEN}`,
    ...over,
  };
}

interface Rig {
  object: QueueDurableObject;
  storage: MemoryStorage;
  gh: ReturnType<typeof harness>['gh'];
  clock: { now: number };
  reads: number;
}

function rig(opts: { env?: Partial<Env>; read?: (o: ReadWorldOptions) => Promise<ReadWorldResult>; storage?: MemoryStorage; configured?: boolean } = {}): Rig {
  const storage = opts.storage ?? new MemoryStorage();
  const h = harness();
  h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
  const clock = { now: T0 };
  const r: Rig = { object: undefined as unknown as QueueDurableObject, storage, gh: h.gh, clock, reads: 0 };
  const deps: Partial<QueueDoDeps> = {
    now: () => clock.now,
    createClient: () => (opts.configured === false ? null : h.client),
    telemetry: () => undefined,
    readWorld:
      opts.read ??
      (async (o) => {
        r.reads++;
        return { world: world({ memory: o.memory, now: o.now }), meta: new Map(), grokCommits: [], requests: 0 };
      }),
  };
  r.object = new QueueDurableObject(doState(storage), env(opts.env), deps);
  return r;
}

const control = (body: unknown, token = TOKEN) =>
  new Request('https://queue/control', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

describe('QueueDurableObject alarm loop', () => {
  it('starts the alarm loop on first contact', async () => {
    const { storage } = rig();
    await Promise.resolve();
    expect(storage.alarm).toBe(T0 + POKE_MS);
  });

  it('ticks every 60 s when idle and every 5 s while work is pending', async () => {
    const idle = rig();
    await idle.object.alarm();
    expect(idle.storage.alarm).toBe(T0 + IDLE_MS);

    const storage = new MemoryStorage();
    const p = pr(42);
    storage.data.set('memory', memory((m) => { admitted(m, p); m.batches.push(batch('b-0001', p)); }));
    const busy = rig({ storage, read: async (o) => ({ world: world({ memory: o.memory, now: o.now, prs: [p] }), meta: new Map(), grokCommits: [], requests: 0 }) });
    await busy.object.alarm();
    expect(busy.storage.alarm).toBe(T0 + BUSY_MS);
  });

  it('runs one tick at a time and coalesces calls during a tick into one follow-up', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    const r = rig({
      read: async (o) => {
        reads++;
        await gate;
        return { world: world({ memory: o.memory, now: o.now }), meta: new Map(), grokCommits: [], requests: 0 };
      },
    });
    const a = r.object.alarm();
    const b = r.object.alarm();
    await r.object.poke();
    release();
    await Promise.all([a, b]);
    expect(reads).toBe(1);
    // The calls during the tick asked for one more, about a second later.
    expect(r.storage.alarm).toBe(T0 + POKE_MS);
  });

  it('a poke brings the alarm forward but never pushes it back', async () => {
    const r = rig();
    r.storage.alarm = T0 + 30_000;
    await r.object.poke();
    expect(r.storage.alarm).toBe(T0 + POKE_MS);
    r.storage.alarm = T0 + 10;
    await r.object.poke();
    expect(r.storage.alarm).toBe(T0 + 10);
  });

  it('idles for 10 minutes and reads nothing when not configured', async () => {
    const r = rig({ configured: false });
    await r.object.alarm();
    expect(r.reads).toBe(0);
    expect(r.storage.alarm).toBe(T0 + UNCONFIGURED_MS);
  });

  it('a new instance over the same storage keeps the memory (redeploy)', async () => {
    const first = rig();
    await first.object.alarm();
    const before = first.storage.data.get('memory');
    const second = rig({ storage: first.storage });
    await second.object.alarm();
    expect(second.storage.data.get('memory')).toEqual(before);
  });
});

describe('configError', () => {
  it('names the first missing setting without echoing secret values', () => {
    expect(configError(env())).toBeNull();
    expect(configError(env({ GITHUB_APP_ID: 'REPLACE_ME' }))).toBe('GITHUB_APP_ID is not set');
    expect(configError(env({ GITHUB_APP_PRIVATE_KEY: undefined }))).toBe('secret GITHUB_APP_PRIVATE_KEY is not set');
    expect(configError(env({ GITHUB_REPOSITORY: 'nope' }))).toMatch(/owner\/name/);
  });
});

describe('/status', () => {
  it('serves JSON with grokManagerEnabled, false until a fresh tick read the kill switch as off', async () => {
    const r = rig();
    const before = await (await r.object.fetch(new Request('https://queue/status'))).json();
    expect(before.grokManagerEnabled).toBe(false);
    await r.object.alarm();
    const after = await (await r.object.fetch(new Request('https://queue/status'))).json();
    expect(after.grokManagerEnabled).toBe(true);
    r.clock.now += 11 * 60_000;
    const stale = await (await r.object.fetch(new Request('https://queue/status'))).json();
    expect(stale.grokManagerEnabled).toBe(false);
    expect(stale.grokHaltReasons).toContain('last tick is stale');
  });

  it('reports false when the environment flag is not exactly true', async () => {
    const r = rig({ env: { GROK_MANAGER_ENABLED: 'yes' } });
    await r.object.alarm();
    const body = await (await r.object.fetch(new Request('https://queue/status'))).json();
    expect(body.grokManagerEnabled).toBe(false);
  });

  it('serves HTML to browsers', async () => {
    const r = rig();
    const res = await r.object.fetch(new Request('https://queue/status', { headers: { accept: 'text/html' } }));
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('<h1>Merge queue: acme/widgets</h1>');
  });
});

describe('/control', () => {
  it('rejects a missing or wrong token', async () => {
    const r = rig();
    expect((await r.object.fetch(control({ command: 'status' }, 'x'.repeat(40)))).status).toBe(401);
    const res = await r.object.fetch(new Request('https://queue/control', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(401);
  });

  it('has no merge verb', async () => {
    const r = rig();
    for (const command of ['merge', 'force', 'skip', 'bypass']) {
      const res = await r.object.fetch(control({ command, pr: 1 }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('There is no merge verb');
    }
  });

  it('pauses and resumes; a safety pause needs the explicit safety scope', async () => {
    const r = rig();
    r.gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: 'new-main'.padEnd(40, '0') } } });
    expect((await r.object.fetch(control({ command: 'pause', reason: 'flaky runners' }))).status).toBe(200);
    const paused = r.storage.data.get('memory') as DoMemory;
    expect(paused.pause.manual?.reason).toBe('paused by louis: flaky runners');
    expect((await r.object.fetch(control({ command: 'resume' }))).status).toBe(200);
    expect((r.storage.data.get('memory') as DoMemory).pause.manual).toBeNull();

    // A safety pause is lifted only by an explicit safety resume, which adopts the current main.
    r.storage.data.set('memory', { ...paused, pause: { manual: null, safety: { kind: 'safety', cause: 'tree-mismatch', reason: 'x', since: T0 } } });
    const manualOnly = await (await r.object.fetch(control({ command: 'resume' }))).json();
    expect(manualOnly.note).toBe('queue was not manually paused');
    expect((r.storage.data.get('memory') as DoMemory).pause.safety).not.toBeNull();
    const res = await r.object.fetch(control({ command: 'resume', scope: 'safety' }));
    expect(await res.json()).toMatchObject({ ok: true, adopted: 'new-main'.padEnd(40, '0') });
    const lifted = r.storage.data.get('memory') as DoMemory;
    expect(lifted.pause.safety).toBeNull();
    expect(lifted.baseSha).toBe('new-main'.padEnd(40, '0'));
  });

  it('holds and releases through the policy hold label', async () => {
    const r = rig();
    r.gh.on('POST', `${API}/issues/5/labels`, { status: 200, body: [] });
    r.gh.on('DELETE', `${API}/issues/5/labels/queue%3Ahold`, { status: 404, body: { message: 'Label does not exist' } });
    expect((await r.object.fetch(control({ command: 'hold', pr: 5 }))).status).toBe(200);
    expect(r.gh.calls('POST', `${API}/issues/5/labels`)[0].body).toEqual({ labels: ['queue:hold'] });
    expect((await r.object.fetch(control({ command: 'release', pr: 5 }))).status).toBe(200);
  });

  it('lets Grok Bot hold only while the Grok manager is enabled, and never pause', async () => {
    const r = rig();
    r.gh.on('POST', `${API}/issues/5/labels`, { status: 200, body: [] });
    expect((await r.object.fetch(control({ command: 'hold', pr: 5 }, GROK_TOKEN))).status).toBe(403); // no tick yet
    await r.object.alarm();
    expect((await r.object.fetch(control({ command: 'hold', pr: 5 }, GROK_TOKEN))).status).toBe(200);
    expect((await r.object.fetch(control({ command: 'pause' }, GROK_TOKEN))).status).toBe(403);
    expect((await r.object.fetch(control({ command: 'grok-halt' }))).status).toBe(200);
    expect((await r.object.fetch(control({ command: 'hold', pr: 5 }, GROK_TOKEN))).status).toBe(403);
    const status = await (await r.object.fetch(new Request('https://queue/status'))).json();
    expect(status.grokHaltReasons).toContain('halted through /control');
  });

  it('refuses commands while an interrupted tick awaits recovery', async () => {
    const r = rig();
    r.storage.data.set('journal', { tickId: 't', startedAt: T0, controlIssue: 0, memory: memory(), items: [] });
    expect((await r.object.fetch(control({ command: 'pause' }))).status).toBe(409);
  });

  it('answers not-yet-built verbs with 501', async () => {
    const r = rig();
    expect((await r.object.fetch(control({ command: 'train', kind: 'weekly' }))).status).toBe(501);
  });
});
