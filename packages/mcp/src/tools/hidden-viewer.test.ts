/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer is one for the whole server, and it can show a model that a token
 * may not read. A call with that token learns that a viewer is open: not the
 * name of the model, not what is picked in it, and not the address of the page
 * that shows it. Nor does it change what the viewer shows. Every registered
 * viewer tool is called here, so a new one is covered as soon as it is
 * registered.
 */

import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fullScope, type AuthScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type LoadedModel, type ToolContext } from '../context.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { PromptRegistry } from '../prompts/types.js';
import { PROTOCOL_VERSION, type JsonRpcMessage } from '../protocol/index.js';
import { buildDefaultResourceRegistry } from '../resources/index.js';
import { MCPServer } from '../server.js';
import { ViewerManager, type SelectionEvent, type SelectionListener, type ViewerState } from '../viewer-manager.js';
import { buildDefaultToolRegistry } from './index.js';

const WALL = '0HiddenWallGlobalId001';
const PICKED: SelectionEvent[] = [];

/** A viewer that shows the model `shown` without a server behind it. */
class OpenViewer extends ViewerManager {
  shown = 'hidden-model';
  private pickListeners = new Set<SelectionListener>();
  override isOpen() { return true; }
  override hasConnectedClient() { return true; }
  /** What the calls did to the viewer. */
  done: string[] = [];
  override close() { this.done.push('close'); }
  override async sendCommand(action: string) { this.done.push(action); }
  override state(): ViewerState {
    return { port: 41237, url: 'http://127.0.0.1:41237/', modelId: this.shown, startedAt: 1, clientCount: 2, selection: PICKED };
  }
  override async open(model: { id: string }): Promise<ViewerState> {
    if (model.id !== this.shown) throw new Error(`Viewer already open for model '${this.shown}'.`);
    return this.state();
  }
  override onSelection(listener: SelectionListener) {
    this.pickListeners.add(listener);
    return () => this.pickListeners.delete(listener);
  }
  pick(model: LoadedModel | null = ctx.registry.get(this.shown)) { for (const listener of this.pickListeners) listener(PICKED, model); }
}

const ARGUMENTS: Record<string, Record<string, unknown>> = {
  viewer_select: { express_ids: [1] }, viewer_wait_for_selection: { timeout_ms: 150 },
  viewer_color_by_property: { type: 'IfcWall', pset: 'P', property: 'Q' }, viewer_set_section: { axis: 'z', position: 1 },
  a2ui_viewer_action: { action: 'resetView' },
};
/** The tools that act on the viewer itself, whatever model it shows, and what each does to it. */
const CHANGES = new Map([
  ['viewer_set_section', 'section'], ['viewer_clear_section', 'clearSection'], ['viewer_color_by_storey', 'colorByStorey'], ['viewer_close', 'close'],
]);
const tools = buildDefaultToolRegistry().list().filter((tool) => tool.name.startsWith('viewer_') || tool.name === 'a2ui_viewer_action');
let viewer: OpenViewer;
let ctx: ToolContext;

beforeAll(async () => {
  const file = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'utf8');
  const [, id, globalId] = /#(\d+)\s*=\s*IFCWALL\('([^']+)'/i.exec(file)!;
  PICKED.push({ expressId: Number(id), globalId: WALL, ifcType: 'IfcWall' });
  const registry = new InMemoryModelRegistry();
  const add = async (name: string, text: string) => registry.add(await loadIfcModelFromBytes(new TextEncoder().encode(text), `${name}.ifc`, name));
  await add('readable', file);
  await add('hidden-model', file.replace(globalId, WALL));
  viewer = new OpenViewer((modelId) => (modelId ? registry.get(modelId) : null));
  ctx = {
    registry, viewer, scope: { ...fullScope(), modelIds: ['readable'] }, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
    signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [] },
  };
});

beforeEach(() => { viewer.done = []; });

/** All a call gives back: the result, or the code, message and details of the error. */
async function answer(name: string, input: Record<string, unknown>, context = ctx): Promise<string> {
  const tool = tools.find((t) => t.name === name)!;
  const call = Promise.resolve().then(() => tool.handler({ ...ARGUMENTS[name], ...input }, context));
  if (name === 'viewer_wait_for_selection') setTimeout(() => viewer.pick(), 20);
  return JSON.stringify(await call.catch((err: Error & { code?: string; details?: unknown }) => ({ code: err.code, message: err.message, details: err.details })));
}

