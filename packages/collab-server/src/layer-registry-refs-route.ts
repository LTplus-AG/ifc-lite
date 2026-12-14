/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mergeIntoRef } from '@ifc-lite/merge';
import type { MergeInit, RefEntry, RefPolicy, Waiver } from '@ifc-lite/merge';
import type { RegistryReview } from './layer-registry.js';
import { emitRegistryEvent } from './registry-webhooks.js';
import {
  REGISTRY_API_BASE,
  attributedAuthor,
  handlePushError,
  json,
  parseJson,
  readBody,
  type LayerRegistryRouteContext,
} from './layer-registry-http.js';

/** Runtime shape validation for ref policies; undefined = invalid. */
function parseRefPolicy(value: unknown): RefPolicy | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const policy: RefPolicy = {};
  if (raw.requireHumanApproval !== undefined) {
    if (typeof raw.requireHumanApproval !== 'boolean') return undefined;
    policy.requireHumanApproval = raw.requireHumanApproval;
  }
  if (raw.requiredChecks !== undefined) {
    if (!Array.isArray(raw.requiredChecks) || !raw.requiredChecks.every((c) => typeof c === 'string')) {
      return undefined;
    }
    policy.requiredChecks = raw.requiredChecks;
  }
  if (raw.autoMerge !== undefined) {
    if (typeof raw.autoMerge !== 'boolean') return undefined;
    policy.autoMerge = raw.autoMerge;
  }
  return policy;
}

