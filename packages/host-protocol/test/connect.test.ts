/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `connectViewer` against `fakeViewer`, over Node's real `MessageChannel`:
 * the handshake's refusals, table-driven, then requests, events and close.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { connectViewer, HostProtocolError, type MessageSourceLike, type ViewerConnection, type WindowMessage } from '../src/index.js';
import { fakeViewer, type FakeViewerOptions } from '../src/testing/index.js';

const ORIGIN = 'https://viewer.example';
const open: ViewerConnection[] = [];
const opened: Array<{ close(): void }> = [];
afterEach(() => { for (const c of open.splice(0)) c.close(); for (const p of opened.splice(0)) p.close(); });

/** A page window the test dispatches messages to. */
function pageWindow() {
  const listeners = new Set<(event: WindowMessage) => void>();
  const window: MessageSourceLike = { addEventListener: (_t, l) => { listeners.add(l); }, removeEventListener: (_t, l) => { listeners.delete(l); } };
  return { window, dispatch: (event: WindowMessage) => { for (const l of [...listeners]) l(event); }, listening: () => listeners.size };
}

async function connect(viewer = fakeViewer(), extra: Partial<Parameters<typeof connectViewer>[0]> = {}) {
  const connection = await connectViewer({ viewer: viewer.window, origin: ORIGIN, timeoutMs: 300, retryMs: 50, window: pageWindow().window, ...extra } as Parameters<typeof connectViewer>[0]);
  open.push(connection);
  return connection;
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(HostProtocolError); return (error as HostProtocolError).code; }
  throw new Error('expected a refusal');
}

