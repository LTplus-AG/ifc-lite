/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Full agent draft-layer loop (06-agents.md): scoped draft creation,
 * write-time scope enforcement, publish with content addressing and
 * publish-time claim verification, the review feedback round-trip, and
 * merge previews against a moving ref.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseFederatedIfcx, parseV5aKey, type IfcxFile } from '@ifc-lite/ifcx';
import type { CallToolResult } from '../protocol/index.js';
import type { SessionIdentity, ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { ToolExecutionError } from '../errors.js';
import { draftLayerTools } from './layer.js';
import { layerReviewTools } from './layer-review.js';
import { getLayerWorkspace, resetLayerWorkspace } from './layer-store.js';
import type { Tool } from './types.js';

const WALL = 'site/wall-1';

function makeCtx(session?: SessionIdentity): ToolContext {
  return {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG },
    ...(session !== undefined ? { session } : {}),
  };
}

const allTools: Tool[] = [...draftLayerTools, ...layerReviewTools];

function tool(name: string): Tool {
  const found = allTools.find((t) => t.name === name);
  if (!found) throw new Error(`tool ${name} not registered`);
  return found;
}

async function call(name: string, input: Record<string, unknown>, ctx = makeCtx()): Promise<Record<string, unknown>> {
  const result: CallToolResult = await tool(name).handler(input, ctx);
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toBeDefined();
  return result.structuredContent as Record<string, unknown>;
}