/** Handle `/api/v1/refs` GET, PUT, and `/merge` endpoints. */
export async function handleLayerRegistryRefsRequest(ctx: LayerRegistryRouteContext): Promise<true> {
  const { req, res, method, segments, principal, registry, maxBytes, webhooks } = ctx;

  if (method === 'GET' && segments.length === 1) {
    return json(res, 200, { refs: registry.listRefs() });
  }
  if (method === 'PUT' && segments.length === 2) {
    const text = await readBody(req, maxBytes);
    if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
    const parsed = parseJson(text);
    if (parsed.error !== undefined) return json(res, 400, { error: `invalid JSON body: ${parsed.error}` });
    const body = parsed.value as { layers?: unknown; policy?: unknown } | undefined;
    if (
      !body ||
      (body.layers !== undefined &&
        !(Array.isArray(body.layers) && body.layers.every((id) => typeof id === 'string')))
    ) {
      return json(res, 400, { error: 'body must be { layers?: string[], policy?: RefPolicy }' });
    }
    const policy = body.policy === undefined ? undefined : parseRefPolicy(body.policy);
    if (body.policy !== undefined && policy === undefined) {
      return json(res, 400, {
        error: 'policy must be { requireHumanApproval?: boolean, requiredChecks?: string[] }',
      });
    }
    const name = segments[1];
    const existing = registry.getRef(name);
    const layers = (body.layers as string[] | undefined) ?? existing?.layers ?? [];
    const missing = layers.filter((id) => !registry.hasLayer(id));
    if (missing.length > 0) return json(res, 422, { error: `unknown layer(s): ${missing.join(', ')}` });
    // Policy-protected refs only move through the merge endpoint — that
    // is where required checks and approval rules are enforced.
    const layersChanged =
      existing !== undefined && JSON.stringify(existing.layers) !== JSON.stringify(layers);
    if (existing?.policy && layersChanged) {
      return json(res, 409, {
        error: `ref ${name} is policy-protected; move it via POST ${REGISTRY_API_BASE}refs/${name}/merge`,
      });
    }
    // A protected ref's policy is immutable through this API in v1:
    // letting any write principal PUT `{ "policy": {} }` would strip
    // requireHumanApproval/requiredChecks and neuter the merge gate.
    // (Idempotent re-PUT of the identical policy is allowed.)
    if (
      existing?.policy &&
      policy !== undefined &&
      JSON.stringify(existing.policy) !== JSON.stringify(policy)
    ) {
      return json(res, 409, {
        error: `ref ${name} is policy-protected; its policy cannot be changed via PUT`,
      });
    }
    const entry: RefEntry = {
      layers,
      ...(policy ? { policy } : existing?.policy ? { policy: existing.policy } : {}),
    };
    try {
      registry.setRef(name, entry);
    } catch (err) {
      const handled = handlePushError(res, err);
      if (handled) return handled;
      throw err;
    }
    if (body?.layers !== undefined) {
      emitRegistryEvent(webhooks, 'ref.moved', { ref: name, layers: entry.layers });
    }
    return json(res, existing ? 200 : 201, { ref: name, ...entry });
  }
  if (method === 'GET' && segments.length === 2) {
    const entry = registry.getRef(segments[1]);
    if (!entry) return json(res, 404, { error: `no ref ${segments[1]}` });
    return json(res, 200, { ref: segments[1], ...entry });
  }
  if (method === 'POST' && segments.length === 3 && segments[2] === 'merge') {
    const text = await readBody(req, maxBytes);
    if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
    const parsed = parseJson(text);
    if (parsed.error !== undefined) return json(res, 400, { error: `invalid JSON body: ${parsed.error}` });
    const body = parsed.value as
      | {
          candidate?: string;
          preview?: boolean;
          resolve?: 'ours' | 'theirs';
          resolutions?: unknown[];
          waivers?: Waiver[];
          allow_unrelated?: boolean;
        }
      | undefined;
    if (!body?.candidate) return json(res, 400, { error: 'body must include { candidate: <layer id> }' });
    if (!registry.getRef(segments[1])) return json(res, 404, { error: `no ref ${segments[1]}` });
    if (!registry.hasLayer(body.candidate)) return json(res, 404, { error: `no layer ${body.candidate}` });

    const init: MergeInit = { candidateId: body.candidate, into: segments[1] };
    if (body.preview) init.preview = true;
    if (body.resolve === 'ours' || body.resolve === 'theirs') init.resolve = body.resolve;
    // Per-conflict resolutions from the review UI: strictly-shaped
    // ours/theirs decisions, or edit-in-place with the replacement
    // attributes (08-review.md §8.3). The engine re-validates edited
    // targets (componentKey-scoped, non-relation) when applying.
    if (body.resolutions !== undefined) {
      if (!Array.isArray(body.resolutions)) {
        return json(res, 400, { error: 'resolutions must be an array of { path, component_key?, choice }' });
      }
      const parsedResolutions: NonNullable<MergeInit['resolutions']> = [];
      for (const item of body.resolutions) {
        if (typeof item !== 'object' || item === null) {
          return json(res, 400, { error: 'each resolution must be { path, component_key?, choice: "ours" | "theirs" | "edited" }' });
        }
        const raw = item as Record<string, unknown>;
        const choice = raw.choice;
        if (typeof raw.path !== 'string' || (choice !== 'ours' && choice !== 'theirs' && choice !== 'edited')) {
          return json(res, 400, { error: 'each resolution must be { path, component_key?, choice: "ours" | "theirs" | "edited" }' });
        }
        if (raw.component_key !== undefined && typeof raw.component_key !== 'string') {
          return json(res, 400, { error: 'component_key must be a string when present' });
        }
        if (choice === 'edited') {
          if (
            typeof raw.component_key !== 'string' ||
            typeof raw.attributes !== 'object' ||
            raw.attributes === null ||
            Array.isArray(raw.attributes)
          ) {
            return json(res, 400, {
              error: 'an edited resolution must be { path, component_key, choice: "edited", attributes: { ... } }',
            });
          }
        }
        parsedResolutions.push({
          path: raw.path,
          choice,
          ...(raw.component_key !== undefined ? { componentKey: raw.component_key as string } : {}),
          ...(choice === 'edited'
            ? { attributes: raw.attributes as Record<string, unknown> }
            : {}),
        });
      }
      init.resolutions = parsedResolutions;
    }
    if (Array.isArray(body.waivers)) init.waivers = body.waivers;
    if (body.allow_unrelated) init.allowUnrelated = true;
    if (principal) init.principal = principal.userId;
    // `requireHumanApproval` derives from server-verified state — an
    // approved review object for this (candidate, ref), recorded by the
    // feedback endpoint with the approver's authenticated identity. A
    // caller-asserted approved_by body field would let any write-capable
    // agent bypass the branch protection (unlike the CLI, where the
    // local store's operator IS the approver). Only the LATEST review
    // for the pair is authoritative: a stale approval must not outlive
    // a newer review that was reopened or marked changes-requested.
    const latestReview = registry
      .listReviews()
      .filter((r) => r.layerId === body.candidate && r.into === segments[1])
      .reduce<RegistryReview | undefined>(
        (acc, r) => (acc === undefined || r.openedAt >= acc.openedAt ? r : acc),
        undefined
      );
    if (latestReview?.status === 'approved' && latestReview.approvedBy !== undefined) {
      init.approvedBy = latestReview.approvedBy;
    }
    // The shared flow's requireHumanApproval only fires for
    // `author.kind === 'agent'`, but the kind is self-asserted — an
    // agent that claims to be human would skip the gate. The registry
    // cannot attest species, so for protected refs it requires an
    // approval for EVERY candidate, from a principal other than the
    // (push-credential-bound) author. Previews stay read-only.
    const targetRef = registry.getRef(segments[1]);
    if (targetRef?.policy?.requireHumanApproval && !body.preview) {
      if (init.approvedBy === undefined) {
        return json(res, 403, {
          status: 'policy-failure',
          reason: `ref ${segments[1]} requires an approved review for every merge candidate`,
        });
      }
      const candidateAuthor = attributedAuthor(registry.loadLayer(body.candidate));
      if (candidateAuthor === undefined) {
        // Unknown authorship means approver-vs-author separation cannot
        // be verified — fail closed rather than let a de-facto author
        // approve their own manifest-stripped layer.
        return json(res, 403, {
          status: 'policy-failure',
          reason: `candidate ${body.candidate} carries no provenance author (none stated, or a blank principal); requireHumanApproval refs need attributable candidates`,
        });
      }
      if (init.approvedBy === candidateAuthor) {
        return json(res, 403, {
          status: 'policy-failure',
          reason: `approval by the layer author ${candidateAuthor} does not satisfy requireHumanApproval`,
        });
      }
    }

    let outcome: ReturnType<typeof mergeIntoRef>;
    try {
      outcome = mergeIntoRef(registry, init);
    } catch (err) {
      const handled = handlePushError(res, err);
      if (handled) return handled;
      // The engine refuses malformed edited resolutions (entity-level
      // conflict, relation pseudo-component): a client error, not 500.
      if (err instanceof Error && err.message.includes('edited resolution')) {
        return json(res, 400, { error: err.message });
      }
      throw err;
    }
    switch (outcome.status) {
      case 'fast-forward':
        emitRegistryEvent(webhooks, 'ref.merged', {
          ref: segments[1],
          candidate: body.candidate,
          status: outcome.status,
          auto: false,
        });
        return json(res, 200, { status: outcome.status, layers: outcome.refLayers });
      case 'merged':
        emitRegistryEvent(webhooks, 'ref.merged', {
          ref: segments[1],
          candidate: body.candidate,
          status: outcome.status,
          auto: false,
          merge_layer: outcome.mergeLayerId,
        });
        return json(res, 200, {
          status: outcome.status,
          merge_layer: outcome.mergeLayerId,
          layers: outcome.refLayers,
          ancestor_matched: outcome.ancestorMatched,
        });
      case 'preview':
        return json(res, 200, {
          status: outcome.status,
          plan: outcome.plan,
          ancestor_matched: outcome.ancestorMatched,
        });
      case 'conflicts':
        return json(res, 409, { status: outcome.status, conflicts: outcome.conflicts });
      case 'policy-failure':
        return json(res, 403, { status: outcome.status, reason: outcome.reason });
      case 'unrelated-base':
        return json(res, 422, { status: outcome.status, declared_base: outcome.declaredBase });
    }
  }
  return json(res, 405, { error: `unsupported ${method} on refs` });
}
