/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a call needs just any loaded model, it takes one the token may read:
 * the three dictionary tools of bSDD, and the viewer a server opens at start.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { fullScope, type AuthScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type LoadedModel, type ToolContext } from '../context.js';
import { PromptRegistry } from '../prompts/types.js';
import { ResourceRegistry } from '../resources/types.js';
import { MCPServer } from '../server.js';
import { ViewerManager, type ViewerState } from '../viewer-manager.js';
import { bsddTools } from './bsdd.js';
import { ToolRegistry } from './types.js';

/** The models that were used, in the order of the calls. */
let used: string[];

/** A model whose bSDD client answers without the network and notes that it was asked. */
function model(id: string): LoadedModel {
  const answer = <T>(value: T) => async () => { used.push(id); return value; };
  const bsdd = {
    search: answer([]),
    fetchClassInfo: answer({ uri: 'uri', code: 'IfcWall', name: 'Wall', classProperties: [] }),
    getPropertySets: answer(new Map()),
  };
  const backend = { dispose() {}, setPeerScopes() {}, getMutationView: () => null };
  return { id, name: id, bim: { bsdd }, backend } as unknown as LoadedModel;
}

function registryOf(...ids: string[]): InMemoryModelRegistry {
  const registry = new InMemoryModelRegistry();
  for (const id of ids) registry.add(model(id));
  return registry;
}

const scope: AuthScope = { ...fullScope(), modelIds: ['readable'] };
const context = (registry: InMemoryModelRegistry): ToolContext => ({
  registry, scope, progress: NOOP_PROGRESS, log: SILENT_LOGGER,
  signal: new AbortController().signal, config: { ...DEFAULT_CONFIG, allowedPaths: [] },
});

beforeEach(() => { used = []; });

describe('a tool that works on any model', () => {
  const calls: Array<[string, Record<string, unknown>]> = [
    ['bsdd_search', { query: 'wall' }], ['bsdd_class', { ifc_type: 'IfcWall' }], ['bsdd_property_sets', { ifc_type: 'IfcWall' }],
  ];

  it.each(calls)('%s takes one the token may read', async (name, input) => {
    const tool = bsddTools.find((t) => t.name === name)!;
    await tool.handler(input, context(registryOf('another', 'readable')));
    expect(used).toEqual(['readable']);
  });

  it.each(calls)('%s asks for one when there is none', async (name, input) => {
    const tool = bsddTools.find((t) => t.name === name)!;
    for (const registry of [registryOf(), registryOf('another')]) {
      const error = await Promise.resolve().then(() => tool.handler(input, context(registry))).then(() => undefined, (err: unknown) => err);
      expect(error).toMatchObject({ code: 'MODEL_NOT_FOUND', message: 'Load a model first; bSDD tools share its bim namespace.' });
    }
    expect(used).toEqual([]);
  });
});

it('the viewer opened at start shows a model the scope permits', async () => {
  const opened: string[] = [];
  const viewer = new ViewerManager(() => null);
  viewer.open = async (m) => { opened.push(m.id); return {} as ViewerState; };
  const none = { tools: new ToolRegistry(), resources: new ResourceRegistry(), prompts: new PromptRegistry() };
  const start = (registry: InMemoryModelRegistry) => new MCPServer({ version: 'test', registry, scope, viewer, ...none }).maybeAutoOpenViewer({ autoOpen: true });
  expect(await start(registryOf('another'))).toBe(null);
  await start(registryOf('another', 'readable'));
  expect(opened).toEqual(['readable']);
});
