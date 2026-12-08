/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The version 2 handshake on the real window-message bridge, over Node's
 * real MessageChannel: who may open a connection, what is refused on its own
 * port, and how a connection ends. Table-driven; the handle is a stub,
 * because these rules are about the transport.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MessagePort } from 'node:worker_threads';
import type { PortLike } from '@ifc-lite/host-protocol';
import { resetHostViewsForTests } from '@/lib/host-view/host-view-bridge';
import { startHostBridge, type BridgedHandle, type BridgeEnvironment } from './post-message-bridge';

const HOST = 'https://host.example';
const HELLO = { target: 'ifc-lite-viewer', type: 'hello', protocol: { major: 2, minor: 0 } };
const ALL = ['view.apply', 'view.capture', 'view.saved', 'clash.run', 'clash.decisions', 'connection.resume'];
/** The version the viewer answers with, pinned on the wire (not read from the package constant, so a wrong constant fails here). */
const OWN = { major: 2, minor: 1 };

let posted: Array<{ type: string; payload: unknown }>;
let deliver: (event: { origin: string; source: unknown; data: unknown; ports?: readonly PortLike[] }) => void;
let stop: () => void;
let decisionListener: ((event: unknown) => void) | null;
/** The host window: it clones what it is sent, as a real window's postMessage does (and throws when it cannot). */
const parent = { postMessage: (message: unknown) => { posted.push(structuredClone(message) as { type: string; payload: unknown }); } };
const env: BridgeEnvironment = { target: parent, listen: (listener) => { deliver = listener; return () => {}; } };
const handle: BridgedHandle = {
  applyView: async () => ({ applied: { models: [], hidden: 0, isolated: null }, missingModels: [], missingElements: 0, skippedElements: [] }),
  captureView: async () => { throw new Error('no renderer'); },
  onViewSaved: () => () => {},
  onClashRunComplete: () => () => {},
  onClashDecision: (listener) => { decisionListener = listener as (event: unknown) => void; return () => { decisionListener = null; }; },
  applyClashDecisions: (decisions) => decisions.length,
};
const DECISION = { legacyKey: 'r1|a|b', review: { status: 'accepted' }, attribution: 'no-run', findings: [], run: null };

/** The host's end of a fresh channel, with everything the viewer sends on it. */
/** Every port a test opened; an open MessagePort keeps Node's event loop (and the test file) alive. */
const opened: Array<{ close(): void }> = [];

function channel() {
  const { port1, port2 } = new MessageChannel();
  opened.push(port1, port2);
  const inbox: Array<Record<string, unknown>> = [];
  let closed = false;
  (port1 as unknown as MessagePort).on?.('close', () => { closed = true; });
  port1.onmessage = (event) => { inbox.push(event.data as Record<string, unknown>); };
  const until = async (test: () => boolean) => { for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 5)); };
  return {
    host: port1, viewerEnd: port2 as unknown as PortLike, inbox,
    get closed() { return closed; },
    /** Wait for the n-th message (or a little while, when none should come). */
    next: async (n = inbox.length + 1) => { await until(() => inbox.length >= n); return inbox[n - 1]; },
    settle: () => new Promise((r) => setTimeout(r, 30)),
    waitClosed: () => until(() => closed),
  };
}

function hello(ch: ReturnType<typeof channel>, data: unknown = HELLO, from: { origin?: string; source?: unknown } = {}) {
  deliver({ origin: from.origin ?? HOST, source: 'source' in from ? from.source : parent, data, ports: [ch.viewerEnd] });
}

beforeEach(() => {
  posted = [];
  resetHostViewsForTests();
  stop = startHostBridge({ origin: HOST }, handle, undefined, () => null, env);
});
afterEach(() => { stop(); for (const port of opened.splice(0)) port.close(); resetHostViewsForTests(); });

