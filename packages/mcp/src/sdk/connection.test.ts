/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Both protocol eras on one connection (in-process and stdio): a 2026-07-28
 * request names its revision in `_meta` and is served without initialize,
 * while a 2025 client still opens with initialize and keeps logging/setLevel.
 */

import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  MCPServer,
  PROTOCOL_VERSION,
  StdioTransport,
  ToolRegistry,
  buildDefaultPromptRegistry,
  buildDefaultResourceRegistry,
  type JsonRpcMessage,
  type Tool,
} from '../index.js';

type Reply = { id?: string | number | null; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } } | null;

const MODERN = '2026-07-28';
const envelope = (extra: Record<string, unknown> = {}) => ({
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'modern-test', version: '1' },
  ...extra,
});

function build() {
  const tools = new ToolRegistry();
  let aborted = false;
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  tools.register({
    name: 'step', description: 'Reports progress, then answers.', scope: 'read', inputSchema: { type: 'object' },
    handler: (_input, ctx) => {
      ctx.progress.report(1, 'half', 2);
      return { content: [{ type: 'text', text: 'done' }] };
    },
  } satisfies Tool);
  tools.register({
    name: 'wait', description: 'Waits until cancelled.', scope: 'read', inputSchema: { type: 'object' },
    handler: (_input, ctx) => new Promise((resolve) => {
      markStarted();
      ctx.signal.addEventListener('abort', () => {
        aborted = true;
        resolve({ content: [{ type: 'text', text: 'aborted' }] });
      });
    }),
  } satisfies Tool);
  const server = new MCPServer({ version: '0.0.0-test', tools, resources: buildDefaultResourceRegistry(), prompts: buildDefaultPromptRegistry() });
  const sent: JsonRpcMessage[] = [];
  server.attach({ send: (m) => { sent.push(m); } });
  let id = 1;
  const legacy = (method: string, params?: unknown) =>
    server.handleMessage({ jsonrpc: '2.0', id: id++, method, ...(params !== undefined ? { params } : {}) }) as Promise<Reply>;
  const modern = (method: string, params: Record<string, unknown> = {}, meta: Record<string, unknown> = envelope()) =>
    server.handleMessage({ jsonrpc: '2.0', id: id++, method, params: { ...params, _meta: meta } }) as Promise<Reply>;
  return { server, sent, legacy, modern, aborted: () => aborted, started };
}

