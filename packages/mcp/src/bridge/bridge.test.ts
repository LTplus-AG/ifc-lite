/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite-mcp --bridge` (#9523) against a fake tab (a `ws` client). The
 * numbered blocks are the acceptance cases from the issue's triage review:
 * read-only pairing rejects mutations, closing or replacing the tab fails
 * pending calls, a used pairing code cannot reconnect, and replies from an
 * earlier tab or session cannot answer a new request. Every bridge binds port
 * 0, so the tests never depend on a fixed port.
 */

import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { CallToolResult, JsonRpcMessage, JsonRpcResponse, ToolDefinition } from '../protocol/index.js';
import { startBridgeServer, type RunningBridge } from './run.js';
import { BridgeCloseCode, BRIDGE_STATUS_TOOL, parsePairingFragment, parseServerMessage, type BridgeServerMessage } from './bridge-protocol.js';
import {
  MUTATING_TOOL,
  READ_TOOL,
  connectTab,
  openSocket,
  pairTab,
  textResult,
  type FakeTab, tabTool } from '../test/bridge-fake-tab.js';

const running: RunningBridge[] = [];
const tabs: FakeTab[] = [];

afterEach(async () => {
  for (const t of tabs.splice(0)) t.ws.terminate();
  for (const r of running.splice(0)) await r.close();
});

interface Agent {
  bridge: RunningBridge['bridge'];
  notifications: JsonRpcMessage[];
  listTools(): Promise<string[]>;
  call(name: string, args?: Record<string, unknown>, id?: number): Promise<CallToolResult>;
  /** A call that may be cancelled: resolves null when no response is sent. */
  callRaw(name: string, args: Record<string, unknown>, id: number): Promise<JsonRpcResponse | null>;
  cancel(id: number): Promise<void>;
}

let nextId = 100;

/** A bridge on port 0 plus an initialised MCP client driving its server in-process. */
async function startAgent(opts: { readOnly?: boolean; tuning?: Parameters<typeof startBridgeServer>[0]['tuning'] } = {}): Promise<Agent> {
  const r = await startBridgeServer({ version: '0.0.0-test', port: 0, readOnly: opts.readOnly ?? false, tuning: opts.tuning });
  running.push(r);
  const notifications: JsonRpcMessage[] = [];
  r.server.attach({ send: (m) => { notifications.push(m); } });
  await r.server.handleMessage({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-agent', version: '1' } },
  });
  const request = async (method: string, params: unknown, id = nextId++): Promise<JsonRpcResponse> => {
    const res = await r.server.handleMessage({ jsonrpc: '2.0', id, method, params });
    if (!res) throw new Error(`no response to ${method}`);
    return res;
  };
  return {
    bridge: r.bridge,
    notifications,
    async listTools() {
      const res = await request('tools/list', {});
      if (!('result' in res)) throw new Error(JSON.stringify(res));
      return (res.result as { tools: ToolDefinition[] }).tools.map((t) => t.name);
    },
    async call(name, args = {}, id) {
      const res = await request('tools/call', { name, arguments: args }, id);
      if (!('result' in res)) throw new Error(JSON.stringify(res));
      return res.result as CallToolResult;
    },
    callRaw(name, args, id) {
      return r.server.handleMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    },
    async cancel(id) {
      await r.server.handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
    },
  };
}

function code(result: CallToolResult): unknown {
  return result.structuredContent?.code;
}

function reason(result: CallToolResult): unknown {
  return (result.structuredContent?.details as { reason?: unknown } | undefined)?.reason;
}

async function pair(agent: Agent, extra: Partial<Parameters<typeof pairTab>[0]> = {}) {
  const paired = await pairTab({ port: agent.bridge.port, code: agent.bridge.pairingCode(), ...extra });
  tabs.push(paired.tab);
  return paired;
}

it('#11029: the legacy parser and union require explicit opt-in for acknowledgement frames', () => {
  expectTypeOf<BridgeServerMessage['type']>().toEqualTypeOf<'welcome' | 'call' | 'a2ui-surface' | 'cancel' | 'error'>();
  const frame = JSON.stringify({ type: 'result-ack', sessionId: 'session', id: 'c1', accepted: true });
  expectTypeOf<ReturnType<typeof parseServerMessage>>().toEqualTypeOf<import('./bridge-protocol.js').ParseResult<BridgeServerMessage>>();
  expect(parseServerMessage(frame).ok).toBe(false);
  expect(parseServerMessage(frame, { resultAck: true })).toEqual({
    ok: true, value: { type: 'result-ack', sessionId: 'session', id: 'c1', accepted: true },
  });
});

it('#11029: acknowledges only accepted intact results for the negotiated session', async () => {
  const agent = await startAgent();
  const { tab, welcome } = await pair(agent, { resultAck: true });
  expect(welcome.resultAck).toBe(true);
  const reply = (id: string, result: unknown) => tab.sendRaw({
    type: 'result', sessionId: welcome.sessionId, id, resultAck: true, result,
  });

  const received = agent.call(tabTool(READ_TOOL.name));
  const first = await tab.next('call');
  reply(first.id, textResult('retained token'));
  expect((await received).content).toEqual([{ type: 'text', text: 'retained token' }]);
  expect(await tab.next('result-ack')).toMatchObject({ id: first.id, accepted: true });

  const cancelled = agent.callRaw(tabTool(READ_TOOL.name), {}, 987);
  const second = await tab.next('call');
  await agent.cancel(987);
  await tab.next('cancel');
  reply(second.id, textResult('expired token'));
  expect(await tab.next('result-ack')).toMatchObject({ id: second.id, accepted: false });
  // A cancelled request gets no response (MCP cancellation, via the SDK).
  expect(await cancelled).toBeNull();

  const malformed = agent.call(tabTool(READ_TOOL.name));
  const third = await tab.next('call');
  reply(third.id, { content: 'invalid' });
  expect(await tab.next('result-ack')).toMatchObject({ id: third.id, accepted: false });
  expect((await malformed).isError).toBe(true);
});

describe('1. read-only pairing', () => {
  it('neither lists nor forwards a mutating tool', async () => {
    const agent = await startAgent();
    const { tab, welcome } = await pair(agent, { permission: 'read-only' });
    expect(welcome.permission).toBe('read-only');

    expect(await agent.listTools()).toEqual([BRIDGE_STATUS_TOOL, tabTool(READ_TOOL.name)]);

    const refused = await agent.call(tabTool(MUTATING_TOOL.name), { id: 1, value: 'x' });
    expect(refused.isError).toBe(true);
    expect(code(refused)).toBe('READ_ONLY');

    // The next call the tab sees is the read call: the mutating one never left the bridge.
    const pending = agent.call(tabTool(READ_TOOL.name), { type: 'IfcWall' });
    const call = await tab.next('call');
    expect(call.name).toBe(READ_TOOL.name);
    tab.reply(welcome.sessionId, call.id, textResult('3 walls'));
    expect((await pending).content).toEqual([{ type: 'text', text: '3 walls' }]);
    expect(tab.calls().map((c) => c.name)).toEqual([READ_TOOL.name]);
  });

  it('treats --read-only as a ceiling the tab cannot raise', async () => {
    const agent = await startAgent({ readOnly: true });
    const { tab, welcome } = await pair(agent, { permission: 'read-write' });
    expect(welcome.permission).toBe('read-only');
    expect(welcome.readOnlyCeiling).toBe(true);
    expect(await agent.listTools()).not.toContain(tabTool(MUTATING_TOOL.name));

    tab.sendRaw({ type: 'update', sessionId: welcome.sessionId, permission: 'read-write' });
    await new Promise((r) => setTimeout(r, 50));
    expect(await agent.listTools()).not.toContain(tabTool(MUTATING_TOOL.name));
    const refused = await agent.call(tabTool(MUTATING_TOOL.name), { id: 1, value: 'x' });
    expect(code(refused)).toBe('READ_ONLY');
    expect(tab.calls()).toEqual([]);
  });

  it('lists and forwards mutating tools once the tab allows changes, and says so', async () => {
    const agent = await startAgent();
    const { tab, welcome } = await pair(agent, { permission: 'read-only' });
    const before = agent.notifications.length;
    tab.sendRaw({ type: 'update', sessionId: welcome.sessionId, permission: 'read-write' });
    await expect.poll(() => agent.notifications.length).toBeGreaterThan(before);
    expect(agent.notifications.at(-1)).toMatchObject({ method: 'notifications/tools/list_changed' });
    expect(await agent.listTools()).toContain(tabTool(MUTATING_TOOL.name));

    const pending = agent.call(tabTool(MUTATING_TOOL.name), { id: 7, value: 'EI30' });
    const call = await tab.next('call');
    expect(call).toMatchObject({ name: MUTATING_TOOL.name, arguments: { id: 7, value: 'EI30' } });
    tab.reply(welcome.sessionId, call.id, textResult('ok'));
    expect((await pending).isError).toBeUndefined();
  });
});

describe('MCP tool annotations from the tab\'s readOnly flag', () => {
  it('lists readOnlyHint/destructiveHint and the tab\'s title, and marks bridge_status read-only', async () => {
    const agent = await startAgent();
    await pair(agent, { permission: 'read-write' });
    const res = await running.at(-1)!.server.handleMessage({ jsonrpc: '2.0', id: 9000, method: 'tools/list', params: {} });
    const tools = ((res as { result: { tools: ToolDefinition[] } }).result.tools);
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get(BRIDGE_STATUS_TOOL)?.annotations).toEqual({ readOnlyHint: true });
    expect(byName.get(tabTool(READ_TOOL.name))).toMatchObject({ title: 'Query entities', annotations: { readOnlyHint: true } });
    expect(byName.get(tabTool(MUTATING_TOOL.name))?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(byName.get(tabTool(MUTATING_TOOL.name))).not.toHaveProperty('title');
  });
});

describe('2. closing or replacing the tab fails pending calls', () => {
  it('fails a pending call as soon as the tab closes', async () => {
    // A 10-minute call timeout: the call can only end inside the test's own
    // timeout through the close path, so no wall-clock bound is needed.
    const agent = await startAgent({ tuning: { callTimeoutMs: 600_000 } });
    const { tab } = await pair(agent);
    const pending = agent.call(tabTool(READ_TOOL.name), {});
    await tab.next('call');
    tab.close();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(code(result)).toBe('VIEWER_NOT_CONNECTED');
    expect(reason(result)).toBe('disconnected');
    const afterClose = await agent.listTools();
    expect(afterClose[0]).toBe(BRIDGE_STATUS_TOOL);
    expect(afterClose).toContain(tabTool('query_entities'));
    expect(afterClose).not.toContain(tabTool(MUTATING_TOOL.name));
  });

  it('fails the old tab\'s pending call when a new tab replaces it, and closes the old socket', async () => {
    const agent = await startAgent();
    const { tab: oldTab } = await pair(agent);
    const pending = agent.call(tabTool(READ_TOOL.name), {});
    await oldTab.next('call');

    // A replacement needs a code the user asked for; none is live while paired.
    const status = await agent.call(BRIDGE_STATUS_TOOL, { pair_new_tab: true });
    const fresh = status.structuredContent?.pairingCode as string;
    const { tab: newTab, welcome } = await pair(agent, { code: fresh });

    const result = await pending;
    expect(code(result)).toBe('VIEWER_NOT_CONNECTED');
    expect(reason(result)).toBe('replaced');
    expect(await oldTab.next('error')).toMatchObject({ code: 'REPLACED' });
    expect(await oldTab.closed()).toBe(BridgeCloseCode.REPLACED);

    const next = agent.call(tabTool(READ_TOOL.name), {});
    const call = await newTab.next('call');
    newTab.reply(welcome.sessionId, call.id, textResult('from the new tab'));
    expect((await next).content).toEqual([{ type: 'text', text: 'from the new tab' }]);
  });

  it('times out a call the tab never answers and tells the tab to stop', async () => {
    const agent = await startAgent({ tuning: { callTimeoutMs: 100 } });
    const { tab } = await pair(agent);
    const result = await agent.call(tabTool(READ_TOOL.name), {});
    expect(code(result)).toBe('TIMEOUT');
    const call = tab.calls()[0];
    expect(await tab.next('cancel')).toMatchObject({ id: call.id, reason: 'timeout' });
  });

  it('forwards an MCP cancellation to the tab', async () => {
    const agent = await startAgent();
    const { tab } = await pair(agent);
    const pending = agent.callRaw(tabTool(READ_TOOL.name), {}, 4242);
    const call = await tab.next('call');
    await agent.cancel(4242);
    expect(await pending).toBeNull();
    expect(await tab.next('cancel')).toMatchObject({ id: call.id, reason: 'cancelled' });
  });
});

describe('3. pairing codes', () => {
  it('refuses a code that was already used, even after the tab is gone', async () => {
    const agent = await startAgent();
    const used = agent.bridge.pairingCode();
    const { tab } = await pair(agent, { code: used });
    tab.close();
    await tab.closed();
    await expect.poll(() => agent.bridge.tab()).toBeNull();

    const again = await connectTab({ port: agent.bridge.port, code: used });
    tabs.push(again);
    expect(await again.next('error')).toMatchObject({ code: 'PAIRING_FAILED' });
    expect(await again.closed()).toBe(BridgeCloseCode.PAIRING_FAILED);
    expect(agent.bridge.pairingCode()).not.toBe(used);
  });

  it('refuses every code while a tab is paired and none was asked for', async () => {
    const agent = await startAgent();
    const used = agent.bridge.pairingCode();
    await pair(agent, { code: used });
    const intruder = await connectTab({ port: agent.bridge.port, code: used });
    tabs.push(intruder);
    expect(await intruder.closed()).toBe(BridgeCloseCode.PAIRING_FAILED);
    expect(agent.bridge.tab()).not.toBeNull();
  });

  it('refuses a wrong code and accepts the right one with any case and separators', async () => {
    const agent = await startAgent();
    const wrong = await connectTab({ port: agent.bridge.port, code: 'AAAAA-AAAAA-AAAAA-AAAAA' });
    tabs.push(wrong);
    expect(await wrong.closed()).toBe(BridgeCloseCode.PAIRING_FAILED);
    const sloppy = agent.bridge.pairingCode().toLowerCase().replace(/-/g, ' ');
    const { welcome } = await pair(agent, { code: sloppy });
    expect(welcome.sessionId).toMatch(/[0-9a-f-]{36}/);
  });

  it('defers comparisons after a wrong code but never retires the user\'s code (rotation denial)', async () => {
    const agent = await startAgent({ tuning: { pairingBackoffBaseMs: 50, pairingBackoffMaxMs: 200 } });
    const original = agent.bridge.pairingCode();
    expect(agent.bridge.pairingStats().delayMs).toBe(0);
    for (let i = 0; i < 4; i++) {
      const t = await connectTab({ port: agent.bridge.port, code: `WRONG-${i}` });
      tabs.push(t);
      expect(await t.closed(3000)).toBe(BridgeCloseCode.PAIRING_FAILED);
    }
    // 4 failures: 50, 100, 200, capped at 200. Counted, not timed.
    expect(agent.bridge.pairingStats()).toMatchObject({ attempts: 4, delayMs: 200, deferred: 0 });
    expect(agent.bridge.pairingCode()).toBe(original);
    await pair(agent, { code: original });
    // A success resets the gate.
    expect(agent.bridge.pairingStats()).toMatchObject({ attempts: 5, delayMs: 0, deferred: 0 });
  });

  it('does not feed the gate with attempts made while a tab is paired', async () => {
    const agent = await startAgent();
    const { tab } = await pair(agent);
    for (let i = 0; i < 6; i++) {
      const t = await connectTab({ port: agent.bridge.port, code: 'ANY' });
      tabs.push(t);
      expect(await t.closed()).toBe(BridgeCloseCode.PAIRING_FAILED);
    }
    tab.close();
    await expect.poll(() => agent.bridge.tab()).toBeNull();
    // Only the one real comparison (the pairing) was counted, and nothing is deferred.
    expect(agent.bridge.pairingStats()).toMatchObject({ attempts: 1, delayMs: 0, deferred: 0 });
  });

  it('rejects a protocol version mismatch without using up the code', async () => {
    const agent = await startAgent();
    const live = agent.bridge.pairingCode();
    const old = await connectTab({ port: agent.bridge.port, code: live, protocol: 999 });
    tabs.push(old);
    expect(await old.next('error')).toMatchObject({ code: 'PROTOCOL_VERSION_MISMATCH' });
    expect(await old.closed()).toBe(BridgeCloseCode.PROTOCOL_VERSION_MISMATCH);
    await pair(agent, { code: live });
  });

  it('closes a socket that never says hello', async () => {
    const agent = await startAgent({ tuning: { handshakeTimeoutMs: 100 } });
    const opened = await openSocket({ port: agent.bridge.port, origin: 'https://ifclite.com' });
    if (!('tab' in opened)) throw new Error('refused');
    tabs.push(opened.tab);
    expect(await opened.tab.closed()).toBe(BridgeCloseCode.HANDSHAKE_TIMEOUT);
  });
});

describe('4. replies from an earlier tab or session cannot answer a new request', () => {
  it('ignores a stale session id, an unknown id, an earlier call id and a duplicate', async () => {
    const agent = await startAgent();
    const { tab: first, welcome: firstWelcome } = await pair(agent);
    const abandoned = agent.call(tabTool(READ_TOOL.name), {});
    const oldCall = await first.next('call');
    const status = await agent.call(BRIDGE_STATUS_TOOL, { pair_new_tab: true });
    const { tab: second, welcome } = await pair(agent, { code: status.structuredContent?.pairingCode as string });
    expect(reason(await abandoned)).toBe('replaced');
    expect(welcome.sessionId).not.toBe(firstWelcome.sessionId);

    const current = agent.call(tabTool(READ_TOOL.name), {});
    const call = await second.next('call');
    expect(call.id).not.toBe(oldCall.id);

    // Each of these would answer `current` if the bridge matched loosely.
    second.reply(firstWelcome.sessionId, call.id, textResult('stale session'));
    second.reply(welcome.sessionId, oldCall.id, textResult('earlier call'));
    second.reply(welcome.sessionId, 'c999999', textResult('unknown id'));
    second.reply(welcome.sessionId, call.id, textResult('the real answer'));
    second.reply(welcome.sessionId, call.id, textResult('duplicate'));
    expect((await current).content).toEqual([{ type: 'text', text: 'the real answer' }]);

    // The duplicate must not be waiting to answer the next call either.
    const following = agent.call(tabTool(READ_TOOL.name), {});
    const nextCall = await second.next('call');
    second.reply(welcome.sessionId, nextCall.id, textResult('second answer'));
    expect((await following).content).toEqual([{ type: 'text', text: 'second answer' }]);
  });

  it('fails a call at once when the tab answers it with a malformed result', async () => {
    const agent = await startAgent();
    const { tab, welcome } = await pair(agent);
    const pending = agent.call(tabTool(READ_TOOL.name), {});
    const call = await tab.next('call');
    tab.sendRaw({ type: 'result', sessionId: welcome.sessionId, id: call.id, result: { content: 'not an array' } });
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(reason(result)).toBe('malformed-result');
  });
});

describe('5. upgrade guards', () => {
  it('refuses a disallowed or missing Origin before the socket opens', async () => {
    const agent = await startAgent();
    const port = agent.bridge.port;
    expect(await openSocket({ port, origin: 'https://evil.example' })).toEqual({ status: 403 });
    expect(await openSocket({ port, origin: 'http://ifclite.com' })).toEqual({ status: 403 });
    expect(await openSocket({ port })).toEqual({ status: 403 });
  });

  it('refuses a Host that is not loopback on the bridge port (DNS rebinding)', async () => {
    const agent = await startAgent();
    const port = agent.bridge.port;
    const origin = 'https://ifclite.com';
    expect(await openSocket({ port, origin, host: `evil.example:${port}` })).toEqual({ status: 403 });
    expect(await openSocket({ port, origin, host: `127.0.0.1:${port + 1}` })).toEqual({ status: 403 });
    expect(await openSocket({ port, origin, host: '127.0.0.1' })).toEqual({ status: 403 });
    const ok = await openSocket({ port, origin, host: `localhost:${port}` });
    expect('tab' in ok).toBe(true);
    if ('tab' in ok) tabs.push(ok.tab);
  });

  it('allows the --bridge-viewer-url origin and --allow-origin extras', async () => {
    const r = await startBridgeServer({
      version: '0', port: 0, readOnly: false,
      viewerUrl: 'http://localhost:5173/viewer', extraOrigins: ['https://staging.example.test'],
    });
    running.push(r);
    const port = r.bridge.port;
    for (const origin of ['http://localhost:5173', 'https://staging.example.test']) {
      const ok = await openSocket({ port, origin });
      expect('tab' in ok).toBe(true);
      if ('tab' in ok) tabs.push(ok.tab);
    }
    expect(await openSocket({ port, origin: 'https://ifclite.com' })).toEqual({ status: 403 });
  });
});

describe('6. no connected viewer', () => {
  it('lists bridge_status and static tab_* tools and fails any tab_* call at once', async () => {
    // With a 10-minute call timeout, only the immediate path can answer in time.
    const agent = await startAgent({ tuning: { callTimeoutMs: 600_000 } });
    const listed = await agent.listTools();
    expect(listed[0]).toBe(BRIDGE_STATUS_TOOL);
    expect(listed).toContain('tab_query_entities');
    expect(listed).toContain('tab_model_info');
    const result = await agent.call('tab_query_entities', { type: 'IfcWall' });
    expect(result.isError).toBe(true);
    expect(code(result)).toBe('VIEWER_NOT_CONNECTED');
    expect(reason(result)).toBe('no-viewer');
    expect((result.content[0] as { text: string }).text).toMatch(/viewer not connected/i);
  });

  it('bridge_status returns the code and a link with port and code in the fragment only', async () => {
    const agent = await startAgent();
    const status = await agent.call(BRIDGE_STATUS_TOOL, {});
    const sc = status.structuredContent as { state: string; pairingCode: string; pairingUrl: string; port: number };
    expect(sc.state).toBe('unpaired');
    expect(sc.port).toBe(agent.bridge.port);
    const url = new URL(sc.pairingUrl);
    expect(url.origin).toBe('https://ifclite.com');
    expect(url.search).toBe('');
    expect(parsePairingFragment(url.hash)).toEqual({ protocol: 1, port: agent.bridge.port, code: sc.pairingCode });
    expect((status.content[0] as { text: string }).text).toContain(sc.pairingUrl);

    // The code it hands out is the one that pairs.
    await pair(agent, { code: sc.pairingCode });
    const paired = await agent.call(BRIDGE_STATUS_TOOL, {});
    expect(paired.structuredContent).toMatchObject({ state: 'paired', viewer: { permission: 'read-only', toolCount: 2 } });
    expect(paired.structuredContent?.pairingCode).toBeUndefined();
  });

  it('notifies tools/list_changed on connect and disconnect', async () => {
    const agent = await startAgent();
    const changed = () => agent.notifications.filter((n) => 'method' in n && n.method === 'notifications/tools/list_changed').length;
    const { tab } = await pair(agent);
    expect(changed()).toBe(1);
    tab.close();
    await expect.poll(changed).toBe(2);
  });
});

it('delivers validated A2UI to a capable paired tab and waits for its result', async () => {
  const agent = await startAgent({ readOnly: true });
  const spec = { surfaceId: 'floor', sections: [{ kind: 'text', text: 'Floor results' }] };
  expect(code(await agent.call('tab_show_ui', { spec }))).toBe('VIEWER_NOT_CONNECTED');
  await pair(agent);
  expect(await agent.listTools()).not.toContain('tab_show_ui');
  const { tab, welcome } = await pair(agent, { code: agent.bridge.rotatePairingCode(), a2uiSurface: true });
  expect(await agent.listTools()).toContain('tab_show_ui');
  expect(code(await agent.call('tab_show_ui', { messages: [{ version: '1.0', createSurface: {} }] }))).toBe('INVALID_INPUT');
  expect(tab.received.some(frame => frame.type === 'a2ui-surface')).toBe(false);
  const delivery = agent.call('tab_show_ui', { title: 'Results', spec });
  const frame = await tab.next('a2ui-surface');
  expect(frame).toMatchObject({
    sessionId: welcome.sessionId,
    surface: { title: 'Results', messages: [{ version: '1.0', createSurface: { surfaceId: 'floor' } }] },
  });
  // The title labels the viewer's panel only; the card does not repeat it.
  expect(JSON.stringify(frame.surface.messages)).not.toContain('Results');
  tab.reply(welcome.sessionId, frame.id, textResult('Delivered'));
  await expect(delivery).resolves.toEqual(textResult('Delivered'));

  const rawDelivery = agent.call('tab_show_ui', { messages: frame.surface.messages });
  const rawFrame = await tab.next('a2ui-surface');
  expect(rawFrame.surface).toEqual({ messages: frame.surface.messages });
  tab.reply(welcome.sessionId, rawFrame.id, textResult('Delivered'));
  await expect(rawDelivery).resolves.toEqual(textResult('Delivered'));
});
