/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Streamable HTTP serving both protocol eras on one endpoint. A 2026-07-28
 * request carries no session: it is served by one MCPServer per principal,
 * so the same token sees the models it loaded and another token never does.
 * 2025 clients keep their Mcp-Session-Id sessions.
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMCPServer, ToolRegistry, buildDefaultPromptRegistry, buildDefaultResourceRegistry, type MCPServer, type Tool } from '../index.js';
import type { AuthScope } from '../auth/scope.js';
import { BearerTokenAuth, HttpTransport, type SessionFactory } from './http.js';

const MODERN = '2026-07-28';
const ALICE: AuthScope = { scopes: ['read', 'mutate'], user: 'alice' };
const MALLORY: AuthScope = { scopes: ['read', 'mutate'], user: 'mallory' };
// Two CLI-style tokens: equal permissions, told apart by the per-token session the CLI assigns (cli-support.ts tokenScopes).
const TOKEN_A: AuthScope = { scopes: ['read', 'mutate'], session: 'token-a' };
const TOKEN_B: AuthScope = { scopes: ['read', 'mutate'], session: 'token-b' };
// A scope that names nobody: two such credentials could not be told apart.
const NOBODY: AuthScope = { scopes: ['read'] };
// Blank identity strings name nobody either: two such tokens must not share a server.
const BLANK_USER: AuthScope = { scopes: ['read'], user: '' };
const BLANK_SESSION: AuthScope = { scopes: ['read'], user: '  ', session: '' };
// What an untyped authenticator might return: not a string, so not an identity.
const NUMERIC_USER = { scopes: ['read'], user: 0 } as unknown as AuthScope;

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('PROJ00000000000000000X',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#70= IFCWALL('WALL00000000000000000X',$,'Wall',$,$,$,$,'tag',$);
ENDSEC;
END-ISO-10303-21;
`;

const meta = (extra: Record<string, unknown> = {}) => ({
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'http-modern', version: '1' },
  ...extra,
});

let nextId = 1;
function modernBody(method: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params: { ...params, _meta: meta(extra) } });
}

interface Fixture {
  transport: HttpTransport;
  port: number;
  builds: Array<{ scope: AuthScope; sessionId: string; server: MCPServer }>;
}

async function start(opts: { maxSessions?: number; sessionIdleMs?: number; dir?: string; tools?: () => ToolRegistry } = {}): Promise<Fixture> {
  const builds: Fixture['builds'] = [];
  const factory: SessionFactory = {
    build: (scope, sessionId) => {
      const server = opts.tools
        ? createMCPServer({ version: '0', scope, sessionId, tools: opts.tools(), resources: buildDefaultResourceRegistry(), prompts: buildDefaultPromptRegistry() })
        : createMCPServer({ version: '0', scope, sessionId, config: opts.dir ? { allowedPaths: [opts.dir] } : undefined });
      builds.push({ scope, sessionId, server });
      return server;
    },
  };
  const transport = new HttpTransport({
    port: 0,
    host: '127.0.0.1',
    authenticator: new BearerTokenAuth(new Map([['alice-token', ALICE], ['mallory-token', MALLORY], ['a-token', TOKEN_A], ['b-token', TOKEN_B], ['nobody-token', NOBODY], ['blank-user-token', BLANK_USER], ['blank-session-token', BLANK_SESSION], ['numeric-user-token', NUMERIC_USER]])),
    sessionFactory: factory,
    maxSessions: opts.maxSessions,
    sessionIdleMs: opts.sessionIdleMs,
  });
  await transport.listen();
  return { transport, port: transport.port() as number, builds };
}

/** The standard headers a 2026-07-28 client sends for `body`; `headers` overrides them (`''` drops one). */
function post(port: number, token: string, body: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
  const parsed = JSON.parse(body) as { method?: string; params?: { name?: unknown; uri?: unknown } };
  const name = parsed.params?.name ?? parsed.params?.uri;
  const all: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': MODERN,
    ...(parsed.method ? { 'Mcp-Method': parsed.method } : {}),
    ...(typeof name === 'string' ? { 'Mcp-Name': name } : {}),
    ...headers,
  };
  for (const key of Object.keys(all)) if (all[key] === '') delete all[key];
  return fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body, signal, headers: all });
}

type Json = { result?: Record<string, unknown> & { structuredContent?: Record<string, unknown> }; error?: { code: number; message: string; data?: unknown } };

async function call(port: number, token: string, name: string, args: Record<string, unknown> = {}): Promise<Json> {
  const res = await post(port, token, modernBody('tools/call', { name, arguments: args }), { 'Mcp-Method': 'tools/call', 'Mcp-Name': name });
  expect(res.status).toBe(200);
  return res.json() as Promise<Json>;
}

describe('HttpTransport: 2026-07-28 requests', () => {
  let f: Fixture;
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'mcp-http-eras-')));
    f = await start({ dir });
  });
  afterEach(async () => {
    await f.transport.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('answers server/discover without a session and mints no Mcp-Session-Id', async () => {
    const res = await post(f.port, 'alice-token', modernBody('server/discover'), { 'Mcp-Method': 'server/discover' });
    expect(res.status).toBe(200);
    expect(res.headers.get('mcp-session-id')).toBeNull();
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = await res.json() as Json;
    expect(body.result?.supportedVersions).toEqual([MODERN]);
  });

  it('the same token shares loaded models across requests; another token never sees them', async () => {
    const file = join(dir, 'building.ifc');
    await writeFile(file, MODEL, 'utf-8');
    const loaded = await call(f.port, 'alice-token', 'model_load', { file_path: file, model_id: 'alice-model' });
    expect(loaded.result?.isError).not.toBe(true);
    // A later request of the same principal finds the model by id.
    const again = await call(f.port, 'alice-token', 'model_list');
    expect(JSON.stringify(again.result?.structuredContent)).toContain('alice-model');
    // A different principal has its own server: no model, and no way to name Alice's.
    const other = await call(f.port, 'mallory-token', 'model_list');
    expect(JSON.stringify(other.result?.structuredContent)).not.toContain('alice-model');
    const peek = await call(f.port, 'mallory-token', 'model_info', { model_id: 'alice-model' });
    expect(peek.result?.isError).toBe(true);
    expect(f.builds.map((b) => b.scope.user)).toEqual(['alice', 'mallory']);
  });

  it('CLI-style tokens with equal permissions never share a server', async () => {
    const file = join(dir, 'building.ifc');
    await writeFile(file, MODEL, 'utf-8');
    expect((await call(f.port, 'a-token', 'model_load', { file_path: file, model_id: 'a-model' })).result?.isError).not.toBe(true);
    // The model really is there for A, so B not seeing it means something.
    expect(JSON.stringify((await call(f.port, 'a-token', 'model_list')).result?.structuredContent)).toContain('a-model');
    const other = await call(f.port, 'b-token', 'model_list');
    expect(JSON.stringify(other.result?.structuredContent)).not.toContain('a-model');
    expect(f.builds).toHaveLength(2);
  });

  for (const token of ['nobody-token', 'blank-user-token', 'blank-session-token', 'numeric-user-token']) {
    it(`sends a caller whose scope names nobody back to 2025 sessions (${token}; PR #12105 review)`, async () => {
      const res = await post(f.port, token, modernBody('tools/list'));
      expect(res.status).toBe(400);
      expect(((await res.json()) as Json).error).toMatchObject({ code: -32022, data: { supported: ['2025-11-25', '2025-06-18', '2025-03-26'] } });
      expect(f.builds).toHaveLength(0);
    });
  }

  it('requires the standard headers, and an Mcp-Name that matches the body', async () => {
    const code = async (res: Response) => ({ status: res.status, code: ((await res.json()) as Json).error?.code });
    const expectRefused = { status: 400, code: -32020 };
    expect(await code(await post(f.port, 'alice-token', modernBody('tools/list'), { 'MCP-Protocol-Version': '' }))).toEqual(expectRefused);
    expect(await code(await post(f.port, 'alice-token', modernBody('tools/list'), { 'Mcp-Method': '' }))).toEqual(expectRefused);
    const call = modernBody('tools/call', { name: 'model_list', arguments: {} });
    expect(await code(await post(f.port, 'alice-token', call, { 'Mcp-Name': '' }))).toEqual(expectRefused);
    expect(await code(await post(f.port, 'alice-token', call, { 'Mcp-Name': 'model_info' }))).toEqual(expectRefused);
    // The Base64 form of the same name is accepted; a non-canonical or non-UTF-8 one is not.
    const encoded = `=?base64?${Buffer.from('model_list').toString('base64')}?=`;
    expect((await post(f.port, 'alice-token', call, { 'Mcp-Name': encoded })).status).toBe(200);
    const fo = modernBody('tools/call', { name: 'fo', arguments: {} });
    expect(await code(await post(f.port, 'alice-token', fo, { 'Mcp-Name': '=?base64?Zm9=?=' }))).toEqual(expectRefused);
    expect(await code(await post(f.port, 'alice-token', fo, { 'Mcp-Name': '=?base64?/w==?=' }))).toEqual(expectRefused);
    // A bad sentinel is refused even when the body has no name to compare.
    const nameless = modernBody('tools/call', { arguments: {} });
    expect(await code(await post(f.port, 'alice-token', nameless, { 'Mcp-Name': '=?base64?!!!?=' }))).toEqual(expectRefused);
  });

  it('a 2025 session and a principal server are separate, and 2025 still works', async () => {
    const init = await post(f.port, 'alice-token', JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'old', version: '0' } },
    }), { 'MCP-Protocol-Version': '2025-11-25', Accept: 'application/json' });
    expect(init.status).toBe(200);
    const sid = init.headers.get('mcp-session-id');
    expect(sid).toBeTruthy();
    expect(((await init.json()) as Json).result?.protocolVersion).toBe('2025-11-25');
    const setLevel = await post(f.port, 'alice-token', JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'logging/setLevel', params: { level: 'info' } }), {
      'Mcp-Session-Id': sid as string, 'MCP-Protocol-Version': '2025-11-25', Accept: 'application/json',
    });
    expect(((await setLevel.json()) as Json).result).toEqual({});
    // A 2026-07-28 request that carries the session id anyway is served statelessly, by a different server.
    const modern = await post(f.port, 'alice-token', modernBody('tools/list'), { 'Mcp-Session-Id': sid as string });
    expect(modern.status).toBe(200);
    expect(modern.headers.get('mcp-session-id')).toBeNull();
    expect(f.builds).toHaveLength(2);
    expect(f.builds[0].server).not.toBe(f.builds[1].server);
  });

  it('answers logging/setLevel with HTTP 404 and -32601', async () => {
    const res = await post(f.port, 'alice-token', modernBody('logging/setLevel', { level: 'debug' }), { 'Mcp-Method': 'logging/setLevel' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as Json).error?.code).toBe(-32601);
  });

  it('rejects mismatched headers, incomplete envelopes and unknown revisions with 400', async () => {
    const mismatch = await post(f.port, 'alice-token', modernBody('tools/list'), { 'Mcp-Method': 'tools/call' });
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as Json).error?.code).toBe(-32020);
    const versionMismatch = await post(f.port, 'alice-token', modernBody('tools/list'), { 'MCP-Protocol-Version': '2025-11-25' });
    expect(versionMismatch.status).toBe(400);
    expect(((await versionMismatch.json()) as Json).error?.code).toBe(-32020);
    const incomplete = await post(f.port, 'alice-token', JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }));
    expect(incomplete.status).toBe(400);
    expect(((await incomplete.json()) as Json).error?.code).toBe(-32602);
    const unknown = await post(f.port, 'alice-token', modernBody('tools/list', {}, { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' }), { 'MCP-Protocol-Version': '2099-01-01' });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as Json).error).toMatchObject({ code: -32022, data: { requested: '2099-01-01' } });
    expect(f.builds).toHaveLength(0);
  });

  it('answers a malformed body that names 2026-07-28 with a JSON-RPC Invalid Request', async () => {
    const res = await post(f.port, 'alice-token', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta() }, extra: true }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error?.code).toBe(-32600);
  });

  it('answers a posted response that names 2026-07-28 with -32600 for its id', async () => {
    const res = await post(f.port, 'alice-token', JSON.stringify({ jsonrpc: '2.0', id: 7, result: {} }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ id: 7, error: { code: -32600 } });
  });

  it('accepts a notification with 202 and builds nothing', async () => {
    const res = await post(f.port, 'alice-token', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, _meta: meta() } }));
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
    expect(f.builds).toHaveLength(0);
  });

  it('answers GET and DELETE without a session with 405', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(`http://127.0.0.1:${f.port}/`, { method, headers: { Authorization: 'Bearer alice-token', 'MCP-Protocol-Version': MODERN } });
      expect(res.status, method).toBe(405);
    }
    // A version we do not serve is not a 2026-07-28 client: the 2025 answer stands.
    const junk = await fetch(`http://127.0.0.1:${f.port}/`, { method: 'GET', headers: { Authorization: 'Bearer alice-token', 'MCP-Protocol-Version': 'latest' } });
    expect(junk.status).toBe(400);
  });

  it('refuses without a token, before building anything', async () => {
    const res = await post(f.port, 'nobody', modernBody('server/discover'));
    expect(res.status).toBe(401);
    expect(f.builds).toHaveLength(0);
  });
});