describe('2026-07-28 requests without initialize', () => {
  it('server/discover lists 2026-07-28 and advertises no change notifications or logging', async () => {
    const { modern } = build();
    const reply = await modern('server/discover');
    expect(reply?.result?.supportedVersions).toEqual([MODERN]);
    // subscriptions/listen is not served and log lines are not forwarded to these clients.
    expect(reply?.result?.capabilities).toEqual({ tools: {}, resources: {}, prompts: {} });
    expect(reply?.result?._meta).toMatchObject({ 'io.modelcontextprotocol/serverInfo': { name: 'ifc-lite-mcp' } });
  });

  it('serves tools/list and tools/call, and sends progress for the call', async () => {
    const { modern, sent } = build();
    const list = await modern('tools/list');
    expect((list?.result?.tools as Array<{ name: string }> | undefined)?.map((t) => t.name)).toEqual(['step', 'wait']);
    expect(list?.result?.resultType).toBe('complete');
    const call = await modern('tools/call', { name: 'step', arguments: {} }, envelope({ progressToken: 'p1' }));
    expect(call?.result?.content).toEqual([{ type: 'text', text: 'done' }]);
    expect(sent).toEqual([{ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'p1', progress: 1, total: 2, message: 'half' } }]);
  });

  it('answers the methods 2026-07-28 removed with -32601', async () => {
    const { modern } = build();
    for (const [method, params] of [
      ['logging/setLevel', { level: 'debug' }],
      ['ping', {}],
      ['resources/subscribe', { uri: 'ifc-lite://viewer/selection' }],
      ['initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } }],
    ] as const) {
      expect((await modern(method, params))?.error?.code, method).toBe(-32601);
    }
  });

  it('refuses an incomplete envelope with -32602 and an unknown revision with -32022', async () => {
    const { modern } = build();
    const incomplete = await modern('tools/list', {}, { 'io.modelcontextprotocol/protocolVersion': MODERN });
    expect(incomplete?.error?.code).toBe(-32602);
    expect(incomplete?.error?.message).toContain('clientCapabilities');
    const unknown = await modern('tools/list', {}, envelope({ 'io.modelcontextprotocol/protocolVersion': '2099-01-01' }));
    expect(unknown?.error).toMatchObject({ code: -32022, data: { requested: '2099-01-01', supported: [MODERN] } });
    // A 2025 revision never had an envelope.
    const legacyClaim = await modern('tools/list', {}, envelope({ 'io.modelcontextprotocol/protocolVersion': '2025-11-25' }));
    expect(legacyClaim?.error?.code).toBe(-32022);
  });

  it('cancels a call on notifications/cancelled, with or without an envelope', async () => {
    for (const meta of [undefined, envelope()]) {
      const { server, modern, aborted } = build();
      const pending = modern('tools/call', { name: 'wait', arguments: {} });
      const id = 1;
      await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'stop', ...(meta && { _meta: meta }) } });
      // The SDK sends no response for a cancelled request.
      expect(await pending).toBeNull();
      expect(aborted()).toBe(true);
    }
  });

  it('an envelope-less cancel for request id 0 reaches the 2026-07-28 request (PR #12105 review)', async () => {
    const { server, aborted, started } = build();
    const pending = server.handleMessage({ jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'wait', arguments: {}, _meta: envelope() } });
    await started;
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 0 } });
    expect(await pending).toBeNull();
    expect(aborted()).toBe(true);
  });

  it('an envelope-less cancel whose id both eras use goes to the 2025 request', async () => {
    const { server, aborted } = build();
    await server.handleMessage({ jsonrpc: '2.0', id: 'i', method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    const modernCall = server.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'wait', arguments: {}, _meta: envelope() } });
    const legacyCall = server.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'wait', arguments: {} } });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
    expect(await legacyCall).toBeNull();
    expect(aborted()).toBe(true);
    // The 2026-07-28 call is still running; its own enveloped cancel ends it.
    const still = await Promise.race([modernCall.then(() => 'settled'), new Promise((r) => setTimeout(() => r('pending'), 20))]);
    expect(still).toBe('pending');
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7, _meta: envelope() } });
    expect(await modernCall).toBeNull();
  });

  it('a sessionless request whose client already left is not run and settles at once', async () => {
    const { server, started } = build();
    const gone = new AbortController();
    gone.abort();
    const reply = await server.handleStateless({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait', arguments: {}, _meta: envelope() } }, null, gone.signal);
    expect(reply).toBeNull();
    // The tool never started, so nothing was left running for nobody.
    const entered = await Promise.race([started.then(() => true), new Promise((r) => setTimeout(() => r(false), 50))]);
    expect(entered).toBe(false);
  });

  it('detach ends 2026-07-28 calls in flight, and the tool sees the abort', async () => {
    const { server, modern, aborted, started } = build();
    const pending = modern('tools/call', { name: 'wait', arguments: {} });
    await started;
    server.detach();
    expect((await pending)?.error?.code).toBe(-32603);
    for (let i = 0; i < 50 && !aborted(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(aborted()).toBe(true);
  });
});

describe('2025 clients next to 2026-07-28', () => {
  it('still need initialize, which never negotiates 2026-07-28', async () => {
    const { legacy, modern } = build();
    // A 2026-07-28 request first does not open the 2025 connection.
    await modern('tools/list');
    expect((await legacy('tools/list'))?.error?.code).toBe(-32600);
    const init = await legacy('initialize', { protocolVersion: MODERN, capabilities: {}, clientInfo: { name: 't', version: '0' } });
    // A literal, not PROTOCOL_VERSION: the fallback must stay a 2025 revision whatever that constant says.
    expect(init?.result?.protocolVersion).toBe('2025-11-25');
    expect(init?.result?.capabilities).toMatchObject({ tools: { listChanged: true }, resources: { subscribe: true, listChanged: true }, logging: {} });
    expect((await legacy('tools/list'))?.result?.tools).toHaveLength(2);
  });

  it('keep logging/setLevel; log lines reach only them', async () => {
    const { server, legacy, modern, sent } = build();
    await legacy('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } });
    expect((await legacy('logging/setLevel', { level: 'info' }))?.result).toEqual({});
    await modern('tools/list');
    server.logger.log('info', 'hello');
    expect(sent.filter((m) => 'method' in m && m.method === 'notifications/message')).toHaveLength(1);
  });
});

describe('both eras over stdio', () => {
  it('answers a server/discover probe and a 2025 initialize on the same pipe', async () => {
    const { server } = build();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let text = '';
    stdout.on('data', (chunk) => { text += String(chunk); });
    const transport = new StdioTransport({ stdin, stdout });
    await transport.connect(server);
    const replies = () => text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as NonNullable<Reply>);
    const until = async (count: number) => { while (replies().length < count) await new Promise((r) => setImmediate(r)); };
    try {
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'd', method: 'server/discover', params: { _meta: envelope() } }) + '\n');
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'm', method: 'tools/call', params: { name: 'step', arguments: {}, _meta: envelope() } }) + '\n');
      await until(2);
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'i', method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } } }) + '\n');
      stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'l', method: 'tools/list' }) + '\n');
      await until(4);
      const byId = new Map(replies().map((r) => [r.id, r]));
      expect(byId.get('d')?.result?.supportedVersions).toEqual([MODERN]);
      expect(byId.get('m')?.result?.content).toEqual([{ type: 'text', text: 'done' }]);
      expect(byId.get('i')?.result?.protocolVersion).toBe('2025-11-25');
      expect(byId.get('l')?.result?.tools).toHaveLength(2);
    } finally {
      transport.close();
    }
  });
});