describe('host bridge v2: who may open a connection', () => {
  const ignored: Array<{ name: string; origin?: string; source?: unknown; data?: unknown }> = [
    { name: 'another origin', origin: 'https://evil.example' },
    { name: 'the right origin with a trailing slash', origin: `${HOST}/` },
    { name: 'another window at the right origin', source: {} },
    { name: 'a hello not addressed to the viewer', data: { type: 'hello', protocol: { major: 2, minor: 0 } } },
  ];
  for (const row of ignored) {
    it(`ignores a hello from ${row.name}: nothing on the port, nothing on the window`, async () => {
      const ch = channel();
      hello(ch, row.data ?? HELLO, row);
      await ch.settle();
      assert.deepEqual(ch.inbox, []);
      assert.deepEqual(posted.map((p) => p.type), ['ready']);
    });
  }

  const refused: Array<{ name: string; data: unknown; reason: string }> = [
    { name: 'another major', data: { ...HELLO, protocol: { major: 3, minor: 0 } }, reason: 'unsupported-major' },
    { name: 'version 1 as a major', data: { ...HELLO, protocol: { major: 1, minor: 0 } }, reason: 'unsupported-major' },
    { name: 'no protocol', data: { target: 'ifc-lite-viewer', type: 'hello' }, reason: 'malformed-hello' },
    { name: 'wants that is not a list', data: { ...HELLO, wants: 'all' }, reason: 'malformed-hello' },
    { name: 'a wants entry that is not a string', data: { ...HELLO, wants: ['clash.run', 42] }, reason: 'malformed-hello' },
    { name: 'a version with extra members but no minor', data: { ...HELLO, protocol: { major: 2, build: 'dev' } }, reason: 'malformed-hello' },
  ];
  for (const row of refused) {
    it(`refuses a hello with ${row.name} on its own port, then closes it`, async () => {
      const ch = channel();
      hello(ch, row.data);
      assert.deepEqual(await ch.next(1), { type: 'hello-refused', reason: row.reason, protocol: OWN });
      await ch.waitClosed();
      assert.equal(ch.closed, true);
      assert.equal(ch.inbox.length, 1, 'nothing else is posted');
    });
  }

  it('answers a hello of the same major (any minor, unknown members ignored) with its version and capabilities', async () => {
    const ch = channel();
    hello(ch, { ...HELLO, protocol: { major: 2, minor: 7, build: 'dev' }, fromANewerMinor: true });
    assert.deepEqual(await ch.next(1), { type: 'hello', protocol: OWN, capabilities: ALL, clashRuns: 'on-submit' });
  });

  it('lets a new hello from the host window replace the open connection: the old port hears bye and is closed', async () => {
    const first = channel();
    hello(first, { ...HELLO, connectionId: 'page-1' });
    await first.next(1);
    const second = channel();
    hello(second, { ...HELLO, connectionId: 'page-2' });
    assert.equal((await second.next(1)).type, 'hello');
    assert.deepEqual(await first.next(2), { type: 'bye' });
    await first.waitClosed();
    second.host.postMessage({ type: 'apply-clash-decisions', id: 1, payload: [] });
    assert.deepEqual(await second.next(2), { type: 'reply', id: 1, ok: true, result: { written: 0 } });
  });

  it('refuses a retry of the hello that opened the connection (same connectionId) and keeps the connection', async () => {
    const first = channel();
    hello(first, { ...HELLO, connectionId: 'attempt-1' });
    await first.next(1);
    const retry = channel();
    hello(retry, { ...HELLO, connectionId: 'attempt-1' });
    assert.deepEqual(await retry.next(1), { type: 'hello-refused', reason: 'already-connected', protocol: OWN });
    first.host.postMessage({ type: 'apply-clash-decisions', id: 1, payload: [] });
    assert.deepEqual(await first.next(2), { type: 'reply', id: 1, ok: true, result: { written: 0 } });
  });

  it('reconnects a reloaded host whose old port never reports closing (no close event, as in Firefox and Safari)', async () => {
    // The old page is gone without a bye; its port has no addEventListener, so the viewer cannot notice.
    const dead = channel();
    const silent: PortLike = { postMessage: (m) => dead.viewerEnd.postMessage(m), close: () => dead.viewerEnd.close(), onmessage: null };
    deliver({ origin: HOST, source: parent, data: HELLO, ports: [silent] });
    await dead.next(1);
    const reloaded = channel();
    hello(reloaded);
    assert.equal((await reloaded.next(1)).type, 'hello', 'not refused as already connected');
    decisionListener!(DECISION);
    assert.deepEqual(await reloaded.next(2), { type: 'clash-decision', payload: DECISION });
  });

  it('resumes a reloaded host: an event posted to the old page\'s dead port reaches the new page exactly once (#12106)', async () => {
    // The old page asked for numbered events; its port never reports closing, so the viewer cannot notice it is gone.
    const dead = channel();
    const silent: PortLike = { postMessage: (m) => dead.viewerEnd.postMessage(m), close: () => dead.viewerEnd.close(), onmessage: null };
    deliver({ origin: HOST, source: parent, data: { ...HELLO, resume: true }, ports: [silent] });
    const welcome = await dead.next(1);
    assert.equal(typeof welcome.stream, 'string');
    assert.equal(welcome.seq, 0, 'the head: nothing posted on a port yet');
    decisionListener!({ ...DECISION, legacyKey: 'k1' });
    assert.deepEqual(await dead.next(2), { type: 'clash-decision', payload: { ...DECISION, legacyKey: 'k1' }, seq: 1 });
    // The page reloads: nothing reads the old port any more. An event in the gap goes there, and not to the window.
    dead.host.onmessage = null;
    decisionListener!({ ...DECISION, legacyKey: 'k2' });
    await dead.settle();
    // The reloaded page names where the old one left off and gets the missed event once, after the viewer's hello.
    const reloaded = channel();
    hello(reloaded, { ...HELLO, resume: { stream: welcome.stream, seq: 1 } });
    assert.equal((await reloaded.next(1)).stream, welcome.stream);
    assert.deepEqual(await reloaded.next(2), { type: 'clash-decision', payload: { ...DECISION, legacyKey: 'k2' }, seq: 2 });
    decisionListener!({ ...DECISION, legacyKey: 'k3' });
    assert.deepEqual(await reloaded.next(3), { type: 'clash-decision', payload: { ...DECISION, legacyKey: 'k3' }, seq: 3 });
    await reloaded.settle();
    assert.equal(reloaded.inbox.length, 3, 'nothing sent twice');
    assert.deepEqual(posted.map((p) => p.type), ['ready'], 'the window got none of them');
  });

  it('a host page that reloads before reading anything resumes from the head it was given, not from before it', async () => {
    const earlier = channel();
    hello(earlier, { ...HELLO, resume: true });
    await earlier.next(1);
    decisionListener!({ ...DECISION, legacyKey: 'k1' });
    await earlier.next(2);
    const quiet = channel();
    const silent: PortLike = { postMessage: (m) => quiet.viewerEnd.postMessage(m), close: () => quiet.viewerEnd.close(), onmessage: null };
    deliver({ origin: HOST, source: parent, data: { ...HELLO, resume: true }, ports: [silent] });
    const welcome = await quiet.next(1);
    assert.equal(welcome.seq, 1);
    quiet.host.onmessage = null;
    decisionListener!({ ...DECISION, legacyKey: 'k2' });
    await quiet.settle();
    const reloaded = channel();
    hello(reloaded, { ...HELLO, resume: { stream: welcome.stream, seq: welcome.seq } });
    await reloaded.next(2);
    await reloaded.settle();
    assert.deepEqual(reloaded.inbox.slice(1), [{ type: 'clash-decision', payload: { ...DECISION, legacyKey: 'k2' }, seq: 2 }]);
  });

  it('a payload that cannot be copied takes no number; the window fallback is tried, fails the same way and is logged; the next event keeps the count', async () => {
    const ch = channel();
    hello(ch, { ...HELLO, resume: true });
    await ch.next(1);
    const throwing = { ...DECISION, get legacyKey(): string { throw new Error('unreadable'); } };
    const logged = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => { errors.push(String(args[0])); };
    try { decisionListener!(throwing); } finally { console.error = logged; }
    assert.deepEqual(errors, ['[host bridge] could not copy the event', '[host bridge] could not post clash-decision'], 'the port refused it, then the window fallback was tried and refused it too');
    assert.deepEqual(posted.map((p) => p.type), ['ready'], 'a real window clones, so it does not receive what cannot be cloned');
    decisionListener!({ ...DECISION, legacyKey: 'k1' });
    assert.deepEqual(await ch.next(2), { type: 'clash-decision', payload: { ...DECISION, legacyKey: 'k1' }, seq: 1 });
  });

  it('reads a payload once: a resend after a reload is the event as posted, even if a getter changes on a later read', async () => {
    const dead = channel();
    const silent: PortLike = { postMessage: (m) => dead.viewerEnd.postMessage(m), close: () => dead.viewerEnd.close(), onmessage: null };
    deliver({ origin: HOST, source: parent, data: { ...HELLO, resume: true }, ports: [silent] });
    const welcome = await dead.next(1);
    dead.host.onmessage = null;
    let reads = 0;
    decisionListener!({ ...DECISION, get legacyKey() { reads += 1; return reads === 1 ? 'first-read' : 'later-read'; } });
    await dead.settle();
    const reloaded = channel();
    hello(reloaded, { ...HELLO, resume: { stream: welcome.stream, seq: welcome.seq } });
    assert.equal(((await reloaded.next(2)).payload as { legacyKey: string }).legacyKey, 'first-read');
    assert.equal(reads, 1);
  });

  it('numbers nothing for a host that does not ask (a 2.0 host), and resumes nothing for another stream', async () => {
    const plain = channel();
    hello(plain);
    const welcome = await plain.next(1);
    assert.equal('stream' in welcome, false);
    assert.ok((welcome.capabilities as string[]).includes('connection.resume'));
    decisionListener!(DECISION);
    assert.deepEqual(await plain.next(2), { type: 'clash-decision', payload: DECISION });
    const other = channel();
    hello(other, { ...HELLO, resume: { stream: 'a-viewer-that-started-again', seq: 0 } });
    await other.next(1);
    await other.settle();
    assert.equal(other.inbox.length, 1, 'only the hello');
  });

  it('hands the backlog only to the first connection; after one ends, events go to the window alone', async () => {
    const first = channel();
    hello(first);
    await first.next(1);
    first.host.postMessage({ type: 'bye' });
    await first.settle();
    decisionListener!(DECISION); // no connection open: the window gets it
    const second = channel();
    hello(second);
    await second.next(1);
    await second.settle();
    assert.equal(second.inbox.length, 1, 'only the hello: the decision is not delivered a second time');
    assert.deepEqual(posted.map((p) => p.type), ['ready', 'clash-decision']);
  });

  it('answers a hello without a port exactly as version 1 always did: an unknown type, with its id echoed', async () => {
    deliver({ origin: HOST, source: parent, data: { ...HELLO, id: 7 } });
    deliver({ origin: HOST, source: parent, data: HELLO }); // no id either: the version 1 id error
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(posted.slice(1), [
      { source: 'ifc-lite-viewer', version: 1, type: 'reply', payload: { id: 7, ok: false, error: 'unknown message type "hello"' } },
      { source: 'ifc-lite-viewer', version: 1, type: 'reply', payload: { id: null, ok: false, error: 'id must be a non-empty string (at most 128 characters) or a finite number' } },
    ]);
  });
});

