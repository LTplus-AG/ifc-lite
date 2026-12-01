/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `connectViewer` against `fakeViewer`, over Node's real `MessageChannel`:
 * the handshake's refusals, table-driven, then requests, events and close.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { connectViewer, HostProtocolError, MAX_RESUME_EVENTS, PROTOCOL_VERSION, VIEWER_TAG, type ChannelLike, type ClashDecisionEvent, type MessageSourceLike, type PortLike, type ViewerConnection, type WindowMessage } from '../src/index.js';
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
    expect(viewer.log[0]).toEqual({ type: 'hello', protocol: { ...PROTOCOL_VERSION }, wants: ['clash.decisions'] });
  });

  it('refuses an offer of another major on its port', async () => {
    const viewer = fakeViewer({ protocol: { major: 1, minor: 4 } });
    const page = pageWindow();
    const pending = connectViewer({ role: 'panel', origin: ORIGIN, window: page.window, timeoutMs: 300 });
    page.dispatch(viewer.offer());
    expect(await refusal(pending)).toBe('unsupported-major');
  });
});

describe('connectViewer: resume after the host page reloaded (#12106)', () => {
  const decision = (legacyKey: string) => ({ legacyKey, review: { status: 'resolved' }, attribution: 'no-run', findings: [], run: null }) as ClashDecisionEvent;
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
  /** Channels whose host ends the test can reach, to let one go dead as a reloaded page's does. */
  function channels() {
    const made: PortLike[] = [];
    const channel = () => { const c = new MessageChannel() as unknown as ChannelLike; made.push(c.port1); opened.push(c.port1, c.port2); return c; };
    return { channel, last: () => made.at(-1)! };
  }
  /** A page: its connection and the decisions it read. */
  async function page(viewer: ReturnType<typeof fakeViewer>, extra: Partial<Parameters<typeof connectViewer>[0]> = {}) {
    const connection = await connect(viewer, extra);
    const read: string[] = [];
    connection.on('clash-decision', (d) => { read.push(d.legacyKey); });
    return { connection, read };
  }

  it('an event posted to the dead port between a reload and the new hello reaches the new page exactly once', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const ports = channels();
    const first = await page(viewer, { channel: ports.channel });
    viewer.emit('clash-decision', decision('k1'));
    viewer.emit('clash-decision', decision('k2'));
    await tick();
    expect(first.read).toEqual(['k1', 'k2']);
    const point = first.connection.resumePoint;
    expect(point).toEqual({ stream: expect.any(String), seq: 2 });
    // The page reloads: its port stops being read, without a bye and without a close event the viewer hears.
    ports.last().onmessage = null;
    viewer.emit('clash-decision', decision('k3'));
    await tick();
    expect(first.read).toEqual(['k1', 'k2']);
    // The reloaded page names where the old one left off.
    const second = await page(viewer, { channel: ports.channel, resumeFrom: point });
    await tick();
    expect(second.read).toEqual(['k3']);
    viewer.emit('clash-decision', decision('k4'));
    await tick();
    expect(second.read).toEqual(['k3', 'k4']);
    expect(second.connection.resumePoint).toEqual({ stream: point!.stream, seq: 4 });
  });

  it('a page that reloads before reading any event still gets what went to its dead port, and nothing from before it connected', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const ports = channels();
    // An earlier page read k1; then a new page connects and reads nothing before it reloads.
    const earlier = await page(viewer);
    viewer.emit('clash-decision', decision('k1'));
    await tick();
    expect(earlier.read).toEqual(['k1']);
    const quiet = await page(viewer, { channel: ports.channel });
    const point = quiet.connection.resumePoint;
    expect(point).toEqual({ stream: expect.any(String), seq: 1 });
    ports.last().onmessage = null;
    viewer.emit('clash-decision', decision('k2'));
    const reloaded = await page(viewer, { resumeFrom: point });
    await tick();
    expect(reloaded.read).toEqual(['k2']);
  });

  it('resends an event as it was posted, not as the caller changed its object afterwards', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const ports = channels();
    const first = await page(viewer, { channel: ports.channel });
    const point = first.connection.resumePoint;
    ports.last().onmessage = null;
    const payload = decision('as-posted');
    viewer.emit('clash-decision', payload);
    payload.legacyKey = 'changed-later';
    const reloaded = await page(viewer, { resumeFrom: point });
    await tick();
    expect(reloaded.read).toEqual(['as-posted']);
  });

  it('reads a payload once: a getter that changes or throws on a second read never makes the resend differ, nor takes a number', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const ports = channels();
    const first = await page(viewer, { channel: ports.channel });
    const point = first.connection.resumePoint;
    ports.last().onmessage = null;
    let reads = 0;
    const shifty = { ...decision('x'), get legacyKey() { reads += 1; return reads === 1 ? 'first-read' : 'second-read'; } } as unknown as ClashDecisionEvent;
    viewer.emit('clash-decision', shifty);
    const throwing = { ...decision('y'), get legacyKey(): string { throw new Error('no second read'); } } as unknown as ClashDecisionEvent;
    expect(() => viewer.emit('clash-decision', throwing)).toThrow('no second read');
    viewer.emit('clash-decision', decision('after'));
    const reloaded = await page(viewer, { resumeFrom: point });
    await tick();
    expect(reads).toBe(1);
    expect(reloaded.read).toEqual(['first-read', 'after']);
    expect(reloaded.connection.resumePoint?.seq).toBe(point!.seq + 2);
  });

  it('a page that names no point, or a point of another stream (the viewer started again), gets nothing again', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const first = await page(viewer);
    viewer.emit('clash-decision', decision('k1'));
    await tick();
    const fresh = await page(viewer);
    await tick();
    expect(fresh.read).toEqual([]);
    const other = await page(viewer, { resumeFrom: { stream: 'another-viewer-start', seq: 0 } });
    await tick();
    expect(other.read).toEqual([]);
    expect(first.read).toEqual(['k1']);
  });

  it('a resume sends only what the new page wants, and only the last MAX_RESUME_EVENTS', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const first = await page(viewer);
    const point = { stream: '', seq: 0 };
    viewer.emit('clash-decision', decision('k0'));
    await tick();
    Object.assign(point, first.connection.resumePoint, { seq: 0 });
    for (let i = 1; i <= MAX_RESUME_EVENTS + 5; i++) viewer.emit('clash-decision', decision(`k${i}`));
    const narrow = await connect(viewer, { wants: ['view.saved'], resumeFrom: point });
    const read: string[] = [];
    narrow.on('clash-decision', (d) => { read.push(d.legacyKey); });
    await tick();
    expect(read).toEqual([]);
    const wide = await page(viewer, { resumeFrom: point });
    await tick();
    expect(wide.read).toHaveLength(MAX_RESUME_EVENTS);
    expect(wide.read.at(-1)).toBe(`k${MAX_RESUME_EVENTS + 5}`);
  });

  it('a host that does not ask for it (a 2.0 host) sees no stream and no event numbers', async () => {
    const viewer = fakeViewer({ origin: ORIGIN });
    const channel = new MessageChannel();
    opened.push(channel.port1, channel.port2);
    const inbox: unknown[] = [];
    channel.port1.onmessage = ({ data }) => { inbox.push(data); };
    viewer.window.postMessage({ target: VIEWER_TAG, type: 'hello', protocol: { major: 2, minor: 0 } }, ORIGIN, [channel.port2 as unknown as PortLike]);
    await tick();
    viewer.emit('clash-decision', decision('k1'));
    await tick();
    expect(inbox).toEqual([
      { type: 'hello', protocol: { ...PROTOCOL_VERSION }, capabilities: expect.arrayContaining(['connection.resume']), clashRuns: 'on-submit' },
      { type: 'clash-decision', payload: decision('k1') },
    ]);
  });

  it('drops an event at or before the last number it read, so an event sent twice is read once', async () => {
    // A viewer that answers with a stream and then sends event 1 twice, then 2.
    const viewerWindow = {
      postMessage(message: unknown, _origin: string, transfer?: unknown[]) {
        const port = transfer?.[0] as PortLike;
        port.postMessage({ type: 'hello', protocol: { ...PROTOCOL_VERSION }, capabilities: ['clash.decisions', 'connection.resume'], clashRuns: 'on-submit', stream: 's1' });
        for (const seq of [1, 1, 2]) port.postMessage({ type: 'clash-decision', payload: decision(`k${seq}`), seq });
      },
    };
    const connection = await connectViewer({ viewer: viewerWindow, origin: ORIGIN, timeoutMs: 300, window: pageWindow().window });
    open.push(connection);
    const read: string[] = [];
    connection.on('clash-decision', (d) => { read.push(d.legacyKey); });
    await tick();
    expect(read).toEqual(['k1', 'k2']);
    expect(connection.resumePoint).toEqual({ stream: 's1', seq: 2 });
  });

  it('ignores a seq that is not a whole number of 1 or more: the event is read, and the count and the guard stay sound', async () => {
    const viewerWindow = {
      postMessage(_message: unknown, _origin: string, transfer?: unknown[]) {
        const port = transfer?.[0] as PortLike;
        port.postMessage({ type: 'hello', protocol: { ...PROTOCOL_VERSION }, capabilities: ['clash.decisions', 'connection.resume'], clashRuns: 'on-submit', stream: 's1', seq: 0 });
        port.postMessage({ type: 'clash-decision', payload: decision('k1'), seq: 1 });
        for (const seq of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, 0, -1]) port.postMessage({ type: 'clash-decision', payload: decision(`odd-${seq}`), seq });
        port.postMessage({ type: 'clash-decision', payload: decision('k1-again'), seq: 1 });
        port.postMessage({ type: 'clash-decision', payload: decision('k2'), seq: 2 });
      },
    };
    const connection = await connectViewer({ viewer: viewerWindow, origin: ORIGIN, timeoutMs: 300, window: pageWindow().window });
    open.push(connection);
    const read: string[] = [];
    connection.on('clash-decision', (d) => { read.push(d.legacyKey); });
    await tick();
    expect(read).toEqual(['k1', 'odd-NaN', 'odd-Infinity', 'odd-1.5', 'odd-0', 'odd--1', 'k2']);
    expect(connection.resumePoint).toEqual({ stream: 's1', seq: 2 });
  });
});
