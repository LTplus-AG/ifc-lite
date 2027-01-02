/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every tool in the default registry describes itself: a title, all four
 * annotation hints, schemas that a standard JSON Schema 2020-12 validator
 * (ajv) accepts in strict mode, and only keywords our own validator enforces.
 * `tools/list` stays under a byte budget that only moves down.
 */

import { describe, expect, it } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { fullScope } from '../auth/scope.js';
import { InMemoryModelRegistry } from '../context.js';
import { PromptRegistry } from '../prompts/index.js';
import type { JsonSchema, ToolDefinition } from '../protocol/index.js';
import { ResourceRegistry } from '../resources/index.js';
import { MCPServer } from '../server.js';
import { InProcessTransport } from '../transport/in-process.js';
import { ENFORCED_KEYWORDS } from '../validate.js';
import { VIEWER_DISPLAY } from './annotations.js';
import { buildDefaultToolRegistry } from './index.js';
import { transformTools } from './transform.js';
import { ToolRegistry } from './types.js';

/** Full-scope catalog budget before the separately budgeted health, scripting and parametric tools. */
const TOOLS_LIST_BUDGET = 149_000;

/**
 * `propose_flow` is read scope by design (a read token may propose; a
 * separately authorized `resume_flow` applies) but writes a pending artifact.
 * Loading and unloading change the session registry.
 */
const READ_SCOPE_WRITERS = new Set(['propose_flow', 'model_load', 'model_unload']);

const tools = buildDefaultToolRegistry().list();

async function listTools(tools: ToolRegistry = buildDefaultToolRegistry()): Promise<{ tools: ToolDefinition[]; bytes: number }> {
  const server = new MCPServer({
    version: 'test', registry: new InMemoryModelRegistry(), tools,
    resources: new ResourceRegistry(), prompts: new PromptRegistry(), scope: fullScope(),
  });
  const transport = new InProcessTransport();
  await transport.connect(server);
  await transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'catalog', version: 'test' } } });
  const res = (await transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })) as { result: { tools: ToolDefinition[] } };
  return { tools: res.result.tools, bytes: Buffer.byteLength(JSON.stringify(res.result)) };
}

/** Keywords used anywhere in a schema; names under `properties` / `$defs` are not keywords. */
function keywords(schema: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) schema.forEach((s) => keywords(s, out));
  else if (schema !== null && typeof schema === 'object') {
    for (const [key, value] of Object.entries(schema)) {
      out.add(key);
      if (key === 'properties' || key === '$defs') Object.values(value as object).forEach((s) => keywords(s, out));
      else if (key !== 'enum' && key !== 'const' && key !== 'default' && key !== 'examples') keywords(value, out);
    }
  }
  return out;
}

function ajv() {
  return new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true, strictRequired: false });
}

