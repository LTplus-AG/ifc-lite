/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A blank `AuthScope.user` or BCF author ('' or whitespace) names nobody: it
 * must not own a publication journal, match a blank reviewer, or be recorded
 * as an author. Each case runs through a real `MCPServer`.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { getProvenance } from '@ifc-lite/ifcx';
import {
  InMemoryModelRegistry,
  InProcessTransport,
  MCPServer,
  PROTOCOL_VERSION,
  PromptRegistry,
  ResourceRegistry,
  ToolRegistry,
  fullScope,
  type Tool,
} from '../index.js';
import { draftLayerTools } from './layer.js';
import { layerReviewTools } from './layer-review.js';
import { bcfPublicationTools } from './bcf-publication.js';
import { bcfTools } from './bcf.js';
import { getLayerWorkspace, resetLayerWorkspace } from './layer-store.js';

const BLANKS = ['', '   ', '\t\n'];

interface Called { isError?: boolean; structuredContent: Record<string, unknown> }

/** A session server for `user`; `probe` reports what the tools see as the principal. */
async function serverFor(user: string, sessionId: string) {
  const tools = new ToolRegistry();
  tools.registerAll([...draftLayerTools, ...layerReviewTools, ...bcfPublicationTools, ...bcfTools]);
  tools.register({
    name: 'probe', description: 'reports the session principal', scope: 'read',
    inputSchema: { type: 'object' },
    handler: (_input, ctx) => ({ content: [], structuredContent: { principal: ctx.session?.principal ?? null } }),
  } satisfies Tool);
  const server = new MCPServer({
    version: '0.0.0-test', registry: new InMemoryModelRegistry(), scope: { ...fullScope(), user },
    config: { samplingEnabled: false }, tools, resources: new ResourceRegistry(), prompts: new PromptRegistry(),
    sessionId,
  });
  const transport = new InProcessTransport();
  void transport.connect(server);
  await transport.send({ jsonrpc: '2.0', id: 0, method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
  let id = 1;
  return async (name: string, args: Record<string, unknown> = {}): Promise<Called> => {
    const res = await transport.send({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }) as { result: Called };
    return res.result;
  };
}

/** Drafts and publishes a one-wall layer as `call`'s user. */
async function publishWall(call: Awaited<ReturnType<typeof serverFor>>): Promise<Called> {
  const draft = await call('create_draft_layer', { intent: 'wall' });
  await call('draft_apply_ops', { draft_id: draft.structuredContent.draft_id, ops: [{ op: 'create_entity', path: 'site/wall-1', ifc_type: 'IfcWall' }] });
  return call('publish_layer', { draft_id: draft.structuredContent.draft_id });
}

/** Alice publishes a layer onto 'main' in her own session and returns its id. */
async function alicePublishes() {
  const alice = await serverFor('alice', 'session-alice');
  const layerId = (await publishWall(alice)).structuredContent.layer_id as string;
  getLayerWorkspace('session-alice').refs.set('main', [layerId]);
  return { alice, layerId };
}

beforeEach(() => resetLayerWorkspace());

describe('a blank user is not a principal', () => {
  it.each(BLANKS)('the session principal is absent for user %j', async (user) => {
    const call = await serverFor(user, 'session-blank');
    expect((await call('probe')).structuredContent.principal).toBeNull();
  });

  it.each(BLANKS)('remote BCF publication refuses user %j instead of opening a journal for it', async (user) => {
    const call = await serverFor(user, 'session-blank');
    const result = await call('bcf_publications_list');
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('PERMISSION_DENIED');
  });

  it('a blank caller cannot read a review that lists a blank reviewer', async () => {
    const { layerId } = await alicePublishes();
    // Seed the record directly: request_review now refuses a blank reviewer
    // (next test), but access must not hinge on that one write path.
    const ws = getLayerWorkspace('session-alice');
    ws.reviews.set('r-blank', { id: 'r-blank', layerId, into: 'main', reviewers: ['   '], status: 'open',
      feedback: [], topics: [], responses: [], owner: 'alice' });
    const blank = await serverFor('   ', 'session-blank');
    const read = await blank('get_review_feedback', { review_id: 'r-blank' });
    expect(read.isError).toBe(true);
    expect(read.structuredContent.code).toBe('ENTITY_NOT_FOUND');
  });

  it.each(BLANKS)('request_review refuses reviewer %j', async (reviewer) => {
    const { alice, layerId } = await alicePublishes();
    const result = await alice('request_review', { layer_id: layerId, into: 'main', reviewers: ['bob', reviewer] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('INVALID_INPUT');
  });

  it.each(BLANKS)('layer provenance falls back to the agent principal for user %j', async (user) => {
    const published = await publishWall(await serverFor(user, 'session-blank'));
    expect(published.isError).toBeUndefined();
    const layer = getLayerWorkspace('session-blank').layers.get(published.structuredContent.layer_id as string);
    expect(layer && getProvenance(layer)?.author.principal).toBe('mcp-agent');
  });

  it.each(BLANKS)('the BCF tools refuse author %j', async (author) => {
    const call = await serverFor('alice', 'session-alice');
    const create = await call('bcf_topic_create', { title: 'Clash', author });
    expect(create.isError).toBe(true);
    expect(create.structuredContent.code).toBe('INVALID_INPUT');
    const topic = await call('bcf_topic_create', { title: 'Clash' });
    const guid = topic.structuredContent.guid;
    for (const name of ['bcf_topic_update', 'bcf_topic_close']) {
      const refused = await call(name, { guid, modified_by: author, ...(name === 'bcf_topic_update' ? { comment: 'x' } : {}) });
      expect(refused.structuredContent.code).toBe('INVALID_INPUT');
    }
    expect((await call('bcf_topic_list')).structuredContent).toMatchObject({ topics: [{ status: 'Open' }] });
  });
});
