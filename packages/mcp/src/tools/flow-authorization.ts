/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Host-controlled authorization for Flow capabilities that cross process boundaries. */

import { graphDigest } from '@ifc-lite/flow/checkpoint';
import { canonicalJson, type FlowDocument, type NodeRegistry } from '@ifc-lite/flow';
import { parseCapabilities, type Capability } from '@ifc-lite/extensions';
import { isExactExternalCapability, isExternalCapability, missingExternalGrants, type FlowHost } from '@ifc-lite/flow-nodes';
import type { ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';

/**
 * The key-sorted form of a document or Player inputs. `graphDigest` hashes
 * this form, so running it too keeps one grant from covering two runs that
 * differ only in key order (a record's key order can reach the output).
 */
export function canonicalFlowValue<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T;
}

/** The host's grants for the exact document and Player inputs, without checking what the graph requests. */
function configuredFlowGrants(
  doc: FlowDocument,
  inputs: Readonly<Record<string, unknown>>,
  registry: NodeRegistry<FlowHost>,
  ctx: ToolContext,
): { readonly digest: string; readonly grants: readonly Capability[] } {
  const digest = graphDigest(doc, inputs, registry);
  const parsed = parseCapabilities(ctx.config.flowGrants?.[digest] ?? []);
  // A programmatic ServerConfig skips the --flow-grant parser's exactness
  // check: refuse an external grant that would widen, drop non-external ones.
  if (!parsed.ok || parsed.value.some((cap) => isExternalCapability(cap) && !isExactExternalCapability(cap))) {
    throw new ToolExecutionError({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: `the host has malformed or non-exact Flow grants for authorization digest ${digest}`,
    });
  }
  return { digest, grants: parsed.value.filter(isExactExternalCapability) };
}

/** Resolve grants for the exact document and Player inputs, refusing every unapproved external request. */
function authorizedExternalCapabilities(
  doc: FlowDocument,
  inputs: Readonly<Record<string, unknown>>,
  registry: NodeRegistry<FlowHost>,
  ctx: ToolContext,
  requested: readonly Capability[],
): readonly Capability[] {
  if (!requested.some(isExternalCapability)) return [];
  const { digest: authorizationDigest, grants } = configuredFlowGrants(doc, inputs, registry, ctx);
  const missing = missingExternalGrants(requested, grants);
  if (missing.length > 0) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `the graph requests external capabilities the host did not grant for authorization digest ${authorizationDigest}: ${missing.map((capability) => capability.raw).join(', ')}`,
      details: { authorization_digest: authorizationDigest, missing_capabilities: missing.map((capability) => capability.raw) },
      hint: 'Review the graph file and inputs yourself and compute their digest with `ifc-lite flow digest <graph.flow.json> [--input k=v]...`; '
        + 'configure --flow-grant <that digest>=<capability> for each approved request. Do not copy the digest reported here: the client chose what it sent.',
    });
  }
  return grants;
}

/**
 * Parse the graph's declared capabilities and authorize its external requests:
 * the verdict `run_flow` applies before it runs, and `describe_flow` reports.
 */
export function authorizeFlowCapabilities(
  doc: FlowDocument,
  inputs: Readonly<Record<string, unknown>>,
  registry: NodeRegistry<FlowHost>,
  ctx: ToolContext,
): { readonly requested: readonly Capability[]; readonly grants: readonly Capability[] } {
  // Capabilities first, so a malformed one is reported as itself rather
  // than as every secret being undeclared (#5446 review).
  const parsed = parseCapabilities(doc.capabilities);
  if (!parsed.ok) {
    throw new ToolExecutionError({
      code: ToolErrorCode.INVALID_INPUT,
      message: `the graph declares malformed capabilities: ${parsed.errors.map((e) => e.message).join('; ')}`,
    });
  }
  return { requested: parsed.value, grants: authorizedExternalCapabilities(doc, inputs, registry, ctx, parsed.value) };
}