describe('host bridge v2: the connection', () => {
  it('sends events on the port instead of the window, and hands over events sent before the hello', async () => {
    decisionListener!(DECISION); // before any connection: the window gets it, and so will the next connection
    const ch = channel();
    hello(ch);
    await ch.next(1);
    assert.deepEqual(await ch.next(2), { type: 'clash-decision', payload: DECISION });
    decisionListener!({ ...DECISION, legacyKey: 'r2|a|b' });
    assert.deepEqual((await ch.next(3)).payload, { ...DECISION, legacyKey: 'r2|a|b' });
    assert.deepEqual(posted.map((p) => p.type), ['ready', 'clash-decision'], 'the window got only the decision made before the connection');
  });

  it('sends on the port only what the host wants; the rest still reaches the window', async () => {
    const ch = channel();
    hello(ch, { ...HELLO, wants: ['view.apply'] });
    await ch.next(1);
    decisionListener!(DECISION);
    await ch.settle();
    assert.equal(ch.inbox.length, 1);
    assert.deepEqual(posted.map((p) => p.type), ['ready', 'clash-decision']);
  });

  it('sends an event to the window when posting it on the port throws (a detached port); a payload nothing can clone is tested separately', async () => {
    const onPort: unknown[] = [];
    const throwing: PortLike = {
      onmessage: null,
      close() {},
      postMessage(data) {
        if ((data as { type?: string }).type === 'clash-decision') throw new Error('DataCloneError');
        onPort.push(data);
      },
    };
    deliver({ origin: HOST, source: parent, data: HELLO, ports: [throwing] });
    assert.equal((onPort[0] as { type: string }).type, 'hello');
    const logged = console.error;
    console.error = () => {};
    try { decisionListener!(DECISION); } finally { console.error = logged; }
    assert.deepEqual(posted.map((p) => p.type), ['ready', 'clash-decision'], 'the window got the event the port refused');
    assert.deepEqual(posted[1].payload, DECISION);
    assert.equal(onPort.length, 1, 'nothing else reached the port');
  });

  it('answers requests on the port, refusing malformed and unknown ones with the same words as version 1', async () => {
    const ch = channel();
    hello(ch);
    await ch.next(1);
    const requests: Array<[unknown, unknown]> = [
      [{ type: 'apply-clash-decisions', id: 'a', payload: [{ legacyKey: 'k', status: 'open' }] }, { type: 'reply', id: 'a', ok: true, result: { written: 1 } }],
      [{ type: 'capture-view', id: 2 }, { type: 'reply', id: 2, ok: false, error: 'no renderer' }],
      [{ type: 'capture-view', id: 3, payload: {} }, { type: 'reply', id: 3, ok: false, error: 'capture-view: takes no payload' }],
      [{ type: 'select', id: 4 }, { type: 'reply', id: 4, ok: false, error: 'unknown message type "select"' }],
      [{ type: 'capture-view' }, { type: 'reply', id: null, ok: false, error: 'id must be a non-empty string (at most 128 characters) or a finite number' }],
      ['capture-view', { type: 'reply', id: null, ok: false, error: 'a message must be an object' }],
    ];
    for (const [i, [request, reply]] of requests.entries()) {
      ch.host.postMessage(request);
      assert.deepEqual(await ch.next(i + 2), reply, JSON.stringify(request));
    }
  });

  it('ends on the host\'s bye, and then accepts a new hello', async () => {
    const first = channel();
    hello(first);
    await first.next(1);
    first.host.postMessage({ type: 'bye' });
    await first.settle();
    const second = channel();
    hello(second);
    assert.equal((await second.next(1)).type, 'hello');
  });

  it('ends when the host closes its port without a bye, and then accepts a new hello', async () => {
    const first = channel();
    hello(first);
    await first.next(1);
    first.host.close();
    await first.settle();
    // Before any new hello: the closed connection is gone, so the decision falls back to the window.
    decisionListener!(DECISION);
    assert.deepEqual(posted.map((p) => p.type), ['ready', 'clash-decision'], 'a closed port is noticed without a replacing hello');
    const second = channel();
    hello(second);
    assert.equal((await second.next(1)).type, 'hello');
    decisionListener!({ ...DECISION, legacyKey: 'r2|a|b' });
    assert.equal((await second.next(2)).type, 'clash-decision');
  });

  it('says bye and closes the port when the viewer stops', async () => {
    const ch = channel();
    hello(ch);
    await ch.next(1);
    stop();
    assert.deepEqual(await ch.next(2), { type: 'bye' });
    await ch.waitClosed();
    assert.equal(ch.closed, true);
    stop = () => {};
  });
});
