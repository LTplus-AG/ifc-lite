/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `describe_flow` / `run_flow` (#5167 Phase 4.3): the MCP mirror of
 * `ifc-lite flow describe|run`. These tests go through
 * `buildDefaultToolRegistry()` and look the tools up by name — the same
 * seam every other MCP tool test uses (see `structural.test.ts`,
 * `check-rules.test.ts`) — so a revert of the production change fails on an
 * assertion (`toBeDefined()` / a handler call) rather than a load error.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseFlowDocument } from '@ifc-lite/flow';
import { graphDigest } from '@ifc-lite/flow/checkpoint';
import { createStandardRegistry } from '@ifc-lite/flow-nodes';
import { aiNodes } from '@ifc-lite/flow-nodes/ai';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { buildDefaultToolRegistry } from './index.js';
import type { CallToolResult } from '../protocol/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, '../../../../');
const SAMPLE_IFC = resolve(REPO_ROOT, 'apps/viewer/public/samples/building-architecture.ifc');
// The same shipped example the CLI's `flow.test.ts` runs: a write-capable
// graph (`model.setProperty`, gated on the exact pset) with no element
// creation. Public creation routes and native Undo are independently exercised
// in flow-creation-native.test.ts (#6232).
const AUDIT_FLOW = resolve(REPO_ROOT, 'apps/viewer/src/lib/flow/examples/05-fire-rating-audit.flow.json');

const registry = buildDefaultToolRegistry();
const describeFlow = registry.get('describe_flow');
const runFlow = registry.get('run_flow');

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-flow-'));
});

async function contextWithModel(): Promise<ToolContext> {
  const registryInstance = new InMemoryModelRegistry();
  registryInstance.add(await loadIfcModel(SAMPLE_IFC, { modelId: 'sample' }));
  return {
    registry: registryInstance,
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [dirname(AUDIT_FLOW), tmp] },
  };
}

function structured(result: CallToolResult): Record<string, unknown> {
  return result.structuredContent as Record<string, unknown>;
}

function authorizeFlow(ctx: ToolContext, value: unknown, inputs: Readonly<Record<string, unknown>> = {}): string {
  const doc = parseFlowDocument(JSON.stringify(value));
  const digest = graphDigest(doc, inputs, createStandardRegistry().registerAll(aiNodes));
  ctx.config = { ...ctx.config, flowGrants: { ...ctx.config.flowGrants, [digest]: doc.capabilities } };
  return digest;
}

