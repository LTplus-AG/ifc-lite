/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * HTTP layer-registry route (10-registry.md): push/pull content-addressed
 * layers by id, a ref database with server-side policy enforcement, and
 * review (PR) objects.
 *
 *   POST /api/v1/layers                    push (id verified server-side)
 *   GET  /api/v1/layers                    list ids
 *   GET  /api/v1/layers/:id                pull
 *   GET  /api/v1/refs                      list refs + policies
 *   PUT  /api/v1/refs/:name                create / move / protect
 *   POST /api/v1/refs/:name/merge          shared merge flow, policies enforced
 *   POST /api/v1/reviews                   open a review (PR object)
 *   GET  /api/v1/reviews[/:id]             read review(s)
 *   POST /api/v1/reviews/:id/feedback      per-entity decisions + status
 *
 * Policy-bearing refs cannot be moved by PUT — only the merge endpoint
 * moves them, which is where required checks and approval rules run.
 * Authorization comes from the server's `authorizeRegistry`. Unless an
 * embedder overrides it, the websocket `authenticate` hook is asked about the
 * `__layer_registry__` pseudo-room. Room-link tokens (`createAccessControl`)
 * never authorize the registry.
 *
 * v1 visibility: any authenticated principal reads ALL layers and refs
 * (team-scoped registry); per-ref/per-layer visibility is the
 * public/internal/private roadmap work (10 §10.5). Approval is a
 * point-in-time check — the lookup and the merge run synchronously in
 * one request, but an approval withdrawn after a merge completed does
 * not un-merge it.
 */

import { initDiff } from '@ifc-lite/diff';
import {
  REGISTRY_API_BASE,
  extractToken,
  handlePushError,
  json,
  parseJson,
  readBody,
  type LayerRegistryRouteContext,
} from './layer-registry-http.js';
import { handleLayerRegistryRefsRequest } from './layer-registry-refs-route.js';
import { handleLayerRegistryReviewsRequest } from './layer-registry-reviews-route.js';
import type * as http from 'node:http';
import { readProvenance } from '@ifc-lite/ifcx';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { mergeIntoRef } from '@ifc-lite/merge';
import { ANONYMOUS_USER_ID, type Principal } from './auth.js';
import type { LayerRegistryStore } from './layer-registry.js';
import { emitRegistryEvent, type RegistryWebhook } from './registry-webhooks.js';

/** Resolve the acting principal, or null to reject with 401. */
export type RegistryAuthorizeFn = (
  token: string | undefined,
  method: string
) => Promise<Principal | null> | Principal | null;

export interface LayerRegistryRouteOptions {
  registry: LayerRegistryStore;
  /** Reject layer pushes over this size (default 50 MB). */
  maxBytes?: number;
  /** When omitted, traffic is anonymous (dev/tests) — matches the blob route. */
  authorize?: RegistryAuthorizeFn;
  /** Event consumers (08-review.md §8.7); empty = no emission. */
  webhooks?: readonly RegistryWebhook[];
}

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Auto-merge (10-registry.md §10.4): after a push, conflict-free +
 * all-green candidates merge unattended into every `autoMerge` ref.
 * Fail-closed by construction:
 *  - `requireHumanApproval` refs never auto-merge (an unattended merge
 *    cannot satisfy an approval).
 *  - Baseless candidates never auto-merge (three-way against an empty
 *    ancestor reads every op as "new" — a disjoint layer would land on
 *    every auto-merge ref).
 *  - `conflicts` / `policy-failure` / `unrelated-base` outcomes have no
 *    side effects in the shared flow, and any throw is contained — an
 *    auto-merge can never fail the push that triggered it.
 */
