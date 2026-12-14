/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Operator-side Flow authorization for `ifc-lite flow`: the invocation's
 * `--grant` values, the graph requests they leave uncovered, and the
 * digest an MCP operator approves with `--flow-grant <digest>=<capability>`.
 */

import type { FlowDocument } from '@ifc-lite/flow';
import { graphDigest } from '@ifc-lite/flow/checkpoint';
import { parseCapabilities, parseCapability, type Capability } from '@ifc-lite/extensions';
import { isExactExternalCapability, missingExternalGrants } from '@ifc-lite/flow-nodes';
import { fatal } from '../output.js';

/** Parse the operator's invocation-scoped grants; a graph declaration is never included implicitly. */
export function invocationGrants(args: string[]): readonly Capability[] {
  const raws: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== '--grant') continue;
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) fatal('--grant needs a capability value');
    raws.push(value);
    i += 1;
  }
  const parsed = parseCapabilities(raws);
  if (!parsed.ok) fatal(`invalid --grant: ${parsed.errors.map((error) => error.message).join('; ')}`);
  if (parsed.value.some((capability) => !isExactExternalCapability(capability))) {
    fatal('--grant accepts only exact secret.read:<NAME> or network.fetch:<host> capabilities, no wildcards');
  }
  return parsed.value;
}

/**
 * What `flow validate` reports about the graph's capabilities. Each entry is
 * parsed alone: one malformed capability must not hide the valid ungranted
 * requests beside it, since `flow run` refuses both before anything else.
 */
export function capabilityReport(doc: FlowDocument, grants: readonly Capability[]): { capabilityErrors: string[]; ungranted: string[] } {
  const capabilityErrors: string[] = [];
  const caps: Capability[] = [];
  for (const raw of doc.capabilities) {
    const parsed = parseCapability(raw);
    if (parsed.ok) caps.push(parsed.value);
    else capabilityErrors.push(`${JSON.stringify(raw)}: ${parsed.errors.map((error) => error.message).join('; ')}`);
  }
  return { capabilityErrors, ungranted: missingExternalGrants(caps, grants).map((capability) => capability.raw) };
}

/**
 * The digest MCP `run_flow` checks `--flow-grant` against, computed from
 * the file the operator reviewed rather than read off a client's refusal.
 * `registry` must be the standard + AI registry `run_flow` uses.
 */
export function flowGrantDigest(doc: FlowDocument, inputs: Readonly<Record<string, unknown>>, registry: Parameters<typeof graphDigest>[2]): string {
  return graphDigest(doc, inputs, registry);
}
