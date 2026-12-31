/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A loaded model stays private, even when a stored layer names its content address (ifcx-param#95). */
import { readFileSync } from 'node:fs';
import { snapshotToIfcx } from '@ifc-lite/collab';
import { computeLayerId, computeStackHash, parseIfcxLayerJson, PROVENANCE_KEY, type IfcxFile, type ProvenanceBase } from '@ifc-lite/ifcx';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { draftLayerTools } from './layer.js';
import { layerReviewTools } from './layer-review.js';
import { disposeLayerWorkspace, getLayerWorkspace, resetLayerWorkspace, type DraftLayer } from './layer-store.js';

// Keep the integer literal in the source. A JS number would already have lost the last digit (#15106).
const source = `{
  "header":{"id":"site","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"test","timestamp":"2026-01-01T00:00:00Z"},
  "imports":[],"schemas":{},"data":[
    {"path":"project","attributes":{"bsi::ifc::class":{"code":"IfcProject"}},"children":{"Wall":"wall"}},
    {"path":"wall","attributes":{"bsi::ifc::class":{"code":"IfcWall"},"user::Serial":9007199254740993}}
  ]
}`;
const original = parseIfcxLayerJson(source) as IfcxFile;
const originalId = computeLayerId(original);
const layer = (id: string): ProvenanceBase => ({ kind: 'layer', id });
const stack = (ids: string[]): ProvenanceBase => ({ kind: 'stack', id: computeStackHash(ids) });
const name = 'bsi::ifc::prop::Name';
const workspace = () => getLayerWorkspace('a');
const wall = (draft: DraftLayer) => snapshotToIfcx(draft.doc).data.find((node) => node.path === 'wall')!.attributes!;
const hidden = { scope: { ...fullScope(), modelIds: ['other'] } };

let ctx: ToolContext;
beforeEach(async () => {
  resetLayerWorkspace();
  ctx = {
    registry: new InMemoryModelRegistry(), scope: fullScope(), session: { id: 'a', principal: 'ann' },
    progress: NOOP_PROGRESS, log: SILENT_LOGGER, signal: new AbortController().signal, config: DEFAULT_CONFIG,
  };
  ctx.registry.add(await loadIfcModelFromBytes(new TextEncoder().encode(source), 'site.ifcx', 'site'));
});
afterEach(() => {
  resetLayerWorkspace();
  for (const model of ctx.registry.list()) ctx.registry.remove(model.id);
});

async function call(toolName: string, args: Record<string, unknown>, options: Partial<ToolContext> = {}) {
  const tool = [...draftLayerTools, ...layerReviewTools].find((entry) => entry.name === toolName)!;
  const reply = await tool.handler(args, { ...ctx, ...options });
  return reply.structuredContent as Record<string, unknown>;
}

async function open(base: string, options?: Partial<ToolContext>) {
  const { draft_id } = await call('create_draft_layer', { base, intent: 'Rename the wall' }, options);
  return workspace().drafts.get(draft_id as string)!;
}

/** Stored fixtures also represent malformed provenance that a writer would never produce. */
function stored(id: string, base: ProvenanceBase | null) {
  const file: IfcxFile = {
    ...original,
    header: { ...original.header, id, [PROVENANCE_KEY]: { v: 1, intent: 'Rename', base } } as IfcxFile['header'],
    data: [{ path: 'wall', attributes: { [name]: id } }],
  };
  workspace().layers.set(id, file);
  return file;
}

describe('drafts based on loaded IFCX', () => {
  it('uses the original integer and layer identity, with edits private to the owner and session', async () => {
    const draft = await open('site');
    expect(draft.base).toEqual(layer(originalId));
    expect(wall(draft)['user::Serial']).toEqual({ type: 'IfcInteger', value: '9007199254740993' });
    const edit = { draft_id: draft.id, ops: [{ op: 'set_attribute', path: 'wall', name, value: 'Trial' }] };
    await call('draft_apply_ops', edit);
    expect(wall(draft)[name]).toBe('Trial');
    expect(wall(await open('site'))[name]).toBeUndefined();
    expect(workspace().layers.size).toBe(0);
    for (const session of [{ id: 'b', principal: 'ann' }, { id: 'a', principal: 'bob' }]) {
      await expect(call('draft_apply_ops', edit, { session })).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    }
  });

  it('makes an unreadable model indistinguishable from an unknown base, including on a scope change', async () => {
    const failure = (base: string) => open(base, hidden).then(() => undefined, (error: unknown) => error);
    const unknown = await failure('site');
    expect(unknown).toMatchObject({ code: 'ENTITY_NOT_FOUND', details: { models: [] } });
    await expect(open('site', { scope: { scopes: ['mutate'] } })).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    let live = ctx.scope;
    const pending = open('site', { currentScope: () => live });
    live = hidden.scope;
    await expect(pending).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    ctx.registry.remove('site');
    expect(await failure('site')).toEqual(unknown);
    expect(workspace().drafts.size).toBe(0);
  });

  it('cannot register a draft if the model is replaced or the session ends during the read', async () => {
    const replacement = await loadIfcModelFromBytes(new TextEncoder().encode(source), 'site.ifcx', 'site');
    const first = open('site');
    ctx.registry.add(replacement);
    await expect(first).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    const previous = workspace();
    const second = open('site');
    disposeLayerWorkspace('a');
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(previous.drafts.size).toBe(0);
    expect(workspace().drafts.size).toBe(0);
  });

  it('rejects STEP and unsaved edits, including edits that arrive while reading', async () => {
    const sample = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
    ctx.registry.add(await loadIfcModelFromBytes(sample, 'sample.ifc', 'step'));
    await expect(open('step')).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    const pending = open('site');
    ctx.registry.get('site')!.backend.hasPendingChanges = () => true;
    await expect(pending).rejects.toThrow(/unsaved edits/);
    await expect(open('site')).rejects.toThrow(/unsaved edits/);
    expect(workspace().drafts.size).toBe(0);
  });

  it('reconstructs the model and each delta once, weakest first, through a ref, layer and review', async () => {
    const north = stored('north', layer(originalId));
    const south = stored('south', layer('north'));
    const base = stack(['north', 'south']);
    const third = stored('third', base);
    workspace().refs.set('branch', ['north', 'south', 'third']);
    ctx.registry.get('site')!.backend.hasPendingChanges = () => true;
    expect((await open('south')).baseFiles).toEqual([original, north, south]);
    expect((await open('branch')).baseFiles).toEqual([original, north, south, third]);
    const { review_id } = await call('request_review', { layer_id: 'third', into: 'main' });
    const { draft_id } = await call('respond_to_review', { review_id });
    const draft = workspace().drafts.get(draft_id as string)!;
    expect(draft.base).toEqual(base);
    expect(draft.baseFiles).toEqual([original, north, south]);
    expect(wall(draft)[name]).toBe('south');
    expect(workspace().layers.has(originalId)).toBe(false);
  });

  it('follows loaded deltas through their original source and refuses a missing parent', async () => {
    const loadDelta = async (id: string, parent: string) => {
      const file = {
        ...original,
        header: { ...original.header, id, [PROVENANCE_KEY]: { v: 1, intent: 'Rename', base: layer(parent) } },
        data: [{ path: 'wall', attributes: { [name]: id } }],
      };
      const bytes = new TextEncoder().encode(JSON.stringify(file));
      ctx.registry.add(await loadIfcModelFromBytes(bytes, id + '.ifcx', id));
      return computeLayerId(file);
    };
    const east = await loadDelta('east', originalId);
    const top = await loadDelta('top', east);
    const draft = await open('top');
    expect(draft.baseFiles.map(file => file.header.id)).toEqual(['site', 'east', 'top']);
    expect(wall(draft)['user::Serial']).toEqual({ type: 'IfcInteger', value: '9007199254740993' });
    expect(wall(draft)[name]).toBe('top');
    stored('final', layer(top));
    expect((await open('final')).baseFiles.map(file => file.header.id)).toEqual(['site', 'east', 'top', 'final']);
    ctx.registry.remove('east');
    const before = workspace().drafts.size;
    await expect(open('top')).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    expect(workspace().drafts.size).toBe(before);
  });

  it('opens the same legacy baseline through a loaded model and its stored layer id', async () => {
    const prior = {
      ...original, header: { ...original.header, id: 'first' },
      data: [{ path: 'wall', attributes: { [name]: 'Earlier' } }],
    };
    const priorId = computeLayerId(prior);
    workspace().layers.set(priorId, prior);
    workspace().layers.set(originalId, original);
    workspace().refs.set('main', [priorId, originalId]);
    const draft = await open('site');
    expect(draft.baseFiles).toEqual((await open(originalId)).baseFiles);
    expect(wall(draft)[name]).toBe('Earlier');
  });

  it('keeps the legacy ref prefix when a newer layer names its second entry', async () => {
    workspace().layers.set('a', original);
    const second = { ...original, header: { ...original.header, id: 'b' }, data: [{ path: 'wall', attributes: { [name]: 'old' } }] };
    workspace().layers.set('b', second);
    workspace().refs.set('main', ['a', 'b']);
    const last = stored('c', layer('b'));
    const draft = await open('c');
    expect(draft.baseFiles).toEqual([original, second, last]);
    expect(wall(draft)['user::Serial']).toEqual({ type: 'IfcInteger', value: '9007199254740993' });
    expect(wall(draft)[name]).toBe('c');
  });

  it('rejects hidden, unloaded or replaced ancestors without recording a review response', async () => {
    stored('north', layer(originalId));
    const { review_id } = await call('request_review', { layer_id: 'north', into: 'main' });
    const refused = async (options?: Partial<ToolContext>) => {
      await expect(open('north', options)).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
      await expect(call('respond_to_review', { review_id }, options)).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    };
    await refused(hidden);
    ctx.registry.remove('site');
    await refused();
    const changed = new TextEncoder().encode(source.replace('9007199254740993', '9007199254740992'));
    ctx.registry.add(await loadIfcModelFromBytes(changed, 'site.ifcx', 'site'));
    await refused();
    expect(workspace().drafts.size).toBe(0);
    expect(workspace().reviews.get(review_id as string)!.responses).toEqual([]);
  });

  it('refuses cycles, excessive depth and expensive prefix searches without seeding a partial draft', async () => {
    stored('a', layer('b'));
    stored('b', layer('a'));
    await expect(open('a')).rejects.toThrow(/cycle/);
    for (let i = 0; i < 130; i++) stored(`d${i}`, i === 0 ? null : layer(`d${i - 1}`));
    await expect(open('d129')).rejects.toThrow(/depth limit/);
    stored('unknown', stack(['absent']));
    await expect(open('unknown')).rejects.toMatchObject({ code: 'ENTITY_NOT_FOUND' });
    workspace().refs.set('long', Array<string>(1500).fill('d0'));
    await expect(open('unknown')).rejects.toThrow(/work limit/);
    expect(workspace().drafts.size).toBe(0);
  });
});