describe('a viewer on a model the token may not read', () => {
  it.each(tools.map((tool) => [tool.name, tool] as const))('%s tells nothing about it', async (name, tool) => {
    const takesModel = 'model_id' in ((tool.inputSchema as { properties?: object }).properties ?? {});
    for (const input of takesModel ? [{}, { model_id: null }, { model_id: '' }, { model_id: 'readable' }] : [{}]) {
      const text = await answer(name, input);
      expect(viewer.done).toEqual([]);
      for (const secret of ['hidden-model', WALL, '41237']) expect(text).not.toContain(secret);
    }
  });

  it('has no selection, and a pick in it does not end the wait', async () => {
    for (const name of ['viewer_get_selection', 'viewer_describe_selection']) {
      expect(JSON.parse(await answer(name, {})).structuredContent).toMatchObject({ selection: [], modelId: null });
    }
    expect(JSON.parse(await answer('viewer_wait_for_selection', {})).structuredContent).toEqual({ selection: [], timedOut: true });
  });

  it('is open, and no more, in the status and to a tool that changes it', async () => {
    const status = await answer('viewer_status', {});
    expect(JSON.parse(status).structuredContent).toEqual({ open: true, modelId: null, selection: [] });
    for (const name of CHANGES.keys()) expect(await answer(name, {})).toBe(status);
    const uri = 'ifc-lite://viewer/status';
    const [contents] = await buildDefaultResourceRegistry().matchProvider(uri)!.read(uri, ctx);
    expect(JSON.parse(contents.text!)).toEqual({ open: true, modelId: null, selection: [] });
  });

  it('refuses another model and an action without its name', async () => {
    expect(JSON.parse(await answer('viewer_open', { model_id: 'readable' }))).toEqual({ code: 'UNSUPPORTED_OPERATION', message: 'The viewer has a different model open.' });
    const refused = { code: 'INVALID_INPUT', message: 'The connected viewer has a different model open.' };
    for (const model_id of [undefined, null, '']) expect(JSON.parse(await answer('viewer_select', { model_id }))).toEqual(refused);
    expect(JSON.parse(await answer('a2ui_viewer_action', {}))).toEqual(refused);
    // The same answer for a model the viewer shows and for one it does not.
    expect(JSON.parse(await answer('a2ui_viewer_action', { action: 'select', refs: ['hidden-model:1'] }))).toEqual(refused);
  });

  it('announces no pick to a session that may not read it', async () => {
    const uris = ['ifc-lite://viewer/selection', 'ifc-lite://model/hidden-model/viewer/selection'];
    const announced = async (scope: AuthScope) => {
      const sent: JsonRpcMessage[] = [];
      const server = new MCPServer({ version: 'test', registry: ctx.registry, tools: buildDefaultToolRegistry(), resources: buildDefaultResourceRegistry(), prompts: new PromptRegistry(), scope, viewer });
      server.attach({ send: (message) => { sent.push(message); } });
      let id = 0;
      const request = (method: string, params: unknown) => server.handleMessage({ jsonrpc: '2.0', id: ++id, method, params });
      await request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      for (const uri of uris) await request('resources/subscribe', { uri });
      viewer.pick();
      viewer.pick(null);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return sent.filter((message) => 'method' in message && message.method === 'notifications/resources/updated').length;
    };
    expect(await announced(ctx.scope)).toBe(0);
    expect(await announced(fullScope())).toBeGreaterThan(1);
  });

  it('is described in full, and changed, for a token that may read it', async () => {
    const full = { ...ctx, scope: fullScope() };
    for (const name of CHANGES.keys()) await answer(name, {}, full);
    expect(viewer.done).toEqual([...CHANGES.values()]);
    for (const name of ['viewer_get_selection', 'viewer_describe_selection', 'viewer_wait_for_selection']) expect(await answer(name, {}, full)).toContain(WALL);
    expect(await answer('viewer_status', {}, full)).toContain('41237');
  });
});
