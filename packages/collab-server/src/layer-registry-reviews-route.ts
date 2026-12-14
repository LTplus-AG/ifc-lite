/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as crypto from 'node:crypto';
import type {
  RegistryReview,
  RegistryReviewTopic,
  RegistryReviewDecision,
} from './layer-registry.js';
import { emitRegistryEvent } from './registry-webhooks.js';
import {
  attributedAuthor,
  handlePushError,
  json,
  parseJson,
  readBody,
  type LayerRegistryRouteContext,
} from './layer-registry-http.js';

/** Runtime shape validation for review decisions; undefined = invalid. */
function parseReviewDecision(value: unknown): RegistryReviewDecision | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.entity !== 'string' || (raw.decision !== 'accept' && raw.decision !== 'reject')) {
    return undefined;
  }
  const decision: RegistryReviewDecision = { entity: raw.entity, decision: raw.decision };
  if (raw.componentKey !== undefined) {
    if (typeof raw.componentKey !== 'string') return undefined;
    decision.componentKey = raw.componentKey;
  }
  if (raw.comment !== undefined) {
    if (typeof raw.comment !== 'string') return undefined;
    decision.comment = raw.comment;
  }
  return decision;
}

/** Handle `/api/v1/reviews` GET, POST, `/topics`, and `/feedback` endpoints. */
export async function handleLayerRegistryReviewsRequest(ctx: LayerRegistryRouteContext): Promise<true> {
  const { req, res, method, segments, principal, registry, maxBytes, webhooks } = ctx;

  if (method === 'GET' && segments.length === 1) {
    return json(res, 200, { reviews: registry.listReviews() });
  }
  if (method === 'GET' && segments.length === 2) {
    const review = registry.getReview(segments[1]);
    if (!review) return json(res, 404, { error: `no review ${segments[1]}` });
    return json(res, 200, review);
  }
  if (method === 'POST' && segments.length === 1) {
    const text = await readBody(req, maxBytes);
    if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
    const parsed = parseJson(text);
    if (parsed.error !== undefined) return json(res, 400, { error: `invalid JSON body: ${parsed.error}` });
    const body = parsed.value as
      | { layer_id?: string; into?: string; reviewers?: string[] }
      | undefined;
    if (!body?.layer_id || !body.into) {
      return json(res, 400, { error: 'body must include { layer_id, into }' });
    }
    if (!registry.hasLayer(body.layer_id)) return json(res, 404, { error: `no layer ${body.layer_id}` });
    if (!registry.getRef(body.into)) return json(res, 404, { error: `no ref ${body.into}` });
    const review: RegistryReview = {
      id: crypto.randomUUID(),
      layerId: body.layer_id,
      into: body.into,
      reviewers: Array.isArray(body.reviewers) ? body.reviewers : [],
      status: 'open',
      feedback: [],
      ...(principal ? { openedBy: principal.userId } : {}),
      openedAt: new Date().toISOString(),
    };
    try {
      registry.putReview(review);
    } catch (err) {
      const handled = handlePushError(res, err);
      if (handled) return handled;
      throw err;
    }
    emitRegistryEvent(webhooks, 'review.opened', { id: review.id, layer_id: review.layerId, into: review.into });
    return json(res, 201, { id: review.id });
  }
  // Review comments as BCF topics bound to (review, entity, componentKey?)
  // per 08-review.md §8.6. Reads are open to any authenticated principal
  // (agents consume them via get_review_feedback); writes follow the same
  // named-reviewers gate as decisions.
  if (segments.length === 3 && segments[2] === 'topics') {
    const review = registry.getReview(segments[1]);
    if (!review) return json(res, 404, { error: `no review ${segments[1]}` });
    if (method === 'GET') {
      return json(res, 200, { topics: review.topics ?? [] });
    }
    if (method === 'POST') {
      const actor = principal?.userId ?? 'anonymous';
      if (review.reviewers.length > 0 && !review.reviewers.includes(actor)) {
        return json(res, 403, { error: `only the named reviewers may act on review ${review.id}` });
      }
      const text = await readBody(req, maxBytes);
      if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
      const parsed = parseJson(text);
      if (parsed.error !== undefined) return json(res, 400, { error: `invalid JSON body: ${parsed.error}` });
      const body = parsed.value as
        | { title?: unknown; description?: unknown; entity?: unknown; component_key?: unknown; viewpoint?: unknown }
        | undefined;
      if (!body || typeof body.title !== 'string' || body.title.trim().length === 0 || typeof body.entity !== 'string') {
        return json(res, 400, { error: 'body must include { title: string, entity: string }' });
      }
      if (body.description !== undefined && typeof body.description !== 'string') {
        return json(res, 400, { error: 'description must be a string when present' });
      }
      if (body.component_key !== undefined && typeof body.component_key !== 'string') {
        return json(res, 400, { error: 'component_key must be a string when present' });
      }
      if (
        body.viewpoint !== undefined &&
        (typeof body.viewpoint !== 'object' || body.viewpoint === null || Array.isArray(body.viewpoint))
      ) {
        return json(res, 400, { error: 'viewpoint must be an object when present' });
      }
      const topic: RegistryReviewTopic = {
        guid: crypto.randomUUID(),
        title: body.title.trim(),
        entity: body.entity,
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.component_key !== undefined ? { componentKey: body.component_key } : {}),
        ...(principal ? { author: principal.userId } : {}),
        createdAt: new Date().toISOString(),
        ...(body.viewpoint !== undefined ? { viewpoint: body.viewpoint as Record<string, unknown> } : {}),
      };
      review.topics = [...(review.topics ?? []), topic];
      try {
        registry.putReview(review);
      } catch (err) {
        const handled = handlePushError(res, err);
        if (handled) return handled;
        throw err;
      }
      emitRegistryEvent(webhooks, 'review.commented', { id: review.id, guid: topic.guid, entity: topic.entity });
      return json(res, 201, { guid: topic.guid, topic_count: review.topics.length });
    }
    return json(res, 405, { error: `unsupported ${method} on review topics` });
  }
  if (method === 'POST' && segments.length === 3 && segments[2] === 'feedback') {
    const review = registry.getReview(segments[1]);
    if (!review) return json(res, 404, { error: `no review ${segments[1]}` });
    // When the review names reviewers, only they may act on it.
    const actor = principal?.userId ?? 'anonymous';
    if (review.reviewers.length > 0 && !review.reviewers.includes(actor)) {
      return json(res, 403, { error: `only the named reviewers may act on review ${review.id}` });
    }
    const text = await readBody(req, maxBytes);
    if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
    const parsed = parseJson(text);
    if (parsed.error !== undefined) return json(res, 400, { error: `invalid JSON body: ${parsed.error}` });
    const body = parsed.value as { decisions?: unknown[]; status?: unknown } | undefined;
    if (!body || !Array.isArray(body.decisions)) {
      return json(res, 400, { error: 'body must include { decisions: [...] }' });
    }
    // Stored reviews are a contract for downstream tooling: reject unknown
    // decision shapes and status values instead of persisting them verbatim.
    const decisions: RegistryReviewDecision[] = [];
    for (const item of body.decisions) {
      const decision = parseReviewDecision(item);
      if (!decision) {
        return json(res, 400, {
          error:
            'each decision must be { entity: string, decision: "accept" | "reject", componentKey?: string, comment?: string }',
        });
      }
      decisions.push(decision);
    }
    if (body.status !== undefined && body.status !== 'approved' && body.status !== 'changes-requested') {
      return json(res, 400, { error: 'status must be "approved" or "changes-requested"' });
    }
    if (body.status === 'approved') {
      // For a ref that requires human approval, an EMPTY reviewer set means
      // there is no allowlist to attest the approver against — any principal
      // (including a second token an attacker mints for a distinct identity)
      // could self-approve past the merge gate, since the only other check is
      // approver != layer author. Require an explicit reviewer allowlist before
      // an approval can satisfy a protected ref.
      //
      // DESIGN GAP (partially addressed): this closes the "no reviewers named
      // -> anyone approves" hole, but does NOT fully close self-approval. A
      // reviewer named in the allowlist could still be a second identity the
      // same operator controls; the registry cannot attest that two principals
      // are genuinely different humans. Closing that needs an identity provider
      // that binds principals to verified, distinct humans (out of scope here).
      const protectedRef = registry.getRef(review.into)?.policy?.requireHumanApproval === true;
      if (protectedRef && review.reviewers.length === 0) {
        return json(res, 403, {
          error: `review ${review.id} targets a ref that requires human approval but names no reviewers; add an explicit reviewer allowlist before approving`,
        });
      }
      // No self-approval: the layer's manifest author cannot satisfy the
      // approval its own merge needs. (Human-vs-agent identity of the
      // approver is the auth provider's responsibility — the registry
      // enforces attributability and separation, not species.) An
      // unattributed layer (no author, or a blank principal) cannot be
      // checked here; the protected-ref merge gate refuses it instead.
      const layer = registry.hasLayer(review.layerId) ? registry.loadLayer(review.layerId) : undefined;
      const author = layer ? attributedAuthor(layer) : undefined;
      if (author !== undefined && author === actor) {
        return json(res, 403, { error: `layer author ${author} cannot approve their own review` });
      }
    }
    review.feedback.push(...decisions);
    if (body.status === 'approved' || body.status === 'changes-requested') {
      review.status = body.status;
      // Approval identity is server-recorded, never caller-asserted: the
      // merge endpoint reads it back for requireHumanApproval policies.
      if (body.status === 'approved') review.approvedBy = actor;
      else delete review.approvedBy;
    }
    registry.putReview(review);
    emitRegistryEvent(webhooks, 'review.updated', {
      id: review.id,
      status: review.status,
      decision_count: review.feedback.length,
    });
    return json(res, 200, { id: review.id, status: review.status, decision_count: review.feedback.length });
  }
  return json(res, 405, { error: `unsupported ${method} on reviews` });
}
