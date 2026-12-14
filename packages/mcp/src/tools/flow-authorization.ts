/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Host-controlled authorization for Flow capabilities that cross process boundaries. */

import { graphDigest } from '@ifc-lite/flow/checkpoint';
import type { FlowDocument, NodeRegistry } from '@ifc-lite/flow';
import { hasCapability, parseCapabilities, type Capability } from '@ifc-lite/extensions';
import type { FlowHost } from '@ifc-lite/flow-nodes';
import type { ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';

function independentlyAuthorized(capability: Capability): boolean {
  return (capability.scope === 'secret' && capability.action === 'read')
    || (capability.scope === 'network' && capability.action === 'fetch');
}

/** Resolve grants for the exact document and Player inputs, refusing every unapproved external request. */
export function authorizedExternalCapabilities(
  doc: FlowDocument,
  inputs: Readonly<Record<string, unknown>>,
  registry: NodeRegistry<FlowHost>,
  ctx: ToolContext,
  requested: readonly Capability[],
): readonly Capability[] {
  const authorizationDigest = graphDigest(doc, inputs, registry);
  const configured = ctx.config.flowGrants?.[authorizationDigest] ?? [];
  const parsed = parseCapabilities(configured);
  if (!parsed.ok) {
    throw new ToolExecutionError({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: `the host has malformed Flow grants for authorization digest ${authorizationDigest}`,
    });
  }
  const missing = requested.filter((capability) =>
    independentlyAuthorized(capability) && !hasCapability(parsed.value, capability));
  if (missing.length > 0) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `the graph requests external capabilities the host did not grant for authorization digest ${authorizationDigest}: ${missing.map((capability) => capability.raw).join(', ')}`,
      details: { authorization_digest: authorizationDigest, missing_capabilities: missing.map((capability) => capability.raw) },
      hint: `Review the exact graph and inputs, then configure one --flow-grant ${authorizationDigest}=<capability> for each approved request.`,
    });
  }
  return parsed.value;
}