describe('connectViewer: handshake', () => {
  const rows: Array<{ name: string; viewer?: FakeViewerOptions; origin?: string; code: string }> = [
    { name: 'a viewer at another origin than the one named (the hello is never delivered)', viewer: { origin: 'https://other.example' }, code: 'timeout' },
    { name: 'a viewer of another major', viewer: { protocol: { major: 3, minor: 0 } }, code: 'unsupported-major' },
    { name: 'a viewer that refuses the major', viewer: { refuse: 'unsupported-major' }, code: 'unsupported-major' },
    { name: 'a wildcard origin', origin: '*', code: 'bad-origin' },
    { name: 'an origin with a path', origin: 'https://viewer.example/app', code: 'bad-origin' },
  ];
  for (const row of rows) {
    it(`refuses ${row.name}: ${row.code}`, async () => {
      expect(await refusal(connect(fakeViewer(row.viewer), row.origin ? { origin: row.origin } : {}))).toBe(row.code);
    });
  }

  it('posts the hello to exactly the viewer origin, never *', async () => {
    const viewer = fakeViewer({ origin: 'https://other.example' });
    await refusal(connect(viewer));
    const dropped = viewer.log as Array<{ targetOrigin?: string }>;
    expect(dropped.length).toBeGreaterThan(0);
    expect(new Set(dropped.map((d) => d.targetOrigin))).toEqual(new Set([ORIGIN]));
  });

  it('lets a new connection (a reloaded host page) replace the open one, which hears bye', async () => {
    const viewer = fakeViewer({ handlers: { 'apply-clash-decisions': (list) => ({ written: list.length }) } });
    const first = await connect(viewer);
    const reasons: string[] = [];
    first.onClose((reason) => reasons.push(reason));
    const second = await connect(viewer);
    await new Promise((r) => setTimeout(r, 20));
    expect(reasons).toEqual(['viewer-closed']);
    expect(await second.request('apply-clash-decisions', [])).toEqual({ written: 0 });
  });

  it('never lets its own retried hellos replace the connection they made (one connectionId per attempt)', async () => {
    const viewer = fakeViewer();
    // Every hello is delivered, several times: the retries repeat the connectionId and are refused as already connected.
    // Hold the first hello until a retry is posted, so the viewer receives both.
    const held: Array<[unknown, string, unknown[] | undefined]> = [];
    const echo = { postMessage: (m: unknown, o: string, t?: unknown[]) => {
      held.push([m, o, t]);
      if (held.length < 2) return;
      for (const [hm, ho, ht] of held.splice(0)) viewer.window.postMessage(hm, ho, ht);
    } };
    const connection = await connect(viewer, { viewer: echo, retryMs: 5 });
    await new Promise((r) => setTimeout(r, 40));
    expect(connection.closed).toBe(false);
    const hellos = viewer.log.filter((m): m is { type: string; connectionId: string } => (m as { type?: string }).type === 'hello');
    expect(hellos.length).toBeGreaterThanOrEqual(2);
    expect(hellos.every((h) => typeof h.connectionId === 'string' && h.connectionId.length > 0)).toBe(true);
    expect(new Set(hellos.map((h) => h.connectionId)).size).toBe(1);
  });

  for (const [name, answer] of [
    ['string version numbers', { type: 'hello', protocol: { major: '2', minor: '0' }, capabilities: [], clashRuns: 'on-submit' }],
    ['no clashRuns', { type: 'hello', protocol: { major: 2, minor: 0 }, capabilities: [] }],
    ['an unknown clashRuns', { type: 'hello', protocol: { major: 2, minor: 0 }, capabilities: [], clashRuns: 'sometimes' }],
    ['a capability that is not a string', { type: 'hello', protocol: { major: 2, minor: 0 }, capabilities: ['view.apply', 42], clashRuns: 'on-submit' }],
  ] as const) {
    it(`refuses a viewer hello with ${name} as malformed, never coercing or defaulting it`, async () => {
      const answering = { postMessage: (_m: unknown, _o: string, t?: unknown[]) => { (t?.[0] as { postMessage(m: unknown): void } | undefined)?.postMessage(answer); } };
      expect(await refusal(connect(fakeViewer(), { viewer: answering }))).toBe('malformed-hello');
    });
  }

  it('says bye on every attempt it gives up, so a viewer that accepted one silently is not left holding it', async () => {
    const heard: unknown[] = [];
    const silent = { postMessage: (_m: unknown, _o: string, t?: unknown[]) => {
      const port = t?.[0] as { onmessage: ((e: { data: unknown }) => void) | null } | undefined;
      if (port) { port.onmessage = ({ data }) => { heard.push(data); }; opened.push(port as unknown as { close(): void }); }
    } };
    expect(await refusal(connect(fakeViewer(), { viewer: silent, timeoutMs: 60, retryMs: 1000 }))).toBe('timeout');
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toEqual([{ type: 'bye' }]);
  });

  it('says bye when aborted after the viewer accepted a hello but before its answer was read', async () => {
    const viewer = fakeViewer();
    const controller = new AbortController();
    const pending = connect(viewer, { signal: controller.signal, retryMs: 1000 });
    expect(viewer.connected).toBe(true); // the fake accepted synchronously; its answer is still queued on the port
    controller.abort();
    expect(await refusal(pending)).toBe('aborted');
    await new Promise((r) => setTimeout(r, 20));
    expect(viewer.log.at(-1)).toEqual({ type: 'bye' });
    expect(viewer.connected).toBe(false);
  });

  it('reads a refusal reason it does not know as malformed-hello, never through the prototype', async () => {
    const answering = { postMessage: (_m: unknown, _o: string, t?: unknown[]) => { const port = t?.[0] as { postMessage(m: unknown): void } | undefined; port?.postMessage({ type: 'hello-refused', reason: 'toString', protocol: { major: 2, minor: 0 } }); } };
    expect(await refusal(connect(fakeViewer(), { viewer: answering }))).toBe('malformed-hello');
  });

  it('stops the handshake when aborted, and closes the connection when aborted later', async () => {
    const early = new AbortController();
    early.abort();
    expect(await refusal(connect(fakeViewer(), { signal: early.signal }))).toBe('aborted');
    const pending = new AbortController();
    const waiting = connect(fakeViewer({ origin: 'https://other.example' }), { signal: pending.signal });
    pending.abort();
    expect(await refusal(waiting)).toBe('aborted');
    const later = new AbortController();
    const viewer = fakeViewer();
    const connection = await connect(viewer, { signal: later.signal });
    later.abort();
    expect(connection.closed).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(viewer.log.at(-1)).toEqual({ type: 'bye' });
  });

  it('accepts a hello the viewer missed: it is resent until answered', async () => {
    const viewer = fakeViewer();
    let dropFirst = 2;
    const lossy = { postMessage: (m: unknown, o: string, t?: unknown[]) => { if (dropFirst-- > 0) return; viewer.window.postMessage(m, o, t); } };
    const connection = await connect(viewer, { viewer: lossy });
    expect(connection.protocol.major).toBe(2);
  });

  it('sends a hello at once when the viewer says it is ready, from its own window and origin only', async () => {
    const viewer = fakeViewer();
    const page = pageWindow();
    let posts = 0;
    let deliver = false;
    const gated = { postMessage: (m: unknown, o: string, t?: unknown[]) => { posts++; if (deliver) viewer.window.postMessage(m, o, t); } };
    const pending = connectViewer({ viewer: gated, origin: ORIGIN, retryMs: 10_000, timeoutMs: 500, window: page.window });
    deliver = true;
    page.dispatch({ origin: 'https://evil.example', source: gated, data: { source: 'ifc-lite-viewer', type: 'ready' } });
    page.dispatch({ origin: ORIGIN, source: {}, data: { source: 'ifc-lite-viewer', type: 'ready' } });
    expect(posts).toBe(1);
    page.dispatch({ origin: ORIGIN, source: gated, data: { source: 'ifc-lite-viewer', version: 1, type: 'ready', payload: { clashRuns: 'on-submit' } } });
    open.push(await pending);
    expect(posts).toBe(2);
    expect(page.listening()).toBe(0);
  });
});

