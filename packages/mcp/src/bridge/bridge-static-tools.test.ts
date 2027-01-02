/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Static registration of browser bridge `tab_*` tools (#15949): MCP clients
 * that do not refresh after `notifications/tools/list_changed` (such as
 * ChatGPT STDIO) still see the viewer's `tab_*` tools at startup, receive a
 * clear "Viewer not connected" error until a tab pairs, and can dispatch them
 * once paired without re-fetching `tools/list`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { CallToolResult, JsonRpcMessage, JsonRpcResponse, ToolDefinition } from '../protocol/index.js';
import {
  BRIDGE_STATUS_TOOL,
  TAB_SHOW_UI_TOOL,
  TAB_TOOL_PREFIX,
  validateToolDescriptors,
  type BridgeToolDescriptor,
} from './bridge-protocol.js';
import { startBridgeServer, type RunningBridge } from './run.js';
import { pairTab, tabTool, textResult, type FakeTab } from '../test/bridge-fake-tab.js';

const running: RunningBridge[] = [];
const tabs: FakeTab[] = [];

afterEach(async () => {
  for (const t of tabs.splice(0)) t.ws.terminate();
  for (const r of running.splice(0)) await r.close();
});

let nextId = 1;

async function startAgent(opts: { readOnly?: boolean; tuning?: Parameters<typeof startBridgeServer>[0]['tuning'] } = {}) {
  const r = await startBridgeServer({
    version: '0.0.0-test',
    port: 0,
    readOnly: opts.readOnly ?? false,
    tuning: opts.tuning,
  });
  running.push(r);
  const notifications: JsonRpcMessage[] = [];
  r.server.attach({ send: (m) => { notifications.push(m); } });
  await r.server.handleMessage({
    jsonrpc: '2.0', id: nextId++, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'static-client', version: '1' } },
  });
  const request = async (method: string, params: unknown = {}): Promise<JsonRpcResponse> => {
    const res = await r.server.handleMessage({ jsonrpc: '2.0', id: nextId++, method, params });
    if (!res) throw new Error(`no response to ${method}`);
    return res;
  };
  return {
    r,
    bridge: r.bridge,
    notifications,
    listChangedCount: () => notifications.filter((n) => 'method' in n && n.method === 'notifications/tools/list_changed').length,
    async listTools(): Promise<ToolDefinition[]> {
      const res = await request('tools/list');
      if (!('result' in res)) throw new Error(JSON.stringify(res));
      return (res.result as { tools: ToolDefinition[] }).tools;
    },
    async call(name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
      const res = await request('tools/call', { name, arguments: args });
      if (!('result' in res)) throw new Error(JSON.stringify(res));
      return res.result as CallToolResult;
    },
  };
}

const VIEWER_QUERY_TOOL: BridgeToolDescriptor = {
  name: 'query_entities',
  description: 'List entities of a type in the open model.',
  inputSchema: { type: 'object', properties: { type: { type: 'string' } } },
  readOnly: true,
};

const VIEWER_EDIT_TOOL: BridgeToolDescriptor = {
  name: 'entity_set_property',
  description: 'Set a property on an entity.',
  inputSchema: {
    type: 'object',
    properties: { pset: { type: 'string' }, name: { type: 'string' }, value: { type: 'string' } },
    required: ['pset', 'name', 'value'],
  },
  readOnly: false,
};