function runAutoMerges(
  registry: LayerRegistryStore,
  pushedId: string,
  webhooks: readonly RegistryWebhook[]
): void {
  // Containment is by design (see above), but an operator whose auto-merge
  // ref quietly stopped merging has no other signal that it did — so every
  // contained failure is logged. Warnings are per push, not per event.
  let manifest;
  try {
    manifest = readProvenance(registry.loadLayer(pushedId));
  } catch (err) {
    console.warn(`[collab-server] auto-merge skipped: cannot read pushed layer ${JSON.stringify(pushedId)}:`, err);
    return;
  }
  if (!manifest?.base) return;
  // "All-green" is the whole candidate manifest, not just the ref's
  // required checks: a failing check the policy forgot to require must
  // still keep the merge attended.
  if (manifest.checks.some((check) => check.result !== 'pass')) return;
  /** Layer ids already reported as unreadable in this pass; caps the log. */
  const unreadable = new Set<string>();
  for (const [name, entry] of Object.entries(registry.listRefs())) {
    const policy = entry.policy;
    if (!policy?.autoMerge || policy.requireHumanApproval) continue;
    if (entry.layers.includes(pushedId)) continue;
    // Idempotency: a candidate that already landed via a three-way merge
    // is represented by its MERGE layer, not its own id — re-merging it
    // would append a duplicate (usually empty) merge layer per re-push.
    const alreadyMerged = entry.layers.some((layerId) => {
      try {
        return readProvenance(registry.loadLayer(layerId))?.merge?.candidate === pushedId;
      } catch (err) {
        // An unreadable layer reads as "not the merge we're looking for",
        // which can let the same candidate land twice — worth a warning.
        if (!unreadable.has(layerId)) {
          unreadable.add(layerId);
          console.warn(`[collab-server] auto-merge: cannot read ref layer ${JSON.stringify(layerId)}:`, err);
        }
        return false;
      }
    });
    if (alreadyMerged) continue;
    try {
      const outcome = mergeIntoRef(registry, {
        candidateId: pushedId,
        into: name,
        principal: 'registry-automerge',
      });
      if (outcome.status === 'fast-forward' || outcome.status === 'merged') {
        emitRegistryEvent(webhooks, 'ref.merged', {
          ref: name,
          candidate: pushedId,
          status: outcome.status,
          auto: true,
          ...(outcome.status === 'merged' ? { merge_layer: outcome.mergeLayerId } : {}),
        });
      }
    } catch (err) {
      // Contained by contract (see above) — the push still succeeds.
      console.warn(`[collab-server] auto-merge of ${JSON.stringify(pushedId)} into ref ${JSON.stringify(name)} failed:`, err);
    }
  }
}

/**
 * Handle a registry request. Returns false (untouched response) when the
 * path is not a registry path, true when a response was written.
 */