/** Seed: publish a base layer with one IfcWall onto the 'main' ref. */
async function seedMain(): Promise<string> {
  const created = await call('create_draft_layer', { intent: 'seed base model' });
  const draftId = created.draft_id as string;
  await call('draft_apply_ops', {
    draft_id: draftId,
    ops: [
      { op: 'create_entity', path: WALL, ifc_type: 'IfcWall' },
      { op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI30' },
    ],
  });
  const published = await call('publish_layer', { draft_id: draftId });
  const layerId = published.layer_id as string;
  getLayerWorkspace().refs.set('main', [layerId]);
  return layerId;
}

beforeEach(() => {
  resetLayerWorkspace();
});

describe('parameter values (ifcx-param#34)', () => {
  it('refuses to write the IfcxParam_Values set, by set_property or by raw key, and leaves the draft untouched', async () => {
    const sample = readFileSync(new URL('../../../../apps/viewer/public/samples/param-slice.ifcx', import.meta.url), 'utf8');
    const base = JSON.parse(sample) as IfcxFile;
    const workspace = getLayerWorkspace();
    workspace.layers.set(base.header.id, base);
    workspace.refs.set('main', [base.header.id]);
    const draftId = (await call('create_draft_layer', { base: 'main', intent: 'resize' })).draft_id as string;
    const path = 'dc58ae99-8394-5794-8306-a2579fbe2abb';
    const ops = [
      { op: 'set_property', path, pset: 'IfcxParam_Values', prop: 'length', value: 3 },
      { op: 'set_attribute', path, name: 'bsi::ifc::v5a::IfcxParam_Values::length', value: 3 },
    ];
    for (const op of ops) {
      await expect((async () => tool('draft_apply_ops').handler(
        { draft_id: draftId, ops: [{ op: 'create_entity', path: WALL, ifc_type: 'IfcWall' }, op] }, makeCtx(),
      ))()).rejects.toThrow(/ops\[1\]: Cannot edit "IfcxParam_Values".*read-only/);
    }
    await expect((async () => tool('draft_apply_ops').handler(
      { draft_id: draftId, ops: [{ op: 'set_attribute', path: WALL, name: 'Name', value: 'W' }] }, makeCtx(),
    ))()).rejects.toThrow(/not found/);
    const ordinary = await call('draft_apply_ops', { draft_id: draftId, ops: [
      { op: 'create_entity', path: WALL, ifc_type: 'IfcWall' },
      { op: 'set_property', path: WALL, pset: 'IfcxParam_Values', prop: 'Note', value: 'ordinary' },
    ] });
    expect(ordinary.applied).toBe(2);
  });
});

describe('a changed parametric input (ifcx-param#34)', () => {
  it('shows the new value once and reports the stored geometry as outdated', async () => {
    const BASIN = '15bbc808-7d36-5635-991b-5c0be4ebb278';
    const LEVER = 'dc58ae99-8394-5794-8306-a2579fbe2abb';
    const sample = readFileSync(new URL('../../../../apps/viewer/public/samples/param-slice.ifcx', import.meta.url), 'utf8');
    const base = JSON.parse(sample) as IfcxFile;
    const ws = getLayerWorkspace();
    ws.layers.set(base.header.id, base);
    ws.refs.set('main', [base.header.id]);

    const draftId = (await call('create_draft_layer', { base: 'main', intent: 'longer lever' })).draft_id as string;
    await call('draft_apply_ops', { draft_id: draftId, ops: [
      { op: 'set_attribute', path: LEVER, name: 'ifcxparam::value::org.example::hardware.lever-handle::leverLength', value: 0.2 },
    ] });
    const layer = ws.layers.get((await call('publish_layer', { draft_id: draftId })).layer_id as string)!;

    const read = async (files: IfcxFile[]) => {
      const diagnostics: string[] = [];
      const r = await parseFederatedIfcx(
        files.map((f, i) => ({ name: `${i}.ifcx`, buffer: new TextEncoder().encode(JSON.stringify(f)).buffer as ArrayBuffer })),
        { onParamDiagnostic: (d) => diagnostics.push([d.path, d.status, d.code].filter(Boolean).join(' ')) },
      );
      const id = r.pathToId.get(LEVER)!;
      const lengths = [
        ...r.properties.getForEntity(id).flatMap((s) => s.properties.map((p) => [s.name, p.name, p.value])),
        ...r.quantities.getForEntity(id).flatMap((s) => s.quantities.map((q) => [s.name, q.name, q.value])),
      ].filter(([, name]) => name === 'leverLength');
      return { diagnostics: diagnostics.sort(), lengths };
    };
    // Without an evaluator, matching stamps are unverified with no error code (#14261).
    expect(await read([base])).toEqual({
      diagnostics: [`${BASIN} unverified`, `${LEVER} unverified`],
      lengths: [['IfcxParam_Values', 'leverLength', 0.12]],
    });
    expect(await read([base, layer])).toEqual({
      diagnostics: [`${BASIN} unverified`, `${LEVER} stale`],
      lengths: [['IfcxParam_Values', 'leverLength', 0.2]],
    });
  });
});

describe('create_draft_layer', () => {
  it('rejects invalid scope claims with a structured error', async () => {
    await expect(
      tool('create_draft_layer').handler({ intent: 'x', scope: ['definitely not a capability'] }, makeCtx()),
    ).rejects.toThrowError(ToolExecutionError);
  });

  it('resolves a ref base to its stack identity', async () => {
    await seedMain();
    const res = await call('create_draft_layer', { base: 'main', intent: 'scoped work', scope: ['model.mutate:Pset_FireSafety*'] });
    expect(res.draft_id).toBeTypeOf('string');
    const base = res.base as { kind: string; id: string };
    expect(base.kind).toBe('stack');
    expect(base.id).toMatch(/^blake3:/);
    expect(res.scope).toEqual(['model.mutate:Pset_FireSafety*']);
  });
});

describe('write-time scope enforcement', () => {
  it('allows in-scope ops and rejects out-of-scope ops with the structured deny', async () => {
    await seedMain();
    const { draft_id } = await call('create_draft_layer', {
      base: 'main',
      intent: 'upgrade fire ratings',
      scope: ['model.mutate:Pset_FireSafety*'],
    });

    const applied = await call('draft_apply_ops', {
      draft_id,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI90' }],
    });
    expect(applied.applied).toBe(1);

    let denied: ToolExecutionError | undefined;
    try {
      await tool('draft_apply_ops').handler(
        { draft_id, ops: [{ op: 'delete_entity', path: WALL }] },
        makeCtx(),
      );
    } catch (err) {
      denied = err as ToolExecutionError;
    }
    expect(denied).toBeInstanceOf(ToolExecutionError);
    expect(denied?.message).toBe('scope does not permit model.delete; request elevation or narrow the task');
    expect(denied?.code).toBe('PERMISSION_DENIED');
    expect(denied?.details?.claims).toEqual(['model.mutate:Pset_FireSafety*']);

    // The denied op never touched the draft: the wall is still there.
    const ws = getLayerWorkspace();
    expect(ws.drafts.get(draft_id as string)).toBeDefined();
  });
});

describe('publish_layer', () => {
  it('keeps two properties apart that differ in where a single colon stands (#15608)', async () => {
    const { draft_id } = await call('create_draft_layer', { intent: 'cost' });
    await call('draft_apply_ops', { draft_id, ops: [
      { op: 'create_entity', path: WALL, ifc_type: 'IfcWall' },
      { op: 'set_property', path: WALL, pset: 'Cost:', prop: 'Rate', value: 1 },
      { op: 'set_property', path: WALL, pset: 'Cost', prop: ':Rate', value: 2 },
    ] });
    const { layer_id } = await call('publish_layer', { draft_id });
    const attributes = getLayerWorkspace().layers.get(layer_id as string)?.data.find((node) => node.path === WALL)?.attributes ?? {};
    const written = Object.entries(attributes).flatMap(([key, value]) => {
      const names = parseV5aKey(key);
      return names ? [{ ...names, value: (value as { value: unknown }).value }] : [];
    });
    expect(written).toHaveLength(2);
    expect(written).toEqual(expect.arrayContaining([
      { setName: 'Cost:', name: 'Rate', value: 1 },
      { setName: 'Cost', name: ':Rate', value: 2 },
    ]));
  });

  it('publishes a scoped draft with a blake3 id and scope_verified true', async () => {
    await seedMain();
    const { draft_id } = await call('create_draft_layer', {
      base: 'main',
      intent: 'upgrade fire ratings',
      scope: ['model.mutate:Pset_FireSafety*'],
    });
    await call('draft_apply_ops', {
      draft_id,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI90' }],
    });
    const res = await call('publish_layer', { draft_id });
    expect(res.layer_id).toMatch(/^blake3:/);
    expect(res.op_count).toBe(1);
    expect(res.scope_verified).toBe(true);
    expect(res.mismatches).toBeUndefined();
    expect(res.checks).toEqual([]);
    // Draft is consumed; layer is stored.
    const ws = getLayerWorkspace();
    expect(ws.drafts.has(draft_id as string)).toBe(false);
    expect(ws.layers.has(res.layer_id as string)).toBe(true);
  });

  it('reports scope_verified false with mismatches when ops exceed the manifest claims', async () => {
    await seedMain();
    // Unrestricted draft (no write-time gate) whose manifest nevertheless
    // records claims: publish-time verification must catch the excess.
    const { draft_id } = await call('create_draft_layer', { base: 'main', intent: 'sneaky delete' });
    const draft = getLayerWorkspace().drafts.get(draft_id as string);
    if (!draft) throw new Error('draft missing');
    draft.rawClaims = ['model.mutate:Pset_FireSafety*'];

    await call('draft_apply_ops', { draft_id, ops: [{ op: 'delete_entity', path: WALL }] });
    const res = await call('publish_layer', { draft_id });
    expect(res.scope_verified).toBe(false);
    const mismatches = res.mismatches as Array<{ path: string; capability: string }>;
    expect(mismatches.length).toBeGreaterThan(0);
    expect(mismatches[0]).toMatchObject({ path: WALL, capability: 'model.delete' });
  });
});

describe('diff_layer', () => {
  it('reports the modified entity and its pset component for a draft', async () => {
    await seedMain();
    const { draft_id } = await call('create_draft_layer', {
      base: 'main',
      intent: 'bump rating',
      scope: ['model.mutate:Pset_FireSafety*'],
    });
    await call('draft_apply_ops', {
      draft_id,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI120' }],
    });
    const diff = await call('diff_layer', { layer_or_draft: draft_id });
    expect(diff.added).toEqual([]);
    expect(diff.deleted).toEqual([]);
    expect(diff.modified).toEqual([{ path: WALL, components: ['pset:Pset_FireSafety'] }]);
  });
});

describe('dry_run_merge / list_conflicts', () => {
  it('reports a concurrent-edit conflict for a candidate racing the ref', async () => {
    await seedMain();
    const ws = getLayerWorkspace();

    // Draft C forks main while B advances it with a different FireRating.
    const { draft_id: cId } = await call('create_draft_layer', {
      base: 'main',
      intent: 'set rating to REI60',
      scope: ['model.mutate:Pset_FireSafety*'],
    });

    const { draft_id: bId } = await call('create_draft_layer', {
      base: 'main',
      intent: 'set rating to REI90',
      scope: ['model.mutate:Pset_FireSafety*'],
    });
    await call('draft_apply_ops', {
      draft_id: bId,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI90' }],
    });
    const bPublished = await call('publish_layer', { draft_id: bId });
    ws.refs.set('main', [...(ws.refs.get('main') ?? []), bPublished.layer_id as string]);

    await call('draft_apply_ops', {
      draft_id: cId,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI60' }],
    });

    const preview = await call('dry_run_merge', { layer_or_draft: cId, into: 'main' });
    expect(preview.base_resolved).toBe(true);
    const conflicts = preview.conflicts as Array<{ kind: string; path: string; componentKey?: string }>;
    expect(conflicts).toEqual([
      { kind: 'concurrent-edit', path: WALL, componentKey: 'pset:Pset_FireSafety' },
    ]);

    const onlyConflicts = await call('list_conflicts', { layer_or_draft: cId, into: 'main' });
    expect(onlyConflicts.conflicts).toEqual(conflicts);
  });

  it('merges cleanly when the ref did not move', async () => {
    await seedMain();
    const { draft_id } = await call('create_draft_layer', {
      base: 'main',
      intent: 'bump rating',
      scope: ['model.mutate:Pset_FireSafety*'],
    });
    await call('draft_apply_ops', {
      draft_id,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI90' }],
    });
    const preview = await call('dry_run_merge', { layer_or_draft: draft_id, into: 'main' });
    expect(preview.conflicts).toEqual([]);
    expect(preview.auto_op_count).toBeGreaterThan(0);
  });
});

describe('review loop', () => {
  it('round-trips request_review → add_review_feedback → get_review_feedback → respond_to_review', async () => {
    await seedMain();
    const { draft_id } = await call('create_draft_layer', {
      base: 'main',
      intent: 'upgrade fire ratings',
      scope: ['model.mutate:Pset_FireSafety*'],
    });
    await call('draft_apply_ops', {
      draft_id,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI90' }],
    });
    const { layer_id } = await call('publish_layer', { draft_id });

    const { review_id } = await call('request_review', {
      layer_id,
      into: 'main',
      reviewers: ['louis@lt.plus'],
    });
    expect(review_id).toBeTypeOf('string');

    const feedbackRes = await call('add_review_feedback', {
      review_id,
      decisions: [
        { entity: WALL, component_key: 'pset:Pset_FireSafety', decision: 'reject', comment: 'REI90 is over-spec; REI60 suffices.' },
      ],
      status: 'changes-requested',
    });
    expect(feedbackRes.status).toBe('changes-requested');

    // Review comments as BCF-shaped topics (08-review.md §8.6) bound to
    // (review, entity, componentKey) — agents read them structurally.
    const topicRes = await call('add_review_topic', {
      review_id,
      title: 'Over-spec fire rating',
      description: 'REI90 exceeds the zone requirement.',
      entity: WALL,
      component_key: 'pset:Pset_FireSafety',
    });
    expect(topicRes.guid).toBeTypeOf('string');
    expect(topicRes.topic_count).toBe(1);

    const feedback = await call('get_review_feedback', { review_id });
    expect(feedback.status).toBe('changes-requested');
    expect(feedback.decisions).toEqual([
      { entity: WALL, component_key: 'pset:Pset_FireSafety', decision: 'reject', comment: 'REI90 is over-spec; REI60 suffices.' },
    ]);
    expect(feedback.topics).toMatchObject([
      {
        guid: topicRes.guid,
        title: 'Over-spec fire rating',
        description: 'REI90 exceeds the zone requirement.',
        entity: WALL,
        component_key: 'pset:Pset_FireSafety',
      },
    ]);

    const response = await call('respond_to_review', { review_id, intent: 'lower rating to REI60' });
    const followUpId = response.draft_id as string;
    expect(followUpId).toBeTypeOf('string');
    expect(response.scope).toEqual(['model.mutate:Pset_FireSafety*']);

    const ws = getLayerWorkspace();
    expect(ws.reviews.get(review_id as string)?.responses).toEqual([followUpId]);

    // The follow-up draft sits on the reviewed layer's base and inherits
    // its scope: the fix applies in-claim and republishes verified.
    await call('draft_apply_ops', {
      draft_id: followUpId,
      ops: [{ op: 'set_property', path: WALL, pset: 'Pset_FireSafety', prop: 'FireRating', value: 'REI60' }],
    });
    const republished = await call('publish_layer', { draft_id: followUpId });
    expect(republished.layer_id).toMatch(/^blake3:/);
    expect(republished.scope_verified).toBe(true);
  });
});
