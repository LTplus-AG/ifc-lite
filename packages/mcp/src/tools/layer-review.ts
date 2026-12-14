/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Layer review tools (spec 06-agents.md §6.3): diffs, merge previews, and
 * review feedback followed by a corrective draft on the same base.
 */

import { randomUUID } from 'node:crypto';
import { readProvenance } from '@ifc-lite/ifcx';
import { parseScopeClaims } from '@ifc-lite/extensions';
import type { Tool } from './types.js';
import { okResult, fmtCount } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import {
  createDraft,
  getLayerWorkspace,
  resolveAncestorFiles,
  type ReviewTopic,
} from './layer-store.js';
import { requireOwnedReview, requireReview } from './layer-access.js';
import type { LayerReview, ReviewDecision, ReviewStatus } from './layer-store.js';
import { DESTRUCTIVE_NOT_IDEMPOTENT, EDIT, READ_ONLY } from './annotations.js';
import { layerReviewDiffTools } from './layer-review-diff.js';

const requestReview: Tool = {
  name: 'request_review', title: 'Request review', annotations: EDIT,
  description: 'Open a review (the PR object) proposing a published layer for merge into a ref.',
  scope: 'mutate',
  inputSchema: {
    type: 'object',
    properties: {
      layer_id: { type: 'string' },
      into: { type: 'string', description: 'Target ref name.' },
      reviewers: { type: 'array', items: { type: 'string', pattern: '\\S' } },
    },
    required: ['layer_id', 'into'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const ws = getLayerWorkspace(ctx.session?.id);
    const layerId = input.layer_id as string;
    if (!ws.layers.has(layerId)) {
      throw new ToolExecutionError({
        code: ToolErrorCode.ENTITY_NOT_FOUND,
        message: `Unknown layer '${layerId}'. Publish the draft first.`,
      });
    }
    const into = input.into as string;
    if (!ws.refs.has(into)) {
      throw new ToolExecutionError({
        code: ToolErrorCode.ENTITY_NOT_FOUND,
        message: `Unknown ref '${into}' — a review must target an existing ref.`,
        details: { refs: Array.from(ws.refs.keys()) },
      });
    }
    const review: LayerReview = {
      id: randomUUID(),
      layerId,
      into,
      reviewers: (input.reviewers as string[] | undefined) ?? [],
      status: 'open',
      feedback: [],
      topics: [],
      responses: [],
      owner: ctx.session?.principal,
    };
    ws.reviews.set(review.id, review);
    return okResult(`Review ${review.id} opened: ${layerId} → '${review.into}'.`, { review_id: review.id });
  },
};

interface DecisionInput {
  entity: string;
  component_key?: string;
  decision: 'accept' | 'reject';
  comment?: string;
}

const addReviewFeedback: Tool = {
  name: 'add_review_feedback', title: 'Add review feedback', annotations: DESTRUCTIVE_NOT_IDEMPOTENT,
  description: 'Record per-entity reviewer decisions (and optionally a status change) on an open review.',
  scope: 'mutate',
  inputSchema: {
    type: 'object',
    properties: {
      review_id: { type: 'string' },
      decisions: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            entity: { type: 'string' },
            component_key: { type: 'string' },
            decision: { type: 'string', enum: ['accept', 'reject'] },
            comment: { type: 'string' },
          },
          required: ['entity', 'decision'],
          additionalProperties: false,
        },
      },
      status: { type: 'string', enum: ['changes-requested', 'approved'] },
    },
    required: ['review_id', 'decisions'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const ws = getLayerWorkspace(ctx.session?.id);
    const review = requireOwnedReview(ws, input.review_id as string, ctx.session?.principal, {
      allowReviewers: true,
    });
    const decisions = input.decisions as DecisionInput[];
    for (const d of decisions) {
      const entry: ReviewDecision = { entity: d.entity, decision: d.decision };
      if (d.component_key !== undefined) entry.componentKey = d.component_key;
      if (d.comment !== undefined) entry.comment = d.comment;
      review.feedback.push(entry);
    }
    if (input.status === 'approved') {
      // No self-approval — mirrors the registry route: the layer's
      // manifest author cannot satisfy the approval their own merge needs.
      const layer = ws.layers.get(review.layerId);
      const author = layer ? readProvenance(layer)?.author.principal : undefined;
      if (author !== undefined && ctx.session?.principal !== undefined && author === ctx.session.principal) {
        throw new ToolExecutionError({
          code: ToolErrorCode.INVALID_INPUT,
          message: `Layer author '${author}' cannot approve their own review ${review.id}.`,
        });
      }
    }
    if (input.status !== undefined) review.status = input.status as ReviewStatus;
    return okResult(
      `Recorded ${fmtCount(decisions.length, 'decision')} on review ${review.id}; status=${review.status}.`,
      { review_id: review.id, status: review.status, decision_count: review.feedback.length },
    );
  },
};