export async function handleLayerRegistryRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: LayerRegistryRouteOptions
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith(REGISTRY_API_BASE)) return false;
  const rawSegments = url.pathname.slice(REGISTRY_API_BASE.length).split('/').filter(Boolean);
  const [head] = rawSegments;
  if (head !== 'layers' && head !== 'refs' && head !== 'reviews' && head !== 'reports') return false;
  let segments: string[];
  try {
    segments = rawSegments.map(decodeURIComponent);
  } catch (err) {
    // Malformed percent-escapes are a client error, not a server fault.
    return json(res, 400, {
      error: `malformed percent-encoding in path: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const method = req.method ?? 'GET';
  let principal: Principal | null = null;
  if (opts.authorize) {
    principal = await opts.authorize(extractToken(req), method);
    if (!principal) return json(res, 401, { error: 'unauthorized' });
  }
  // Both explicit merges and push-triggered auto-merges use synchronous hashes.
  if (method === 'POST' && (head === 'layers' || (head === 'refs' && segments[2] === 'merge'))) await initDiff();
  const registry = opts.registry;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const webhooks = opts.webhooks ?? [];

  // ----- layers ------------------------------------------------------------
  if (head === 'layers') {
    if (method === 'GET' && segments.length === 1) {
      return json(res, 200, { layers: registry.listLayers() });
    }
    if (method === 'GET' && segments.length === 2) {
      const id = segments[1].startsWith('blake3:') ? segments[1] : `blake3:${segments[1]}`;
      if (!registry.hasLayer(id)) return json(res, 404, { error: `no layer ${id}` });
      return json(res, 200, registry.loadLayer(id));
    }
    if (method === 'POST' && segments.length === 1) {
      const text = await readBody(req, maxBytes);
      if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
      const parsed = parseJson(text);
      if (parsed.error !== undefined) return json(res, 400, { error: `invalid JSON body: ${parsed.error}` });
      const file = parsed.value as IfcxFile | undefined;
      if (!file || typeof file.header !== 'object' || !Array.isArray(file.data)) {
        return json(res, 400, { error: 'body must be an IFCX layer document' });
      }
      // Bind the manifest author to the push credential: provenance is
      // otherwise self-asserted, and a spoofed author.principal defeats
      // both the no-self-approval guard and requireHumanApproval (the
      // approver "differs" from a name the real author invented). A
      // manifest-less push would dodge the binding entirely — and later
      // dodge the self-approval separation (no author to compare) — so
      // authenticated pushes must carry provenance. Only enforceable when
      // the deployment authenticates real identities; the anonymous dev
      // sentinel is not a credential to bind against.
      if (principal && principal.userId !== ANONYMOUS_USER_ID) {
        const manifest = readProvenance(file);
        if (!manifest) {
          return json(res, 400, {
            error: 'authenticated pushes must carry a provenance manifest (author identity is bound to the credential)',
          });
        }
        if (manifest.author.principal !== principal.userId) {
          return json(res, 403, {
            error: `manifest author.principal ${manifest.author.principal === undefined ? '(none)' : `"${manifest.author.principal}"`} must match the authenticated principal "${principal.userId}"`,
          });
        }
      }
      try {
        const id = registry.push(file);
        emitRegistryEvent(webhooks, 'layer.pushed', { id });
        runAutoMerges(registry, id, webhooks);
        return json(res, 201, { id });
      } catch (err) {
        const handled = handlePushError(res, err);
        if (handled) return handled;
        // Content that cannot be canonicalized (non-finite numbers, exotic
        // value types) is a client error, not a server fault.
        if (err instanceof Error && err.message.includes('canonicalizable')) {
          return json(res, 400, { error: err.message });
        }
        throw err;
      }
    }
    return json(res, 405, { error: `unsupported ${method} on layers` });
  }

  // ----- reports (check evidence, 08-review.md §8.4) ------------------------
  // The IDS spec/report files whose digests provenance `checks` entries
  // carry. Content-addressed under the digest the manifest already names,
  // digest-verified on write, immutable. Evidence is text (IDS XML, report
  // JSON), so the utf-8 body path is safe.
  if (head === 'reports') {
    if (segments.length !== 2) {
      return json(res, method === 'GET' || method === 'PUT' ? 404 : 405, {
        error: `reports are addressed by digest: ${method} /api/v1/reports/<blake3:hex>`,
      });
    }
    const digest = segments[1].startsWith('blake3:') ? segments[1] : `blake3:${segments[1]}`;
    if (method === 'GET') {
      if (!registry.getReport) return json(res, 501, { error: 'this registry store does not persist check evidence' });
      const bytes = registry.getReport(digest);
      if (bytes === undefined) return json(res, 404, { error: `no report ${digest}` });
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(bytes.byteLength),
        'x-report-digest': digest,
      });
      res.end(Buffer.from(bytes));
      return true;
    }
    if (method === 'PUT') {
      if (!registry.putReport) return json(res, 501, { error: 'this registry store does not persist check evidence' });
      const text = await readBody(req, maxBytes);
      if (text === null) return json(res, 413, { error: `body exceeds ${maxBytes} bytes` });
      try {
        return json(res, 201, { digest: registry.putReport(digest, Buffer.from(text, 'utf-8')) });
      } catch (err) {
        const handled = handlePushError(res, err);
        if (handled) return handled;
        throw err;
      }
    }
    return json(res, 405, { error: `unsupported ${method} on reports` });
  }

  const ctx: LayerRegistryRouteContext = {
    req,
    res,
    method,
    segments,
    principal,
    registry,
    maxBytes,
    webhooks,
  };
  if (head === 'refs') return handleLayerRegistryRefsRequest(ctx);
  return handleLayerRegistryReviewsRequest(ctx);
}
