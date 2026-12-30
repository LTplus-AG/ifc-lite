/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Review tools on a published layer whose stored provenance manifest has no
 * author (another tool, or history from before manifests were validated).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { PROVENANCE_KEY, type IfcxFile } from '@ifc-lite/ifcx';
import type { ToolContext } from '../context.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { layerReviewTools } from './layer-review.js';
import { getLayerWorkspace, resetLayerWorkspace } from './layer-store.js';

const ctx: ToolContext = {
  registry: new InMemoryModelRegistry(),
  scope: fullScope(),
  progress: NOOP_PROGRESS,
  log: SILENT_LOGGER,
  signal: new AbortController().signal,
  config: { ...DEFAULT_CONFIG },
  session: { id: 's', principal: 'alice' },
};

async function call(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tool = layerReviewTools.find((t) => t.name === name);
  if (!tool) throw new Error(`tool ${name} not registered`);
  const result = await tool.handler(input, ctx);
  expect(result.isError).toBeUndefined();
  return result.structuredContent as Record<string, unknown>;
}

const authorless: IfcxFile = {
  header: {
    id: 'blake3:foreign',
    ifcxVersion: 'ifcx_alpha',
    dataVersion: '1.0.0',
    author: 'other-tool',
    timestamp: '2026-01-01T00:00:00.000Z',
    [PROVENANCE_KEY]: { v: 1, intent: 'From another tool', base: null },
  } as IfcxFile['header'],
  imports: [],
  schemas: {},
  data: [{ path: 'wall-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' } } }],
};

beforeEach(() => {
  resetLayerWorkspace();
  getLayerWorkspace(ctx.session?.id).layers.set(authorless.header.id, authorless);
});

describe('review of a layer whose stored manifest has no author (#12390)', () => {
  it('approves it: no author means no self-approval to refuse', async () => {
    const { review_id } = await call('request_review', { layer_id: authorless.header.id, into: 'main' });
    const approved = await call('add_review_feedback', {
      review_id,
      decisions: [{ entity: 'wall-1', decision: 'accept' }],
      status: 'approved',
    });
    expect(approved.status).toBe('approved');
  });

  it('keeps a stored base id that carries no kind on the follow-up draft', async () => {
    const kindless: IfcxFile = {
      ...authorless,
      header: {
        ...authorless.header,
        id: 'blake3:kindless',
        [PROVENANCE_KEY]: { v: 1, intent: 'From another tool', base: { id: 'blake3:base' } },
      } as IfcxFile['header'],
    };
    const { layers } = getLayerWorkspace(ctx.session?.id);
    layers.set(kindless.header.id, kindless);
    layers.set('blake3:base', { ...authorless, header: { ...authorless.header, id: 'blake3:base' } });
    const { review_id } = await call('request_review', { layer_id: kindless.header.id, into: 'main' });
    const response = await call('respond_to_review', { review_id });
    expect(response.base).toEqual({ kind: 'layer', id: 'blake3:base' });
  });

  it('opens a follow-up draft with no session to carry over', async () => {
    const { review_id } = await call('request_review', { layer_id: authorless.header.id, into: 'main' });
    const response = await call('respond_to_review', { review_id });
    expect(response.review_id).toBe(review_id);
    expect(response.base).toBeNull();
  });
});