const getReviewFeedback: Tool = {
  name: 'get_review_feedback', title: 'Get review feedback', annotations: READ_ONLY,
  description: 'Read a review\'s status and per-entity decisions, structured for the agent to act on.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      review_id: { type: 'string' },
    },
    required: ['review_id'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const review = requireReview(getLayerWorkspace(ctx.session?.id), input.review_id as string, ctx.session?.principal);
    return okResult(
      `Review ${review.id}: status=${review.status}, ${fmtCount(review.feedback.length, 'decision')}.`,
      {
        review_id: review.id,
        layer_id: review.layerId,
        into: review.into,
        status: review.status,
        decisions: review.feedback.map((d) => ({
          entity: d.entity,
          ...(d.componentKey !== undefined ? { component_key: d.componentKey } : {}),
          decision: d.decision,
          ...(d.comment !== undefined ? { comment: d.comment } : {}),
        })),
        responses: [...review.responses],
        topics: review.topics.map((t) => ({
          guid: t.guid,
          title: t.title,
          ...(t.description !== undefined ? { description: t.description } : {}),
          entity: t.entity,
          ...(t.componentKey !== undefined ? { component_key: t.componentKey } : {}),
          ...(t.author !== undefined ? { author: t.author } : {}),
          created_at: t.createdAt,
        })),
      },
    );
  },
};

const addReviewTopic: Tool = {
  name: 'add_review_topic', title: 'Add review topic', annotations: EDIT,
  description:
    'Attach a review comment as a BCF-shaped topic bound to (review, entity, componentKey?) — 08-review.md §8.6.',
  scope: 'mutate',
  inputSchema: {
    type: 'object',
    properties: {
      review_id: { type: 'string' },
      title: { type: 'string', minLength: 1 },
      description: { type: 'string' },
      entity: { type: 'string' },
      component_key: { type: 'string' },
    },
    required: ['review_id', 'title', 'entity'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const ws = getLayerWorkspace(ctx.session?.id);
    const review = requireOwnedReview(ws, input.review_id as string, ctx.session?.principal, {
      allowReviewers: true,
    });
    const title = (input.title as string).trim();
    if (title.length === 0) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'title must be non-empty.' });
    }
    const topic: ReviewTopic = {
      guid: randomUUID(),
      title,
      entity: input.entity as string,
      ...(input.description !== undefined ? { description: input.description as string } : {}),
      ...(input.component_key !== undefined ? { componentKey: input.component_key as string } : {}),
      ...(ctx.session?.principal !== undefined ? { author: ctx.session.principal } : {}),
      createdAt: new Date().toISOString(),
    };
    review.topics.push(topic);
    return okResult(`Attached topic ${topic.guid} to review ${review.id}.`, {
      review_id: review.id,
      guid: topic.guid,
      topic_count: review.topics.length,
    });
  },
};

const respondToReview: Tool = {
  name: 'respond_to_review', title: 'Respond to review', annotations: EDIT,
  description:
    'Open a follow-up draft on the reviewed layer\'s base so the agent can address feedback; ' +
    'the draft is recorded as a response on the review.',
  scope: 'mutate',
  inputSchema: {
    type: 'object',
    properties: {
      review_id: { type: 'string' },
      intent: { type: 'string', description: 'Intent for the follow-up draft. Defaults to a reference to the review.' },
    },
    required: ['review_id'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const ws = getLayerWorkspace(ctx.session?.id);
    const review = requireOwnedReview(ws, input.review_id as string, ctx.session?.principal);
    const layer = ws.layers.get(review.layerId);
    if (!layer) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INTERNAL_ERROR,
        message: `Review ${review.id} references unknown layer ${review.layerId}.`,
      });
    }
    const manifest = readProvenance(layer);
    const base = manifest?.base ?? null;
    const baseFiles = resolveAncestorFiles(ws, base, ws.refs.get(review.into) ?? []);
    const rawClaims = manifest?.scope_claim ?? [];
    const parsed = parseScopeClaims(rawClaims);
    if (!parsed.ok) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INVALID_INPUT,
        message: `Reviewed layer carries unparseable scope claims.`,
        details: { errors: parsed.errors },
      });
    }
    const draft = createDraft(ws, {
      base,
      baseFiles,
      intent: (input.intent as string | undefined) ?? `Address review ${review.id} feedback on ${review.layerId}`,
      claims: parsed.value,
      rawClaims: [...rawClaims],
      session: manifest?.author.session,
      owner: ctx.session?.principal,
    });
    review.responses.push(draft.id);
    return okResult(
      `Follow-up draft ${draft.id} opened for review ${review.id} (same base and scope as ${review.layerId}).`,
      { draft_id: draft.id, review_id: review.id, base, scope: [...rawClaims] },
    );
  },
};

export const layerReviewTools: Tool[] = [
  ...layerReviewDiffTools,
  requestReview,
  addReviewFeedback,
  addReviewTopic,
  getReviewFeedback,
  respondToReview,
];
