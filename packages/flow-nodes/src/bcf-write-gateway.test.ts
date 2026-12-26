/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #6896: BCF write nodes share the host's durable write path and never
// re-send a write whose earlier outcome is unknown.

import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parseCapabilities } from '@ifc-lite/extensions';
import { runFlow, type FlowDocument } from '@ifc-lite/flow';
import type { FetchTransport } from '@ifc-lite/sandbox';
import { createFakeBim } from './__tests__/fake-backend.js';
import { createStandardRegistry, headlessFeatures, type BcfWriteGateway, type BcfWriteIntent, type FlowHost } from './index.js';

const registry = createStandardRegistry();
const HOST = 'bcf.example.com';
const CONN = { baseUrl: `https://${HOST}/bcf`, projectId: 'P1', token: 'secret-token-123' };

function doc(type: string, params: Record<string, unknown>): FlowDocument {
  return { flowVersion: 1, id: 'g', name: 'g', capabilities: [`network.fetch:${HOST}`], inputs: [], outputs: [],
    nodes: [{ id: 'n', type, params: { ...CONN, ...params } }], edges: [] };
}

function run(d: FlowDocument, transport: FetchTransport, bcfWrites?: BcfWriteGateway) {
  const grants = parseCapabilities(d.capabilities);
  if (!grants.ok) throw new Error('bad grants');
  const host: FlowHost = { bim: createFakeBim().bim, networkGrants: grants.value, networkTransport: transport, ...(bcfWrites ? { bcfWrites } : {}) };
  return runFlow(d, { host, registry, features: headlessFeatures() });
}

/** Counts every write that reaches the network; answers creates with a fresh guid. */
function server(mode: 'ok' | 'drop' = 'ok') {
  const posts: string[] = [];
  const transport: FetchTransport = async (url, init) => {
    if (init.method === 'POST') posts.push(url.pathname);
    if (mode === 'drop') throw new TypeError('socket hang up');
    return new Response(JSON.stringify({ guid: `G${posts.length}`, title: 'x', comment: 'c' }), { status: 201, headers: { 'content-type': 'application/json' } });
  };
  return { transport, posts };
}

