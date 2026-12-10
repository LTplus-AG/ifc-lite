/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EvaluatedScene } from '../imported-graph.js';
import type { IfcxParseOptions } from '../parse-result.js';
import { ATTR, type ComposedNode } from '../types.js';
import type { EvaluationResult, Evaluator } from './evaluator.js';
import { generatedUseMembers } from './generated-use.js';
import { hashInputs, PARAM_REF, paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';
import { applyEvaluatedMeshes, readEvaluationResult } from './evaluated-meshes.js';

const DERIVED = 'ifcxparam::derived';
const DEFINITION = 'ifcxparam::definition';
const PROFILE = 'ifcxparam::bakeProfile';
const DEFAULT_PROFILE = ['Body'];
const DOCUMENT_NAME = /^definition:([0-9a-f]{64})$/;
const DIGEST = /^sha256-[0-9a-f]{64}$/;

function projectContext(composed: ReadonlyMap<string, ComposedNode>, includeProfiles: boolean) {
  const documents = new Map<string, string>();
  const profiles = new Map<ComposedNode, unknown>();
  const projects: ComposedNode[] = [];
  for (const node of composed.values()) {
    if (paramRecord(node.attributes.get(ATTR.CLASS))?.code !== 'IfcProject') continue;
    projects.push(node);
    for (const [name, child] of node.children) {
      const match = DOCUMENT_NAME.exec(name);
      if (!match) continue;
      const digest = `sha256-${match[1]}`;
      const json = child.attributes.get(DEFINITION);
      if (typeof json === 'string' && !documents.has(digest)
          && sha256Digest(new TextEncoder().encode(json)) === digest) {
        documents.set(digest, json);
      }
    }
  }
  if (includeProfiles) {
    // Visit each composed node once, including across cyclic and shared edges.
    // A project is seeded before any descendants, so nested projects own their profile.
    const queue = [...projects];
    for (const project of projects) profiles.set(project, project.attributes.get(PROFILE));
    for (const node of queue) {
      for (const child of node.children.values()) {
        if (profiles.has(child)) continue;
        profiles.set(child, profiles.get(node));
        queue.push(child);
      }
    }
  }
  return { documents, profiles };
}

function representations(value: unknown): readonly string[] {
  if (value === undefined) return DEFAULT_PROFILE;
  const names = paramRecord(value)?.representations;
  if (!Array.isArray(names) || !names.every((name: unknown) => name === 'Body' || name === 'Clearance')) {
    throw new Error('Invalid ifcx-param 1.0 bake profile');
  }
  return names;
}

function readDefinition(json: string) {
  const value: unknown = JSON.parse(json);
  const doc = paramRecord(value);
  const inputs = doc?.inputs === undefined ? {} : paramRecord(doc.inputs);
  if (typeof doc?.id !== 'string' || typeof doc.version !== 'string' || inputs === undefined
      || jcsCanonicalString(value) !== json) {
    throw new Error('Invalid embedded parametric definition');
  }
  return { id: doc.id, version: doc.version, inputs };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function* staleOccurrences(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  { evaluator, onParamDiagnostic }: IfcxParseOptions,
) {
  const stamped = [];
  for (const node of composed.values()) {
    const expressId = pathToId.get(node.path);
    const stamp = paramRecord(node.attributes.get(DERIVED));
    if (expressId !== undefined && node.attributes.has(PARAM_REF) && typeof stamp?.inputsHash === 'string') {
      stamped.push({ node, expressId, stamp });
    }
  }
  if (stamped.length === 0) return;

  const { documents, profiles } = projectContext(composed, evaluator !== undefined);
  const definitions = new Map<string, ReturnType<typeof readDefinition>>();
  for (const { node, expressId, stamp } of stamped) {
    const path = node.path;
    const pin = paramRecord(node.attributes.get(PARAM_REF));
    if (typeof pin?.digest !== 'string' || !DIGEST.test(pin.digest) || typeof pin.definition !== 'string') {
      onParamDiagnostic?.({ path, status: 'invalid', message: 'Invalid parametric definition pin' });
      continue;
    }
    const definitionJson = documents.get(pin.digest);
    if (definitionJson === undefined) {
      onParamDiagnostic?.({ path, status: 'unresolved', message: 'Pinned parametric definition is unavailable' });
      continue;
    }

    let projection: ReturnType<typeof hashInputs>;
    try {
      let definition = definitions.get(pin.digest);
      if (!definition) {
        definition = readDefinition(definitionJson);
        definitions.set(pin.digest, definition);
      }
      if (`${definition.id}@${definition.version}` !== pin.definition) {
        throw new Error('Embedded parametric definition does not match the pinned id and version');
      }
      projection = hashInputs(node.attributes, definition);
    } catch (error) {
      onParamDiagnostic?.({ path, status: 'invalid', message: errorMessage(error) });
      continue;
    }
    if (projection.inputsHash !== stamp.inputsHash) {
      yield {
        node, expressId, stamp, definitionJson, definitionDigest: pin.digest,
        values: projection.values, profile: profiles.get(node),
      };
    }
  }
}

async function evaluateStale(
  stale: ReturnType<typeof staleOccurrences>,
  composed: Map<string, ComposedNode>,
  evaluator: Evaluator,
  onParamDiagnostic: IfcxParseOptions['onParamDiagnostic'],
) {
  const scene: EvaluatedScene = { edges: new Map(), meshes: new Map() };
  let generated: Set<string> | undefined;
  for (const { node, expressId, stamp, definitionJson, definitionDigest, values, profile } of stale) {
    const path = node.path;
    generated ??= generatedUseMembers(composed);
    if (generated.has(path)) {
      onParamDiagnostic?.({ path, status: 'pending', message: 'Shared use evaluation requires the whole instance group' });
      continue;
    }
    let result: EvaluationResult;
    try {
      result = readEvaluationResult(await evaluator.evaluate({
        definitionJson,
        definitionDigest,
        valuesJson: jcsCanonicalString(values),
        profile: representations(profile),
        occurrence: { expressId, node, scene: composed },
      }));
      if (result.status === 'ok' && result.sourceHash !== stamp.sourceHash) {
        // Storing an explicit default can change inputsHash while leaving the source unchanged.
        applyEvaluatedMeshes(scene, composed, node, stamp.outputDigest, result.meshes);
      }
    } catch (error) {
      result = { status: 'failed', message: errorMessage(error) };
    }
    if (result.status !== 'ok') {
      onParamDiagnostic?.({ path, ...result });
    }
  }
  return scene;
}

/** Check baked stamps synchronously. Only an injected evaluator can suspend finalize. */
export function evaluateOccurrences(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  options: IfcxParseOptions,
) {
  const stale = staleOccurrences(composed, pathToId, options);
  const { evaluator, onParamDiagnostic } = options;
  if (evaluator) return evaluateStale(stale, composed, evaluator, onParamDiagnostic);
  for (const { node } of stale) {
    onParamDiagnostic?.({ path: node.path, status: 'stale', message: 'Parametric inputs have changed since the stored bake' });
  }
  return undefined;
}