describe('#5167 describe_flow / run_flow', () => {
  it('registers both tools in default discovery', () => {
    expect(describeFlow, 'describe_flow must be registered').toBeDefined();
    expect(runFlow, 'run_flow must be registered').toBeDefined();
  });

  it('describes missing session services and refuses execution before model resolution (#6612)', async () => {
    if (!describeFlow || !runFlow) throw new Error('flow tools not registered');
    const ctx: ToolContext = { registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS,
      log: SILENT_LOGGER, signal: new AbortController().signal, config: DEFAULT_CONFIG };
    const flow = { flowVersion: 2, id: 'session', name: 'Session', capabilities: ['model.create'],
      inputs: [], outputs: [], nodes: [{ id: 'load', type: 'session.loadModels' }], edges: [] };
    const description = structured(await describeFlow.handler({ flow }, ctx));
    expect(description.ok).toBe(false);
    expect(description.availability).toEqual(expect.arrayContaining([expect.objectContaining({ nodeId: 'load', status: 'unavailable' })]));
    await expect(runFlow.handler({ flow }, ctx)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION', message: expect.stringContaining('sessionModels') });
    expect(ctx.registry.list()).toHaveLength(0);
  });

  it('reports a missing AI model service before model resolution (#6923)', async () => {
    if (!describeFlow || !runFlow) throw new Error('flow tools not registered');
    const ctx: ToolContext = { registry: new InMemoryModelRegistry(), scope: fullScope(), progress: NOOP_PROGRESS,
      log: SILENT_LOGGER, signal: new AbortController().signal, config: DEFAULT_CONFIG };
    const flow = { flowVersion: 2, id: 'ai', name: 'AI', capabilities: ['model.read', 'network.ai'], inputs: [], outputs: [],
      nodes: [{ id: 'walls', type: 'model.select' }, { id: 'table', type: 'table.fromEntities' }, { id: 'sum', type: 'ai.summarize' }],
      edges: [{ from: ['walls', 'entities'], to: ['table', 'entities'] }, { from: ['table', 'table'], to: ['sum', 'table'] }] };
    const description = structured(await describeFlow.handler({ flow }, ctx));
    expect(description.availability).toEqual(expect.arrayContaining([expect.objectContaining({ nodeId: 'sum', status: 'unavailable' })]));
    await expect(runFlow.handler({ flow }, ctx)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION', message: expect.stringContaining('backend feature "ai"') });
    expect(ctx.registry.list()).toHaveLength(0);
  });

  it('describe_flow returns the declared inputs and outputs with types, from an inline document', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const text = await readFile(AUDIT_FLOW, 'utf-8');
    const ctx = await contextWithModel();
    const result = await describeFlow.handler({ flow: JSON.parse(text) }, ctx);
    const info = structured(result) as {
      ok: boolean;
      id: string;
      inputs: Array<{ key: string; kind: string; default?: unknown; paramKind?: string }>;
      outputs: Array<{ key: string; kind?: string; access?: string }>;
      diagnostics: unknown[];
    };
    expect(info.ok).toBe(true);
    expect(info.diagnostics).toEqual([]);
    expect(info.id).toBe('example-fire-rating-audit');
    expect(info.inputs).toEqual([{ key: 'rating.value', label: 'Default fire rating', kind: 'scalar', options: undefined, default: '', paramKind: 'string' }]);
    expect(info.outputs).toEqual([
      { key: 'missingCount.count', label: 'Walls without FireRating', kind: 'scalar', access: 'item' },
      { key: 'table.table', label: 'Wall table', kind: 'table', access: 'item' },
    ]);
  });

  // The #5167 defect this tool exists to close: `parseFlowDocument` is
  // registry-free, so a declared output naming a missing port validates
  // clean under it alone. `describe_flow` must run `validateFlowWiring`
  // (registry-aware) and report the defect, not `ok: true`.
  it('describe_flow reports a declared output naming a missing port as a diagnostic, not ok — and does not throw', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const doc = {
      flowVersion: 1,
      id: 'bad-output',
      name: 'bad',
      capabilities: [],
      inputs: [],
      outputs: [{ nodeId: 'n', port: 'no_such_port', label: 'x' }],
      nodes: [{ id: 'n', type: 'core.number', params: { value: 1 } }],
      edges: [],
    };
    const ctx = await contextWithModel();
    const result = await describeFlow.handler({ flow: doc }, ctx);
    const info = structured(result) as { ok: boolean; diagnostics: Array<{ path: string; message: string }> };
    expect(info.ok).toBe(false);
    expect(info.diagnostics.some((d) => /has no output "no_such_port"/.test(d.message))).toBe(true);
  });

  it('run_flow executes a fixture graph against a real loaded model and returns its declared outputs', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const result = await runFlow.handler({ flow_path: AUDIT_FLOW, model_id: 'sample' }, ctx);
    const summary = structured(result) as {
      ok: boolean;
      outputs: Array<{ key: string; label: string; data: unknown }>;
    };
    expect(summary.ok).toBe(true);
    const missing = summary.outputs.find((o) => o.key === 'missingCount.count');
    const table = summary.outputs.find((o) => o.key === 'table.table');
    expect(missing?.data).toEqual(4);
    expect((table?.data as { rows: unknown[] })?.rows.length).toBeGreaterThan(0);
  });

  it('run_flow with an input override changes the output — proves overrides are applied, not defaults', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const result = await runFlow.handler({ flow_path: AUDIT_FLOW, model_id: 'sample', inputs: { 'rating.value': 'REI90' } }, ctx);
    const summary = structured(result) as { ok: boolean; outputs: Array<{ key: string; data: unknown }> };
    expect(summary.ok).toBe(true);
    const table = summary.outputs.find((o) => o.key === 'table.table');
    expect(table).toBeDefined();
    if (!table) throw new Error('run_flow did not return its declared table output');
    const rows = (table.data as { rows: Array<Record<string, unknown>> }).rows;
    // The rows the run just wrote (walls that had no FireRating) now carry
    // the overridden value, never the graph's own default ('REI60').
    expect(rows.some((r) => r['Pset_WallCommon.FireRating'] === 'REI90')).toBe(true);
    expect(rows.some((r) => r['Pset_WallCommon.FireRating'] === 'REI60')).toBe(false);
  });

  // The CLI had exactly this bug: `--input rating=REI90` (missing the node
  // id) named no declared parameter, was dropped silently, and the graph
  // ran on its defaults while reporting success (#5167).
  it('run_flow rejects an unknown inputs key, naming it, instead of dropping it', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    await expect(runFlow.handler({ flow_path: AUDIT_FLOW, model_id: 'sample', inputs: { rating: 'REI90' } }, ctx))
      .rejects.toThrow(/"rating" name no declared parameter.*rating\.value/s);
  });

  // A node that fails partway (division by zero) must mark the whole run
  // failed; downstream outputs come back without data rather than the
  // half-applied model being reported as success.
  it('a failed node marks the run failed, never reports the half-applied model as success', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const doc = {
      flowVersion: 1,
      id: 'broken',
      name: 'broken',
      capabilities: [],
      inputs: [],
      outputs: [{ nodeId: 'boom', port: 'result', label: 'result' }],
      nodes: [
        { id: 'zero', type: 'core.number', params: { value: 0 } },
        { id: 'boom', type: 'core.math', params: { op: 'divide' } },
      ],
      edges: [
        { from: ['zero', 'value'], to: ['boom', 'a'] },
        { from: ['zero', 'value'], to: ['boom', 'b'] },
      ],
    };
    const ctx = await contextWithModel();
    const result = await runFlow.handler({ flow: doc, model_id: 'sample' }, ctx);
    const summary = structured(result) as { ok: boolean; outputs: Array<{ key: string; data: unknown }> };
    expect(summary.ok).toBe(false);
    expect(summary.outputs.find((o) => o.key === 'boom.result')?.data).toBeUndefined();
  });

  it('refuses a flow_path that escapes the allowed root (safe-path)', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const outside = await mkdtemp(join(tmpdir(), 'ifc-lite-mcp-flow-outside-'));
    const evil = join(outside, 'evil.flow.json');
    await writeFile(evil, await readFile(AUDIT_FLOW, 'utf-8'));
    const ctx: ToolContext = {
      registry: new InMemoryModelRegistry(),
      scope: fullScope(),
      progress: NOOP_PROGRESS,
      log: SILENT_LOGGER,
      signal: new AbortController().signal,
      // Allowed root is `tmp`, not `outside` — a sibling temp dir outside it.
      config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
    };
    await expect(describeFlow.handler({ flow_path: evil }, ctx)).rejects.toThrow(/outside allowed roots/);
    await rm(outside, { recursive: true, force: true });
  });

  it('rejects a structurally invalid document with a diagnostic, not an opaque throw, from describe_flow', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const ctx = await contextWithModel();
    const result = await describeFlow.handler({ flow: { flowVersion: 1, id: 'x', name: 'x', nodes: [{ id: 'a', type: 'core.number', lacing: 'sideways' }], edges: [], inputs: [], outputs: [], capabilities: [] } }, ctx);
    const info = structured(result) as { ok: boolean; diagnostics: Array<{ message: string }> };
    expect(info.ok).toBe(false);
    expect(info.diagnostics.some((d) => /must be one of shortest, longest, cross/.test(d.message))).toBe(true);
  });
});