describe('bcf write nodes and the host write gateway (#6896)', () => {
  it('routes createTopic and addComment through the gateway with the exact payload and no token', async () => {
    const intents: BcfWriteIntent[] = [];
    const gateway: BcfWriteGateway = { write: async (intent, send) => { intents.push(intent); return send(); } };
    const net = server();
    const created = await run(doc('bcf.createTopic', { title: 'Duct hits beam', status: 'Open' }), net.transport, gateway);
    expect(created.ok).toBe(true);
    const commented = await run(doc('bcf.addComment', { topicGuid: 'T-9', comment: 'Checked on site' }), net.transport, gateway);
    expect(commented.ok).toBe(true);
    expect(intents).toEqual([
      { nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: CONN.baseUrl, version: '2.1', projectId: 'P1',
        payload: { title: 'Duct hits beam', topic_status: 'Open' } },
      { nodeType: 'bcf.addComment', operation: 'createComment', baseUrl: CONN.baseUrl, version: '2.1', projectId: 'P1',
        topicGuid: 'T-9', payload: { comment: 'Checked on site' } },
    ]);
    expect(JSON.stringify(intents)).not.toContain(CONN.token);
    expect(net.posts).toHaveLength(2);
  });

  it('a gateway refusal (unresolved earlier write) sends nothing and fails the node with its reason', async () => {
    const gateway: BcfWriteGateway = { write: async () => { throw new Error('earlier identical write has an unknown outcome'); } };
    const net = server();
    const result = await run(doc('bcf.createTopic', { title: 'Duct hits beam' }), net.transport, gateway);
    expect(result.ok).toBe(false);
    expect(result.reports.find((r) => r.nodeId === 'n')?.error).toContain('unknown outcome');
    expect(net.posts).toHaveLength(0);
  });

  it('without a gateway a lost connection is reported as an unknown outcome and never retried', async () => {
    const net = server('drop');
    const result = await run(doc('bcf.createTopic', { title: 'Duct hits beam' }), net.transport);
    expect(result.ok).toBe(false);
    expect(result.reports.find((r) => r.nodeId === 'n')?.error).toMatch(/outcome unknown.*Check the project before running this node again/);
    expect(net.posts).toHaveLength(1);
  });

  it('rejects blank and over-200-char receipt identifiers as unknown outcome', async () => {
    for (const badGuid of ['   ', 'g'.repeat(201)]) {
      const transport: FetchTransport = async () =>
        new Response(JSON.stringify({ guid: badGuid, title: 'x' }), { status: 201, headers: { 'content-type': 'application/json' } });
      const result = await run(doc('bcf.createTopic', { title: 'Bad receipt' }), transport);
      expect(result.ok).toBe(false);
      expect(result.reports.find((r) => r.nodeId === 'n')?.error).toMatch(/outcome unknown/);
    }
  });

  it('preserves a gateway refusal with redacted reason, parameters and nested refusals, dropping raw causes', async () => {
    const token = 'literal"token\\path';
    const escaped = JSON.stringify(token).slice(1, -1);
    const gateway: BcfWriteGateway = {
      write: async () => {
        const raw = new Error(`boom ${token}`, { cause: new Error(`raw cause ${token}`) });
        Object.assign(raw, {
          refusal: {
            reason: `gateway refused ${token}`,
            message: {
              labelKey: 'workflowRefusal.bcf.outcomeUnknown.createTopic',
              params: {
                node: 'bcf.createTopic',
                dialog: { reason: 'BCF drafts & publication', message: { labelKey: 'bcfDrafts.dialog.title' } },
                detail: {
                  reason: `inner ${token} and ${escaped}`,
                  message: {
                    labelKey: 'featureRefusal.bcf.serverStatus',
                    params: { host: `host-${escaped}`, status: 503 },
                  },
                },
              },
            },
          },
        });
        throw raw;
      },
    };
    const caught: unknown[] = [];
    const grants = parseCapabilities([`network.fetch:${HOST}`]);
    if (!grants.ok) throw new Error('bad grants');
    const host: FlowHost = { bim: createFakeBim().bim, networkGrants: grants.value, networkTransport: server().transport, bcfWrites: gateway };
    const result = await runFlow(
      doc('bcf.createTopic', { title: 'Redaction check', token }),
      { host, registry, features: headlessFeatures(), onError: (_entry, err) => { caught.push(err); } },
    );
    expect(result.ok).toBe(false);
    expect(caught).toHaveLength(1);
    const err = caught[0] as Error & { refusal?: { reason: string; message?: { labelKey: string; params?: Record<string, unknown> } } };
    expect(err).toBeInstanceOf(Error);
    expect(err.cause).toBeUndefined();
    expect(err.message).toContain('[REDACTED]');
    expect(err.refusal?.reason).toContain('[REDACTED]');
    expect(err.refusal?.message?.labelKey).toBe('workflowRefusal.bcf.outcomeUnknown.createTopic');
    const detail = err.refusal?.message?.params?.detail as { reason: string; message?: { labelKey: string; params?: Record<string, unknown> } } | undefined;
    expect(detail?.reason).toBe('inner [REDACTED] and [REDACTED]');
    expect(detail?.message?.labelKey).toBe('featureRefusal.bcf.serverStatus');
    expect(detail?.message?.params?.host).toBe('host-[REDACTED]');
    expect(detail?.message?.params?.status).toBe(503);
    const dumped = inspect(err, { depth: null });
    expect(dumped).not.toContain(token);
    expect(dumped).not.toContain(escaped);
  });

  it('drops refusal metadata when a secret appears in labelKey, a parameter name, a nested key or an unknown object', async () => {
    const token = 'secretMarker99';
    const cases: Array<{ label: string; refusal: unknown; topDropped: boolean }> = [
      {
        label: 'secret in top-level labelKey',
        topDropped: true,
        refusal: { reason: `fail ${token}`, message: { labelKey: `workflowRefusal.${token}`, params: { node: 'bcf.createTopic' } } },
      },
      {
        label: 'secret in top-level param name',
        topDropped: true,
        refusal: { reason: `fail ${token}`, message: { labelKey: 'workflowRefusal.bcf.storageRefused', params: { [`p_${token}`]: 'x' } } },
      },
      {
        label: 'unknown non-Refusal object in params',
        topDropped: true,
        refusal: { reason: `fail ${token}`, message: { labelKey: 'workflowRefusal.bcf.storageRefused', params: { extra: { leaked: token } } } },
      },
      {
        label: 'secret in nested labelKey',
        topDropped: false,
        refusal: {
          reason: `fail ${token}`,
          message: {
            labelKey: 'workflowRefusal.bcf.outcomeUnknown.createTopic',
            params: {
              node: 'bcf.createTopic',
              dialog: { reason: 'BCF drafts & publication', message: { labelKey: 'bcfDrafts.dialog.title' } },
              detail: { reason: `inner ${token}`, message: { labelKey: `featureRefusal.${token}` } },
            },
          },
        },
      },
      {
        label: 'secret in nested param name',
        topDropped: false,
        refusal: {
          reason: `fail ${token}`,
          message: {
            labelKey: 'workflowRefusal.bcf.outcomeUnknown.createTopic',
            params: {
              node: 'bcf.createTopic',
              dialog: { reason: 'BCF drafts & publication', message: { labelKey: 'bcfDrafts.dialog.title' } },
              detail: { reason: `inner ${token}`, message: { labelKey: 'featureRefusal.bcf.serverUnreachable', params: { [`k_${token}`]: 'v' } } },
            },
          },
        },
      },
    ];
    for (const item of cases) {
      const gateway: BcfWriteGateway = {
        write: async () => {
          const raw = new Error(`boom ${token}`);
          Object.assign(raw, { refusal: item.refusal });
          throw raw;
        },
      };
      const caught: unknown[] = [];
      const grants = parseCapabilities([`network.fetch:${HOST}`]);
      if (!grants.ok) throw new Error('bad grants');
      const host: FlowHost = { bim: createFakeBim().bim, networkGrants: grants.value, networkTransport: server().transport, bcfWrites: gateway };
      const result = await runFlow(
        doc('bcf.createTopic', { title: item.label, token }),
        { host, registry, features: headlessFeatures(), onError: (_entry, err) => { caught.push(err); } },
      );
      expect(result.ok).toBe(false);
      expect(caught).toHaveLength(1);
      const err = caught[0] as Error & { refusal?: { reason: string; message?: { params?: { detail?: { message?: unknown } } } } };
      expect(inspect(err, { depth: null }), item.label).not.toContain(token);
      expect(err.refusal?.reason, item.label).toBe('fail [REDACTED]');
      if (item.topDropped) {
        expect(err.refusal?.message, item.label).toBeUndefined();
      } else {
        expect(err.refusal?.message?.params?.detail?.message, item.label).toBeUndefined();
      }
    }
  });

  it('partial-batch bcf.createTopic keeps created GUIDs and carries the redacted inner refusal on cause', async () => {
    const token = 'batch-secret-token';
    let calls = 0;
    const gateway: BcfWriteGateway = {
      write: async (_intent, send) => {
        calls++;
        if (calls === 1) return send();
        const raw = new Error(`unresolved ${token}`);
        Object.assign(raw, {
          refusal: {
            reason: `unresolved ${token}`,
            message: {
              labelKey: 'workflowRefusal.bcf.unresolved',
              params: {
                node: 'bcf.createTopic',
                host: `bcf.example.com/${token}`,
                dialog: { reason: 'BCF drafts & publication', message: { labelKey: 'bcfDrafts.dialog.title' } },
              },
            },
          },
        });
        throw raw;
      },
    };
    const batchDoc: FlowDocument = {
      flowVersion: 1, id: 'g', name: 'g', capabilities: [`network.fetch:${HOST}`],
      inputs: [], outputs: [],
      nodes: [
        { id: 'csv', type: 'core.string', params: { value: 'title\nFirst topic\nSecond topic\n' } },
        { id: 'read', type: 'table.readCsv' },
        { id: 'n', type: 'bcf.createTopic', params: { ...CONN, token } },
      ],
      edges: [
        { from: ['csv', 'value'], to: ['read', 'text'] },
        { from: ['read', 'table'], to: ['n', 'rows'] },
      ],
    };
    const caught: unknown[] = [];
    const grants = parseCapabilities(batchDoc.capabilities);
    if (!grants.ok) throw new Error('bad grants');
    const host: FlowHost = { bim: createFakeBim().bim, networkGrants: grants.value, networkTransport: server().transport, bcfWrites: gateway };
    const result = await runFlow(batchDoc, { host, registry, features: headlessFeatures(), onError: (_entry, err) => { caught.push(err); } });
    expect(result.ok).toBe(false);
    expect(caught).toHaveLength(1);
    const err = caught[0] as Error & { bcfPartialBatch?: { count: number; guids: string[] }; cause?: { refusal?: { message?: { labelKey: string; params?: Record<string, unknown> } } } };
    expect(err.message).toMatch(/failed after creating 1 topic\(s\) \[G1\]: unresolved \[REDACTED\]/);
    expect(err.bcfPartialBatch).toEqual({ count: 1, guids: ['G1'] });
    expect(err.cause?.refusal?.message?.labelKey).toBe('workflowRefusal.bcf.unresolved');
    expect(err.cause?.refusal?.message?.params?.host).toBe('bcf.example.com/[REDACTED]');
    expect(inspect(err, { depth: null })).not.toContain(token);
  });
});