describe('tool catalog', () => {
  it.each(tools.map((t) => [t.name, t] as const))('%s has a title and every annotation hint', (_name, tool) => {
    expect(tool.title?.trim()).toBeTruthy();
    const a = tool.annotations ?? {};
    for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
      expect(typeof a[hint], `${tool.name}.${hint}`).toBe('boolean');
    }
  });

  it('annotations agree with scope', () => {
    const wrong = tools.filter((t) => {
      const readOnly = t.annotations?.readOnlyHint === true;
      if (t.scope === 'mutate' || t.scope === 'export') return readOnly;
      // Read scope may change viewer display or explicitly permitted session state.
      if (t.scope === 'read' || t.scope === 'validate') return !readOnly && t.annotations !== VIEWER_DISPLAY && !READ_SCOPE_WRITERS.has(t.name);
      return false;
    });
    for (const name of ['model_load', 'model_unload']) {
      expect(tools.find((tool) => tool.name === name)).toMatchObject({
        scope: 'read', annotations: { readOnlyHint: false, destructiveHint: true },
      });
    }
    expect(wrong.map((t) => `${t.name} (${t.scope})`)).toEqual([]);
  });

  it('every schema keyword is one validateInput enforces or may ignore', () => {
    const unknown = tools.flatMap((t) => [...keywords(t.inputSchema)].filter((k) => !ENFORCED_KEYWORDS.has(k)).map((k) => `${t.name}: ${k}`));
    expect(unknown).toEqual([]);
  });

  it.each(tools.map((t) => [t.name, t] as const))('%s schemas compile under ajv 2020-12 strict mode', (_name, tool) => {
    expect(() => ajv().compile(tool.inputSchema as object)).not.toThrow();
    if (tool.outputSchema) expect(() => ajv().compile(tool.outputSchema as JsonSchema as object)).not.toThrow();
  });

  it('tools/list fits the byte budget', async () => {
    const { tools: listed, bytes } = await listTools();
    expect(listed).toHaveLength(tools.length);
    // The wire carries the metadata, not just the registry (CodeRabbit on #11550).
    for (const t of listed) {
      expect(t.title, t.name).toBeTruthy();
      expect(Object.keys(t.annotations ?? {}).sort(), t.name).toEqual(['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint']);
    }
    expect(listed.find((t) => t.name === 'cost_data')).toMatchObject({ title: 'Cost data', annotations: { readOnlyHint: true, openWorldHint: false } });
    // Preserve the pre-transform budget while accounting for the six new wire contracts (#11583).
    const wireBytes = (names: string[]) => listed.filter((tool) => names.includes(tool.name))
      .reduce((sum, tool) => sum + Buffer.byteLength(JSON.stringify(tool)) + 1, 0); // includes each array separator
    const transformBytes = wireBytes(transformTools.map((tool) => tool.name));
    const scriptingBytes = wireBytes(['script_run', 'script_run_mutate']);
    const healthBytes = wireBytes(['model_stats', 'model_diagnose_geometry', 'model_delivery']);
    expect(scriptingBytes).toBeLessThanOrEqual(8_200);
    expect(healthBytes).toBeLessThanOrEqual(2_500);
    const topologyBytes = wireBytes(['model_door_topology']);
    expect(topologyBytes).toBeLessThanOrEqual(1_500);
    const paramBytes = wireBytes(listed.map((tool) => tool.name).filter((name) => name.startsWith('param_')));
    // Seven of the nine say where they look for a pinned document.
    expect(paramBytes).toBeLessThanOrEqual(10_400);
    const usdzBytes = wireBytes(['export_usdz']);
    expect(usdzBytes).toBeLessThanOrEqual(1_500);
    const radianceBytes = wireBytes(['export_radiance']);
    expect(radianceBytes).toBeLessThanOrEqual(2_400);
    // Four distinct operation schemas share one batch tool.
    const draftBytes = wireBytes(['draft_apply_param_ops']);
    expect(draftBytes).toBeLessThanOrEqual(2_220);
    const addedBytes = draftBytes + scriptingBytes + healthBytes + topologyBytes + paramBytes + usdzBytes + radianceBytes;
    expect(bytes - addedBytes - transformBytes).toBeLessThanOrEqual(135_000);
    expect(bytes - addedBytes).toBeLessThanOrEqual(TOOLS_LIST_BUDGET);
  });

  // CodeRabbit on #11550: toToolDefinition must carry outputSchema and icons onto the wire.
  it('tools/list carries outputSchema and icons when a tool sets them', async () => {
    const registry = new ToolRegistry();
    const outputSchema = { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] };
    const icons = [{ src: 'data:image/svg+xml;base64,PHN2Zy8+', mimeType: 'image/svg+xml', sizes: ['any'] }];
    registry.register({ name: 'probe', description: 'Probe.', inputSchema: { type: 'object' }, outputSchema, icons, handler: () => ({ content: [] }) });
    expect((await listTools(registry)).tools[0]).toMatchObject({ outputSchema, icons });
  });
});