describe('static registration of browser bridge tools (#15949)', () => {
  it('lists all 46 viewer tab_* tools plus tab_show_ui before any browser tab pairs', async () => {
    const agent = await startAgent();
    const listed = await agent.listTools();
    const names = listed.map((t) => t.name);

    expect(names[0]).toBe(BRIDGE_STATUS_TOOL);
    expect(names).toContain(TAB_SHOW_UI_TOOL);

    const viewerTools = listed.filter((t) => t.name.startsWith(TAB_TOOL_PREFIX) && t.name !== TAB_SHOW_UI_TOOL);
    expect(viewerTools).toHaveLength(46);

    // Spot-check each family: model reads, model edits, viewer commands/operations/artifacts/screenshot/open.
    for (const expected of [
      'tab_model_info', 'tab_model_list', 'tab_query_entities', 'tab_ids_validate',
      'tab_bsdd_search', 'tab_cost_evaluate', 'tab_entity_set_property', 'tab_entity_set_attribute',
      'tab_viewer_screenshot', 'tab_viewer_commands', 'tab_viewer_command_run',
      'tab_viewer_operations', 'tab_viewer_operation_execute', 'tab_viewer_artifacts', 'tab_viewer_open_model',
    ]) {
      expect(names).toContain(expected);
    }

    // Cross-references inside descriptions and schemas are rewritten to their tab_* MCP names.
    const operations = listed.find((t) => t.name === 'tab_viewer_operations');
    expect(operations?.description).toContain('tab_model_list');
    expect(operations?.description).toContain('tab_query_entities');
    const modelInfo = listed.find((t) => t.name === 'tab_model_info');
    expect(JSON.stringify(modelInfo?.inputSchema)).toContain('tab_model_list');

    // Annotations distinguish read-only (37) and mutating (9) viewer tools.
    const readOnlyTools = viewerTools.filter((t) => t.annotations?.readOnlyHint === true);
    const mutatingTools = viewerTools.filter((t) => t.annotations?.readOnlyHint === false);
    expect(readOnlyTools).toHaveLength(37);
    expect(mutatingTools).toHaveLength(9);
    for (const t of mutatingTools) {
      expect(t.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
    }

    // Every statically advertised viewer descriptor satisfies the bridge protocol's own schema checks.
    const asDescriptors = viewerTools.map((t) => ({
      name: t.name.slice(TAB_TOOL_PREFIX.length),
      description: t.description,
      inputSchema: t.inputSchema,
      readOnly: t.annotations?.readOnlyHint === true,
    }));
    expect(validateToolDescriptors(asDescriptors).ok).toBe(true);
  });

  it('hides mutating static tab_* tools at startup when started with --read-only', async () => {
    const agent = await startAgent({ readOnly: true });
    const listed = await agent.listTools();
    const viewerTools = listed.filter((t) => t.name.startsWith(TAB_TOOL_PREFIX) && t.name !== TAB_SHOW_UI_TOOL);
    expect(viewerTools).toHaveLength(37);
    expect(viewerTools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(listed.map((t) => t.name)).not.toContain('tab_entity_set_property');
    expect(listed.map((t) => t.name)).not.toContain('tab_viewer_command_run');
  });

  it('returns a clear "Viewer not connected" error for static tab_* tools before pairing', async () => {
    const agent = await startAgent({ tuning: { callTimeoutMs: 600_000 } });
    for (const [name, args] of [
      ['tab_model_info', {}],
      ['tab_query_entities', { type: 'IfcWall' }],
      ['tab_entity_set_property', {}],
      ['tab_viewer_screenshot', {}],
      [TAB_SHOW_UI_TOOL, {}],
    ] as const) {
      const result = await agent.call(name, args);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        code: 'VIEWER_NOT_CONNECTED',
        details: { reason: 'no-viewer' },
      });
      const text = (result.content[0] as { text: string }).text;
      expect(text).toMatch(/viewer not connected/i);
      expect(text).toContain(name);
      expect(String(result.structuredContent?.hint)).toContain(BRIDGE_STATUS_TOOL);
    }
  });

  it('dispatches statically discovered tab_* tools after pairing without requiring tools/list refresh, while still emitting list_changed', async () => {
    const agent = await startAgent({ tuning: { changeThrottleMs: 0 } });
    // Non-refreshing client (e.g. ChatGPT STDIO): fetches tools/list once at startup.
    const initialNames = (await agent.listTools()).map((t) => t.name);
    expect(initialNames).toContain(tabTool('query_entities'));
    expect(initialNames).toContain(tabTool('entity_set_property'));

    // Before pairing: returns viewer-not-connected.
    const before = await agent.call(tabTool('query_entities'), { type: 'IfcWall' });
    expect(before.isError).toBe(true);
    expect(before.structuredContent?.code).toBe('VIEWER_NOT_CONNECTED');

    // Pair the tab in default read-only mode.
    const { tab, welcome } = await pairTab({
      port: agent.bridge.port,
      code: agent.bridge.pairingCode(),
      permission: 'read-only',
      tools: [VIEWER_QUERY_TOOL, VIEWER_EDIT_TOOL],
    });
    tabs.push(tab);
    await expect.poll(() => agent.listChangedCount()).toBe(1);

    // Without calling tools/list again, the read tool dispatches to the paired tab.
    const readPending = agent.call(tabTool('query_entities'), { type: 'IfcWall' });
    const readCall = await tab.next('call');
    expect(readCall).toMatchObject({ name: 'query_entities', arguments: { type: 'IfcWall' } });
    tab.reply(welcome.sessionId, readCall.id, textResult('4 walls'));
    expect((await readPending).content).toEqual([{ type: 'text', text: '4 walls' }]);

    // Mutating tool discovered at startup is still refused while the tab grants read-only.
    const refused = await agent.call(tabTool('entity_set_property'), { pset: 'Pset_WallCommon', name: 'FireRating', value: 'EI60' });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent?.code).toBe('READ_ONLY');

    // Grant read-write permission in the tab; list_changed fires again.
    tab.sendRaw({ type: 'update', sessionId: welcome.sessionId, permission: 'read-write' });
    await expect.poll(() => agent.listChangedCount()).toBe(2);

    // Still without calling tools/list, the mutating tool now dispatches to the paired tab.
    const editPending = agent.call(tabTool('entity_set_property'), { pset: 'Pset_WallCommon', name: 'FireRating', value: 'EI60' });
    const editCall = await tab.next('call');
    expect(editCall).toMatchObject({
      name: 'entity_set_property',
      arguments: { pset: 'Pset_WallCommon', name: 'FireRating', value: 'EI60' },
    });
    tab.reply(welcome.sessionId, editCall.id, textResult('updated'));
    expect((await editPending).content).toEqual([{ type: 'text', text: 'updated' }]);

    // Disconnect: list_changed fires and tools/list falls back to the static catalog.
    tab.close();
    await expect.poll(() => agent.listChangedCount()).toBe(3);
    expect((await agent.listTools()).map((t) => t.name)).toEqual(initialNames);

    const afterDisconnect = await agent.call(tabTool('query_entities'), { type: 'IfcWall' });
    expect(afterDisconnect.isError).toBe(true);
    expect(afterDisconnect.structuredContent?.code).toBe('VIEWER_NOT_CONNECTED');
  });
});