describe('HttpTransport: 2026-07-28 principal servers', () => {
  it('concurrent first requests of one principal build one server (PR #12105 review)', async () => {
    // The factory is held at a gate, so the first build is still pending when
    // the others arrive: they must join it, not start builds of their own.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let builds = 0;
    const transport = new HttpTransport({
      port: 0, host: '127.0.0.1',
      authenticator: new BearerTokenAuth(new Map([['alice-token', ALICE]])),
      sessionFactory: {
        build: async (scope, sessionId) => {
          builds++;
          await gate;
          return createMCPServer({ version: '0', scope, sessionId });
        },
      },
    });
    // Each request that misses an existing server asks this transport's table
    // for a build: the signal that all four reached the build step while the
    // first is held. Reached through the transport, a module main already has.
    const table = (transport as unknown as { sessions: { buildPrincipal(scope: AuthScope): Promise<unknown> } }).sessions;
    const asked = vi.spyOn(table, 'buildPrincipal');
    await transport.listen();
    const port = transport.port() as number;
    const wait = async (done: () => boolean) => {
      for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
    };
    try {
      const first = post(port, 'alice-token', modernBody('tools/list'));
      await wait(() => builds === 1);
      expect(builds).toBe(1);
      const rest = [2, 3, 4].map(() => post(port, 'alice-token', modernBody('tools/list')));
      await wait(() => asked.mock.calls.length === 4);
      expect(asked).toHaveBeenCalledTimes(4);
      // All four asked while the first build was pending; it is still the only factory call.
      expect(builds).toBe(1);
      release();
      const replies = await Promise.all([first, ...rest]);
      expect(replies.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(builds).toBe(1);
    } finally {
      asked.mockRestore();
      release();
      await transport.close();
    }
  });

  for (const [first, second] of [['alice-token', 'mallory-token'], ['a-token', 'b-token']] as const) {
    it(`overlapping first requests of ${first} and ${second} never share a pending build`, async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const built: AuthScope[] = [];
      const transport = new HttpTransport({
        port: 0, host: '127.0.0.1',
        authenticator: new BearerTokenAuth(new Map([['alice-token', ALICE], ['mallory-token', MALLORY], ['a-token', TOKEN_A], ['b-token', TOKEN_B]])),
        sessionFactory: {
          build: async (scope, sessionId) => {
            built.push(scope);
            await gate;
            return createMCPServer({ version: '0', scope, sessionId });
          },
        },
      });
      await transport.listen();
      const port = transport.port() as number;
      const until = async (count: number) => {
        for (let i = 0; i < 400 && built.length < count; i++) await new Promise((r) => setTimeout(r, 5));
      };
      try {
        const a = post(port, first, modernBody('tools/list'));
        await until(1);
        expect(built).toHaveLength(1);
        const b = post(port, second, modernBody('tools/list'));
        // The second token starts a build of its own while the first is still held at the gate.
        await until(2);
        expect(built).toHaveLength(2);
        release();
        expect((await a).status).toBe(200);
        expect((await b).status).toBe(200);
      } finally {
        release();
        await transport.close();
      }
    });
  }

  it('counts against maxSessions: at the cap with nothing idle, a new principal gets 503', async () => {
    const f = await start({ maxSessions: 1 });
    try {
      expect((await post(f.port, 'alice-token', modernBody('tools/list'))).status).toBe(200);
      const refused = await post(f.port, 'mallory-token', modernBody('tools/list'));
      expect(refused.status).toBe(503);
      // A JSON-RPC error for the request, without DELETE advice: this revision has no session to end.
      const body = (await refused.json()) as { id: unknown; error: { message: string; data: { error: string } } };
      expect(body.id).toBe(nextId - 1);
      expect(body.error.data.error).toBe('session-capacity');
      expect(body.error.message).not.toContain('DELETE');
      // Alice's server is still there.
      expect((await post(f.port, 'alice-token', modernBody('tools/list'))).status).toBe(200);
      expect(f.builds).toHaveLength(1);
    } finally { await f.transport.close(); }
  });

  it('a build from before close() is refused even if listen() ran before it finished (PR #12105 review)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered: () => void = () => undefined;
    const staleEntered = new Promise<void>((resolve) => { entered = resolve; });
    let returned: () => void = () => undefined;
    const staleReturned = new Promise<void>((resolve) => { returned = resolve; });
    let builds = 0;
    let attached = 0;
    const transport = new HttpTransport({
      port: 0, host: '127.0.0.1', maxSessions: 1,
      authenticator: new BearerTokenAuth(new Map([['alice-token', ALICE], ['mallory-token', MALLORY]])),
      sessionFactory: {
        build: async (scope, sessionId) => {
          builds++;
          const stale = builds === 1;
          if (stale) { entered(); await gate; }
          const server = createMCPServer({ version: '0', scope, sessionId });
          const attach = server.attach.bind(server);
          server.attach = (sink) => { attached++; attach(sink); };
          if (stale) queueMicrotask(returned);
          return server;
        },
      },
    });
    await transport.listen();
    try {
      // The client leaves while its principal server is still being built, so close() can finish.
      const gone = new AbortController();
      const stale = post(transport.port() as number, 'alice-token', modernBody('tools/list'), {}, gone.signal).catch(() => null);
      await staleEntered;
      gone.abort();
      await stale;
      await transport.close();
      await transport.listen();
      // Alice again: a build of her own, not the stale one still held at the gate.
      const again = post(transport.port() as number, 'alice-token', modernBody('tools/list'));
      for (let i = 0; i < 400 && builds < 2; i++) await new Promise((r) => setTimeout(r, 5));
      expect(builds).toBe(2);
      release();
      expect((await again).status).toBe(200);
      // The stale build has returned and its caller has run the generation check.
      await staleReturned;
      await new Promise((r) => setImmediate(r));
      // Only Alice's fresh server was attached; the stale build took no slot.
      expect(attached).toBe(1);
      // And it gave none back that it never took: Alice holds the only slot.
      expect((await post(transport.port() as number, 'mallory-token', modernBody('tools/list'))).status).toBe(503);
    } finally {
      release();
      await transport.close();
    }
  });

  it('serves again after close() and listen()', async () => {
    const f = await start();
    await f.transport.close();
    await f.transport.listen();
    const res = await post(f.transport.port() as number, 'alice-token', modernBody('tools/list'));
    expect(res.status).toBe(200);
    await f.transport.close();
  });

  it('a principal whose server fails to detach when reclaimed gets a fresh one', async () => {
    // Only Date is faked, so idle time is stepped while sockets run for real.
    vi.useFakeTimers({ toFake: ['Date'] });
    const f = await start({ maxSessions: 1, sessionIdleMs: 1000 });
    const idle = () => vi.setSystemTime(Date.now() + 2000);
    try {
      expect((await post(f.port, 'alice-token', modernBody('tools/list'))).status).toBe(200);
      f.builds[0].server.detach = () => { throw new Error('dispose failed'); };
      idle();
      // Mallory's first request reclaims Alice's server; its detach throws, Mallory is still served.
      expect((await post(f.port, 'mallory-token', modernBody('tools/list'))).status).toBe(200);
      idle();
      const again = await post(f.port, 'alice-token', modernBody('tools/list'));
      expect(again.status).toBe(200);
      expect(((await again.json()) as Json).result?.tools).toBeDefined();
    } finally {
      await f.transport.close();
      vi.useRealTimers();
    }
  });

  it('a principal server whose build finishes after close() is never attached', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let attached = 0;
    let detached = 0;
    let building = false;
    const transport = new HttpTransport({
      port: 0, host: '127.0.0.1',
      authenticator: new BearerTokenAuth(new Map([['alice-token', ALICE]])),
      sessionFactory: {
        build: async (scope, sessionId) => {
          building = true;
          await gate;
          const server = createMCPServer({ version: '0', scope, sessionId });
          const attach = server.attach.bind(server);
          server.attach = (sink) => { attached++; attach(sink); };
          const detach = server.detach.bind(server);
          server.detach = () => { detached++; detach(); };
          return server;
        },
      },
    });
    await transport.listen();
    const pending = post(transport.port() as number, 'alice-token', modernBody('tools/list')).catch(() => null);
    while (!building) await new Promise((r) => setTimeout(r, 5));
    const closed = transport.close();
    release();
    await Promise.all([closed, pending]);
    expect(attached).toBe(0);
    // What the factory opened is released, as end() would.
    expect(detached).toBe(1);
  });

  it('streams progress and the response over SSE when asked for progress, and cancels on disconnect', async () => {
    let aborted = false;
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const tools = () => {
      const registry = new ToolRegistry();
      registry.register({
        name: 'step', description: 'Progress, then done.', scope: 'read', inputSchema: { type: 'object' },
        handler: (_input, ctx) => { ctx.progress.report(1, 'half', 2); return { content: [{ type: 'text', text: 'done' }] }; },
      } satisfies Tool);
      registry.register({
        name: 'wait', description: 'Waits until cancelled.', scope: 'read', inputSchema: { type: 'object' },
        handler: (_input, ctx) => new Promise((resolve) => {
          started();
          ctx.signal.addEventListener('abort', () => { aborted = true; resolve({ content: [] }); });
        }),
      } satisfies Tool);
      return registry;
    };
    const f = await start({ tools });
    try {
      const res = await post(f.port, 'alice-token', modernBody('tools/call', { name: 'step', arguments: {} }, { progressToken: 'p' }));
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const events = (await res.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.replace(/^data: /, '')) as { method?: string; result?: { content: unknown } });
      expect(events[0]).toMatchObject({ method: 'notifications/progress', params: { progressToken: 'p', progress: 1 } });
      expect(events[1].result?.content).toEqual([{ type: 'text', text: 'done' }]);

      // Without a progress token the answer is plain JSON even though SSE is accepted.
      const plain = await post(f.port, 'alice-token', modernBody('tools/call', { name: 'step', arguments: {} }));
      expect(plain.headers.get('content-type')).toContain('application/json');
      // Any other method stays JSON, so its error keeps its HTTP status.
      const unknown = await post(f.port, 'alice-token', modernBody('logging/setLevel', { level: 'debug' }, { progressToken: 'q' }));
      expect(unknown.status).toBe(404);

      const abort = new AbortController();
      const pending = post(f.port, 'alice-token', modernBody('tools/call', { name: 'wait', arguments: {} }), {}, abort.signal).catch(() => null);
      await running;
      abort.abort();
      await pending;
      for (let i = 0; i < 50 && !aborted; i++) await new Promise((r) => setTimeout(r, 10));
      expect(aborted).toBe(true);
    } finally { await f.transport.close(); }
  });
});