/**
 * #5377 review — the MCP host provides `tables()`, so `table.joinByKey`'s
 * property strategy runs over MCP as it does in the CLI and the viewer. Without
 * it the node failed at run time over MCP only. Same pilot graph and model as
 * the CLI's `flow-table-connectors.test.ts`.
 */
describe('run_flow — table.joinByKey over MCP (#5167)', () => {
  const MODEL = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('t.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    "#1=IFCPROJECT('0project000000000000001',$,'P',$,$,$,$,$,$);",
    "#10=IFCWALL('0wall000000000000000w1',$,'Wall 1',$,$,$,$,$,$);",
    "#11=IFCWALL('0wall000000000000000w2',$,'Wall 2',$,$,$,$,$,$);",
    "#100=IFCPROPERTYSINGLEVALUE('Mark',$,IFCLABEL('T-100'),$);",
    "#101=IFCPROPERTYSET('0pset0000000000000pw01',$,'Pset_Fabrication',$,(#100));",
    "#102=IFCRELDEFINESBYPROPERTIES('0rel00000000000000rw01',$,$,$,(#10),#101);",
    "#110=IFCPROPERTYSINGLEVALUE('Mark',$,IFCLABEL('T-200'),$);",
    "#111=IFCPROPERTYSET('0pset0000000000000pw02',$,'Pset_Fabrication',$,(#110));",
    "#112=IFCRELDEFINESBYPROPERTIES('0rel00000000000000rw02',$,$,$,(#11),#111);",
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');

  it('matches rows to walls by a property through the model’s entity table', async () => {
    const modelPath = join(tmp, 'marks.ifc');
    await writeFile(modelPath, MODEL);
    const registryInstance = new InMemoryModelRegistry();
    registryInstance.add(await loadIfcModel(modelPath, { modelId: 'marks' }));
    const ctx: ToolContext = {
      registry: registryInstance, scope: fullScope(), progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
    };
    const flow = {
      flowVersion: 1, id: 'mcp-join', name: 'MCP join', capabilities: ['model.read'], inputs: [],
      outputs: [
        { nodeId: 'join', port: 'matched', label: 'Matched' },
        { nodeId: 'join', port: 'unmatched', label: 'Unmatched' },
      ],
      nodes: [
        { id: 'csv', type: 'core.string', params: { value: 'Mark\nT-200\nT-999\n' } },
        { id: 'read', type: 'table.readCsv', params: { columns: [{ name: 'Mark', type: 'string' }] } },
        { id: 'walls', type: 'model.byType', params: { type: 'IfcWall' } },
        { id: 'join', type: 'table.joinByKey', params: { strategy: 'property', column: 'Mark', pset: 'Pset_Fabrication', prop: 'Mark' } },
      ],
      edges: [
        { from: ['csv', 'value'], to: ['read', 'text'] },
        { from: ['walls', 'entities'], to: ['join', 'entities'] },
        { from: ['read', 'table'], to: ['join', 'table'] },
      ],
    };
    expect(runFlow, 'run_flow is registered').toBeDefined();
    const result = structured(await runFlow!.handler({ flow, model_id: 'marks' }, ctx));
    // Before the host provided tables(), this was ok:false with a
    // "host does not support" error from the join node.
    expect(result.ok, JSON.stringify(result.log)).toBe(true);
    const outputs = result.outputs as Array<{ label: string; data: { rows: Array<Record<string, unknown>> } }>;
    const matched = outputs.find((o) => o.label === 'Matched')!.data.rows;
    const unmatched = outputs.find((o) => o.label === 'Unmatched')!.data.rows;
    // Matched to the wall that carries the mark, by GlobalId — not merely
    // "some row matched".
    expect(matched).toEqual([{ Mark: 'T-200', GlobalId: '0wall000000000000000w2' }]);
    expect(unmatched.map((row) => row.Mark)).toEqual(['T-999']);
  });
});


describe('run_flow — secrets (#5167 phase 3.5)', () => {
  it('runs a graph that binds no grant as authored, key order included, like the CLI', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const doc = { flowVersion: 1, id: 'plain', name: 'plain', capabilities: [], inputs: [],
      outputs: [{ nodeId: 'list', port: 'items', label: 'Items' }],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [{ b: 2, a: 1 }] } }], edges: [] };
    const summary = structured(await runFlow.handler({ flow: doc, model_id: 'sample' }, ctx)) as { outputs: Array<{ key: string; data: unknown }> };
    expect(Object.keys((summary.outputs[0].data as Array<Record<string, unknown>>)[0])).toEqual(['b', 'a']);
  });

  it('describe_flow ignores configured grants for a graph that requests nothing external', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const ctx = await contextWithModel();
    const doc = { flowVersion: 1, id: 'r', name: 'r', capabilities: ['model.read'], inputs: [], outputs: [],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [] } }], edges: [] };
    const digest = authorizeFlow(ctx, doc);
    ctx.config = { ...ctx.config, flowGrants: { [digest]: ['network.fetch:*'] } };
    expect(structured(await describeFlow.handler({ flow: doc }, ctx)).ok).toBe(true);
  });

  it('refuses a programmatic --flow-grant entry that is not exact, and points the operator at flow digest', async () => {
    if (!runFlow || !describeFlow) throw new Error('flow tools not registered');
    const ctx = await contextWithModel();
    const doc = { flowVersion: 1, id: 'w', name: 'w', capabilities: ['network.fetch:api.example.com'], inputs: [], outputs: [],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [] } }], edges: [] };
    const digest = authorizeFlow(ctx, doc);
    ctx.config = { ...ctx.config, flowGrants: { [digest]: ['network.fetch:*'] } };
    await expect(Promise.resolve(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    // describe_flow never throws: it reports the bad grant instead (#13732).
    expect(structured(await describeFlow.handler({ flow: doc }, ctx)))
      .toMatchObject({ ok: false, grantError: expect.stringMatching(/non-exact Flow grants/) });
    ctx.config = { ...ctx.config, flowGrants: {} };
    await expect(Promise.resolve(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx)))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED', hint: expect.stringContaining('ifc-lite flow digest') });
  });

  // describe_flow must report the authorization verdict run_flow applies (#13745).
  it('describe_flow reports a malformed capability as not ok, like run_flow', async () => {
    if (!runFlow || !describeFlow) throw new Error('flow tools not registered');
    const ctx = await contextWithModel();
    const doc = { flowVersion: 1, id: 'm', name: 'm', capabilities: ['model.read:'], inputs: [], outputs: [],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [] } }], edges: [] };
    await expect(Promise.resolve(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(structured(await describeFlow.handler({ flow: doc }, ctx)))
      .toMatchObject({ ok: false, grantError: expect.stringMatching(/malformed capabilities/) });
    const text = ((await describeFlow.handler({ flow: doc }, ctx)).content[0] as { text: string }).text;
    expect(text).not.toMatch(/\.\.$/);
  });

  it('describe_flow reports an ungranted external request as not ok, naming it but not the digest', async () => {
    if (!runFlow || !describeFlow) throw new Error('flow tools not registered');
    const ctx = await contextWithModel();
    const doc = { flowVersion: 1, id: 'u', name: 'u', capabilities: ['network.fetch:api.example.com'], inputs: [], outputs: [],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [] } }], edges: [] };
    await expect(Promise.resolve(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const described = structured(await describeFlow.handler({ flow: doc }, ctx));
    expect(described).toMatchObject({ ok: false, grantError: expect.stringContaining('network.fetch:api.example.com') });
    expect(described.grantError).not.toContain(authorizeFlow(ctx, doc));
    expect(structured(await describeFlow.handler({ flow: doc }, ctx))).toMatchObject({ ok: true, grantError: undefined });
  });

  it('describe_flow keeps the diagnostic and availability counts in its summary when a grant fails', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const ctx = await contextWithModel();
    const doc = { flowVersion: 1, id: 'c', name: 'c', capabilities: ['network.fetch:api.example.com'], inputs: [],
      outputs: [{ nodeId: 'list', port: 'missing', label: 'Missing' }],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [] } }], edges: [] };
    const result = await describeFlow.handler({ flow: doc }, ctx);
    const text = (result.content[0] as { text: string }).text;
    expect(structured(result).grantError).toBeDefined();
    expect(text).toMatch(/1 wiring problem\(s\) and 0 unavailable node\(s\)/);
    expect(text).toContain('network.fetch:api.example.com');
  });

  it('a grant for one graph does not authorize the same graph with a smuggled "__proto__" param', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const graph = (value: string) => JSON.parse(`{"flowVersion":1,"id":"p","name":"p","capabilities":["network.fetch:api.example.com"],
      "inputs":[],"outputs":[],"edges":[],"nodes":[{"id":"list","type":"core.list","params":{"items":[${value}]}}]}`) as unknown;
    authorizeFlow(ctx, graph('{"title":"hi"}'));
    const smuggled = graph('{"title":"hi","__proto__":{"message":"x"}}');
    await expect(Promise.resolve(runFlow.handler({ flow: smuggled, model_id: 'sample' }, ctx))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  /** The key order of the first `list.items` row a successful run returns. */
  async function firstItemKeys(ctx: ToolContext, request: Record<string, unknown>): Promise<string[]> {
    if (!runFlow) throw new Error('run_flow not registered');
    const summary = structured(await runFlow.handler({ model_id: 'sample', ...request }, ctx)) as
      { ok: boolean; outputs: Array<{ key: string; data: unknown }> };
    expect(summary.ok).toBe(true);
    const data = summary.outputs.find((output) => output.key === 'list.items')?.data as Array<Record<string, unknown>>;
    return Object.keys(data[0]);
  }

  it('runs the canonical Player inputs it authorized, whatever key order the caller sent', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    // An unused external request makes the run depend on a digest-bound grant.
    const doc = {
      flowVersion: 1, id: 'order', name: 'order', capabilities: ['network.fetch:api.example.com'],
      inputs: [{ nodeId: 'list', param: 'items', label: 'Items', kind: 'scalar' }],
      outputs: [{ nodeId: 'list', port: 'items', label: 'Items' }],
      nodes: [{ id: 'list', type: 'core.list', params: { items: [] } }], edges: [],
    };
    authorizeFlow(ctx, doc, { 'list.items': [{ a: 1, b: 2 }] });
    const keys = (items: unknown[]) => firstItemKeys(ctx, { flow: doc, inputs: { 'list.items': items } });
    expect(await keys([{ a: 1, b: 2 }])).toEqual(['a', 'b']);
    // Same digest, so the same grant: the run must also be the same.
    expect(await keys([{ b: 2, a: 1 }])).toEqual(['a', 'b']);
  });

  it('runs the canonical document it authorized, whatever key order the graph was written in (#13732)', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    // An unused external request makes the run depend on a digest-bound grant.
    const graph = (items: unknown[]) => ({
      flowVersion: 1, id: 'doc-order', name: 'doc-order', capabilities: ['network.fetch:api.example.com'], inputs: [],
      outputs: [{ nodeId: 'list', port: 'items', label: 'Items' }],
      nodes: [{ id: 'list', type: 'core.list', params: { items } }], edges: [],
    });
    authorizeFlow(ctx, graph([{ a: 1, b: 2 }]));
    const keys = (items: unknown[]) => firstItemKeys(ctx, { flow: graph(items) });
    expect(await keys([{ a: 1, b: 2 }])).toEqual(['a', 'b']);
    // Same digest, so the same grant: the run must also be the same.
    expect(await keys([{ b: 2, a: 1 }])).toEqual(['a', 'b']);
  });

  it('describe_flow reports a secret available only when the host granted it for this exact graph', async () => {
    if (!describeFlow) throw new Error('describe_flow not registered');
    const ctx = await contextWithModel();
    const doc = {
      flowVersion: 1, id: 's', name: 's', capabilities: ['secret.read:IFC_LITE_TEST_DESCRIBE_GRANT'], inputs: [], outputs: [],
      nodes: [{ id: 'req', type: 'http.request', params: { url: 'https://api.example.invalid/', headers: { Authorization: 'Bearer {{secret:IFC_LITE_TEST_DESCRIBE_GRANT}}' } } }],
      edges: [],
    };
    process.env.IFC_LITE_TEST_DESCRIBE_GRANT = 'describe-grant-value-123';
    try {
      const status = async () => (structured(await describeFlow.handler({ flow: doc }, ctx)).availability as Array<{ nodeId: string; status: string }>)
        .find((node) => node.nodeId === 'req')?.status;
      expect(await status()).toBe('unavailable');
      authorizeFlow(ctx, doc);
      expect(await status()).toBe('ok');
    } finally {
      delete process.env.IFC_LITE_TEST_DESCRIBE_GRANT;
    }
  });

  it('redacts a secret a granted server echoes back, in the complete result (#5446 review)', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    process.env.IFC_LITE_TEST_ECHO_5446 = 'echoed-secret-value-5446';
    const doc = {
      flowVersion: 1, id: 's', name: 's',
      capabilities: ['secret.read:IFC_LITE_TEST_ECHO_5446', 'network.fetch:api.example.com'], inputs: [],
      outputs: [{ nodeId: 'req', port: 'body', label: 'body' }],
      nodes: [{ id: 'req', type: 'http.request', params: { url: 'https://api.example.com/echo', headers: { Authorization: 'Bearer {{secret:IFC_LITE_TEST_ECHO_5446}}' } } }],
      edges: [],
    };
    const echo = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
        new Response(JSON.stringify({ receivedAuthorization: new Headers(init?.headers).get('authorization') }), { status: 200 }));
    try {
      const denied = await Promise.resolve(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx)).catch((error: unknown) => error);
      expect(denied).toMatchObject({ code: 'PERMISSION_DENIED', details: {
        missing_capabilities: ['secret.read:IFC_LITE_TEST_ECHO_5446', 'network.fetch:api.example.com'],
      } });
      expect(echo).not.toHaveBeenCalled();
      const digest = authorizeFlow(ctx, doc);
      expect((denied as { details: { authorization_digest: string } }).details.authorization_digest).toBe(digest);

      const result = await runFlow.handler({ flow: doc, model_id: 'sample' }, ctx);
      expect(echo).toHaveBeenCalledOnce();
      const everything = JSON.stringify(result);
      expect(everything).toContain('<secret:IFC_LITE_TEST_ECHO_5446>');
      expect(everything).not.toContain('echoed-secret-value-5446');

      const altered = { ...doc, nodes: [{ ...doc.nodes[0], params: { ...doc.nodes[0].params, url: 'https://api.example.com/changed' } }] };
      await expect(runFlow.handler({ flow: altered, model_id: 'sample' }, ctx)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      expect(echo).toHaveBeenCalledOnce();
    } finally {
      echo.mockRestore();
      delete process.env.IFC_LITE_TEST_ECHO_5446;
    }
  });

  it('rejects a {{secret:NAME}} reference the graph does not declare, before the run starts', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const doc = {
      flowVersion: 1, id: 's', name: 's', capabilities: [], inputs: [], outputs: [],
      nodes: [{ id: 'req', type: 'http.request', params: { url: 'https://api.example.invalid/', headers: { Authorization: 'Bearer {{secret:API_TOKEN}}' } } }],
      edges: [],
    };
    await expect(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx)).rejects.toThrow(/does not declare "secret\.read:API_TOKEN"/);
  });

  it('rejects a declared-but-unset secret reference, before the run starts', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const doc = {
      flowVersion: 1, id: 's', name: 's', capabilities: ['secret.read:DEFINITELY_NOT_SET_5167_MCP'], inputs: [], outputs: [],
      nodes: [{ id: 'req', type: 'http.request', params: { url: 'https://api.example.invalid/{{secret:DEFINITELY_NOT_SET_5167_MCP}}' } }],
      edges: [],
    };
    authorizeFlow(ctx, doc);
    expect(process.env.DEFINITELY_NOT_SET_5167_MCP).toBeUndefined();
    await expect(runFlow.handler({ flow: doc, model_id: 'sample' }, ctx)).rejects.toThrow(/declared but not set/);
  });

  it('a declared+set secret is interpolated, but the request is still refused for reaching an ungranted host — and the secret never appears in the result', async () => {
    if (!runFlow) throw new Error('run_flow not registered');
    const ctx = await contextWithModel();
    const doc = {
      flowVersion: 1, id: 's', name: 's', capabilities: ['secret.read:IFC_LITE_TEST_TOKEN_5167_MCP'], inputs: [],
      outputs: [{ nodeId: 'req', port: 'status', label: 'status' }],
      nodes: [{ id: 'req', type: 'http.request', params: { url: 'https://api.example.invalid/', headers: { Authorization: 'Bearer {{secret:IFC_LITE_TEST_TOKEN_5167_MCP}}' } } }],
      edges: [],
    };
    authorizeFlow(ctx, doc);
    process.env.IFC_LITE_TEST_TOKEN_5167_MCP = 'super-secret-mcp-token-value-xyz789';
    try {
      const result = await runFlow.handler({ flow: doc, model_id: 'sample' }, ctx);
      const summary = structured(result) as { ok: boolean; errors: Array<{ message: string }> };
      expect(summary.ok).toBe(false);
      expect(summary.errors[0].message).toMatch(/network\.fetch refused/);
      expect(JSON.stringify(summary)).not.toContain('super-secret-mcp-token-value-xyz789');
    } finally {
      delete process.env.IFC_LITE_TEST_TOKEN_5167_MCP;
    }
  });
});