describe('connectViewer: the connection', () => {
  it('answers requests with typed results and turns error replies into refused', async () => {
    const view = { version: 1 as const, camera: { projection: 'perspective' as const, position: [0, 0, 10] as [number, number, number], direction: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] } };
    const connection = await connect(fakeViewer({ handlers: { 'capture-view': () => view, 'apply-view': () => { throw new Error('Invalid saved view: camera'); } } }));
    expect(await connection.request('capture-view')).toEqual(view);
    const error: unknown = await connection.request('apply-view', view).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(HostProtocolError);
    expect([(error as HostProtocolError).code, (error as HostProtocolError).message]).toEqual(['refused', 'Invalid saved view: camera']);
  });

  it('decides by capability: a request the viewer does not offer is refused locally', async () => {
    const connection = await connect(fakeViewer({ capabilities: ['view.capture'] }));
    expect(connection.has('view.capture')).toBe(true);
    expect(connection.has('clash.decisions')).toBe(false);
    expect(await refusal(connection.request('apply-clash-decisions', []))).toBe('missing-capability');
  });

  it('times out a request without a reply', async () => {
    const connection = await connect(fakeViewer({ handlers: { 'capture-view': () => new Promise(() => {}) } }), { requestTimeoutMs: 30 });
    expect(await refusal(connection.request('capture-view'))).toBe('timeout');
  });

  it('hands events reached before a listener to the first listener, and only the capabilities it wants', async () => {
    const viewer = fakeViewer();
    const connection = await connect(viewer, { wants: ['view.apply'] });
    viewer.emit('start-view', { state: 'dropped' });
    viewer.emit('view-saved', { ok: false, error: 'not wanted' });
    await new Promise((r) => setTimeout(r, 20));
    const seen: unknown[] = [];
    connection.on('start-view', (o) => seen.push(o));
    connection.on('view-saved', (o) => seen.push(o));
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([{ state: 'dropped' }]);
  });

  it('buffers events only until the first listener: after it unsubscribed, an event is dropped, not kept for a later one', async () => {
    const viewer = fakeViewer();
    const connection = await connect(viewer);
    const seen: unknown[] = [];
    connection.on('start-view', () => {})();
    viewer.emit('start-view', { state: 'dropped' });
    await new Promise((r) => setTimeout(r, 20));
    connection.on('start-view', (o) => seen.push(o));
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([]);
  });

  it('ends when the viewer closes the port: close listeners run and pending requests reject', async () => {
    const viewer = fakeViewer({ handlers: { 'capture-view': () => new Promise(() => {}) } });
    const connection = await connect(viewer);
    const reasons: string[] = [];
    connection.onClose((r) => reasons.push(r));
    const pending = connection.request('capture-view');
    await new Promise((r) => setTimeout(r, 10));
    viewer.close();
    expect(await refusal(pending)).toBe('closed');
    expect(reasons).toEqual(['viewer-closed']);
    expect(connection.closed).toBe(true);
    expect(await refusal(connection.request('capture-view'))).toBe('closed');
  });

  it('says bye on close, so the viewer accepts a new connection', async () => {
    const viewer = fakeViewer();
    const first = await connect(viewer);
    first.close();
    await new Promise((r) => setTimeout(r, 10));
    expect(viewer.log.at(-1)).toEqual({ type: 'bye' });
    expect(viewer.connected).toBe(false);
    expect((await connect(viewer)).protocol.major).toBe(2);
  });
});

describe('connectViewer: a panel the viewer loads', () => {
  it('accepts the viewer\'s offer from its origin and window, and answers on the port', async () => {
    const viewer = fakeViewer({ handlers: { 'apply-clash-decisions': (list) => ({ written: list.length }) } });
    const page = pageWindow();
    const pending = connectViewer({ role: 'panel', origin: ORIGIN, viewer: viewer.window, window: page.window, timeoutMs: 300, wants: ['clash.decisions'] });
    const wrongOrigin = viewer.offer();
    page.dispatch({ ...wrongOrigin, origin: 'https://evil.example' });
    page.dispatch({ ...viewer.offer(), source: {} });
    page.dispatch(viewer.offer());
    const connection = await pending;
    open.push(connection);
    expect(await connection.request('apply-clash-decisions', [])).toEqual({ written: 0 });
    expect(viewer.log[0]).toEqual({ type: 'hello', protocol: { major: 2, minor: 0 }, wants: ['clash.decisions'] });
  });

  it('refuses an offer of another major on its port', async () => {
    const viewer = fakeViewer({ protocol: { major: 1, minor: 4 } });
    const page = pageWindow();
    const pending = connectViewer({ role: 'panel', origin: ORIGIN, window: page.window, timeoutMs: 300 });
    page.dispatch(viewer.offer());
    expect(await refusal(pending)).toBe('unsupported-major');
  });
});
