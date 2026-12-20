/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hashResolvedNode, type ResolvedNode } from './node-hash.js';
import type {
  Claim,
  NodeRef,
  NodeResolver,
  ScalarDeltaClaim,
  ScalarMetric,
  VerificationFailure,
} from './certificate.js';

const METRIC_PROPERTY_NAME: Record<Exclude<ScalarMetric, 'property-numeric'>, string> = {
  'net-volume': 'NetVolume',
  'element-count': 'ElementCount',
};

export function fail(reason: string, details?: unknown): VerificationFailure {
  return { ok: false, reason, details };
}

export async function verifyNodeRef(
  ref: NodeRef,
  resolver: NodeResolver,
  where: string,
): Promise<VerificationFailure | undefined> {
  const resolved = await resolver(ref.nodeId);
  if (!resolved) return fail(`unresolvable-node`, { where, nodeId: ref.nodeId });
  const recomputed = await hashResolvedNode(resolved);
  if (recomputed !== ref.hash) {
    return fail('hash-mismatch', { where, nodeId: ref.nodeId, expected: ref.hash, actual: recomputed });
  }
  return undefined;
}

function extractMetric(resolved: ResolvedNode, claim: ScalarDeltaClaim): number | undefined {
  if (resolved.kind !== 'property-set') return undefined;
  const propertyName =
    claim.metric === 'property-numeric'
      ? claim.property
      : METRIC_PROPERTY_NAME[claim.metric];
  // Deserialized certificates and resolver payloads are untrusted: a
  // non-string name fails the claim instead of throwing.
  if (typeof propertyName !== 'string' || !propertyName) return undefined;
  // Names compare under NFC, as attr-set matches and stores them (#13756).
  // Two NFC-equal names are ambiguous, so neither resolves.
  const name = propertyName.normalize('NFC');
  const matches = resolved.payload.properties.filter(
    (p) => typeof p.name === 'string' && p.name.normalize('NFC') === name,
  );
  const prop = matches.length === 1 ? matches[0] : undefined;
  // Non-finite resolved values are rejected the same way as non-numeric ones:
  // a NaN metric would make every |actual - expected| comparison false.
  return typeof prop?.value === 'number' && Number.isFinite(prop.value) ? prop.value : undefined;
}

export async function verifyClaim(claim: Claim, resolver: NodeResolver): Promise<VerificationFailure | undefined> {
  if (claim.type === 'subtree-untouched') {
    for (const ref of claim.nodes) {
      const failure = await verifyNodeRef(ref, resolver, 'claim:subtree-untouched');
      if (failure) return failure;
    }
    return undefined;
  }

  if (claim.type === 'hash-equality') {
    if (claim.a.hash !== claim.b.hash) {
      return fail('claim-hash-equality-not-equal', { a: claim.a, b: claim.b });
    }
    const failureA = await verifyNodeRef(claim.a, resolver, 'claim:hash-equality:a');
    if (failureA) return failureA;
    const failureB = await verifyNodeRef(claim.b, resolver, 'claim:hash-equality:b');
    if (failureB) return failureB;
    return undefined;
  }

  // scalar-delta
  // Deserialized certificates bypass createCertificate's validation, so the
  // verifier re-checks finiteness itself: with NaN (or Infinity - Infinity)
  // every `> 1e-9` tolerance below evaluates false and a meaningless claim
  // would verify.
  if (
    !Number.isFinite(claim.before) ||
    !Number.isFinite(claim.after) ||
    !Number.isFinite(claim.delta)
  ) {
    return fail('claim-scalar-delta-non-finite', {
      before: claim.before,
      after: claim.after,
      delta: claim.delta,
    });
  }
  const expectedDelta = claim.after - claim.before;
  if (Math.abs(expectedDelta - claim.delta) > 1e-9) {
    return fail('claim-scalar-delta-arithmetic', {
      before: claim.before,
      after: claim.after,
      delta: claim.delta,
      expectedDelta,
    });
  }
  // Bindings are mandatory (decision Q3) — no branch for their absence.
  const before = await resolver(claim.beforeNodeId);
  if (!before) return fail('unresolvable-node', { where: 'claim:scalar-delta:before', nodeId: claim.beforeNodeId });
  const beforeValue = extractMetric(before, claim);
  if (beforeValue === undefined || Math.abs(beforeValue - claim.before) > 1e-9) {
    return fail('claim-scalar-delta-before-mismatch', {
      nodeId: claim.beforeNodeId,
      metric: claim.metric,
      expected: claim.before,
      actual: beforeValue,
    });
  }
  const after = await resolver(claim.afterNodeId);
  if (!after) return fail('unresolvable-node', { where: 'claim:scalar-delta:after', nodeId: claim.afterNodeId });
  const afterValue = extractMetric(after, claim);
  if (afterValue === undefined || Math.abs(afterValue - claim.after) > 1e-9) {
    return fail('claim-scalar-delta-after-mismatch', {
      nodeId: claim.afterNodeId,
      metric: claim.metric,
      expected: claim.after,
      actual: afterValue,
    });
  }
  return undefined;
}
