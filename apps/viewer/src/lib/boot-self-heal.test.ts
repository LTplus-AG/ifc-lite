/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

type Listener = (event?: { target?: unknown }) => void;

interface BootHarness {
  root: { childElementCount: number };
  fireLoad(): void;
  runTimers(): void;
  reloads(): number;
}

function bootScript(): string {
  const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? '');
  const script = scripts.find((candidate) => candidate.includes('[boot-self-heal]'));
  assert.ok(script, 'index.html contains the inline boot self-heal');
  return script;
}

/** What the browser does with the retry count. Both stores work unless a test says otherwise. */
interface Stores {
  session?: 'throws' | 'drops' | { stuckAt: string };
  cookie?: 'dropped' | 'unwritable';
}

function harness(initialChildren: number, stores: Stores = {}): BootHarness {
  const root = { childElementCount: initialChildren };
  const listeners = new Map<string, Listener[]>();
  const timers: Array<() => void> = [];
  let reloadCount = 0;
  let cookie = '';
  const storage = new Map<string, string>();
  const { session } = stores;
  const document = {
    readyState: 'complete',
    get cookie() { return cookie; },
    set cookie(value: string) {
      if (stores.cookie === 'unwritable') throw new Error('SecurityError');
      if (stores.cookie !== 'dropped') cookie = value;
    },
    getElementById: (id: string) => id === 'root' ? root : null,
    querySelector: () => null,
    addEventListener: (type: string, listener: Listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  const window = {
    addEventListener: (type: string, listener: Listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  vm.runInNewContext(bootScript(), {
    console: { warn: () => undefined },
    document,
    location: { hostname: 'localhost', reload: () => { reloadCount += 1; } },
    MutationObserver: class { observe() {} disconnect() {} },
    sessionStorage: {
      getItem: (key: string) => {
        if (session === 'throws') throw new Error('SecurityError');
        return typeof session === 'object' ? session.stuckAt : storage.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (session === 'throws' || typeof session === 'object') throw new Error('QuotaExceededError');
        if (session !== 'drops') storage.set(key, value);
      },
    },
    setTimeout: (callback: () => void) => { timers.push(callback); return timers.length; },
    window,
  });
  return {
    root,
    fireLoad: () => { for (const listener of listeners.get('load') ?? []) listener(); },
    runTimers: () => { for (const timer of timers.splice(0)) timer(); },
    reloads: () => reloadCount,
  };
}

describe('inline boot self-heal', () => {
  it('never converts a post-mount root teardown into a recovery reload (#5124)', () => {
    const page = harness(1);
    page.fireLoad();
    page.root.childElementCount = 0;
    page.runTimers();
    assert.equal(page.reloads(), 0);
  });

  it('still reloads a document that never mounted', () => {
    const page = harness(0);
    page.fireLoad();
    page.runTimers();
    assert.equal(page.reloads(), 1);
  });

  const neverMounted = (stores: Stores) => {
    const page = harness(0, stores);
    page.fireLoad();
    page.runTimers();
    return page.reloads();
  };

  it('does not reload when the browser keeps the retry count nowhere: it would reload forever (#14900)', () => {
    assert.equal(neverMounted({ session: 'throws', cookie: 'dropped' }), 0);
    assert.equal(neverMounted({ session: 'drops', cookie: 'dropped' }), 0);
  });

  it('does not reload when an old count that cannot be overwritten hides the cookie (#14900)', () => {
    assert.equal(neverMounted({ session: { stuckAt: '0' } }), 0);
  });

  it('still reloads when one of the two stores keeps the count (#14900)', () => {
    assert.equal(neverMounted({ cookie: 'dropped' }), 1);
    assert.equal(neverMounted({ session: 'throws' }), 1);
    assert.equal(neverMounted({ session: 'drops' }), 1);
  });

  it('a cookie that throws does not hide a count that sessionStorage kept (#14900)', () => {
    assert.equal(neverMounted({ cookie: 'unwritable' }), 1);
    assert.equal(neverMounted({ session: 'drops', cookie: 'unwritable' }), 0);
  });
});
