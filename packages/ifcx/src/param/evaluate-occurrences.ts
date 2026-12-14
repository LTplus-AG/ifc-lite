/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxParseOptions } from '../parse-result.js';
import { ATTR, type ComposedNode } from '../types.js';
import type { EvaluatedScene, EvaluationResult, Evaluator } from './evaluator.js';
import { generatedUseMembers } from './generated-use.js';
import { bakeVerifier, carrier, matchesProfile, type BakeProfile } from './carrier.js';
import { CarrierError, hashInputs, PARAM_REF, paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';
import { applyEvaluatedMeshes, matchesRecordedOutputs, readEvaluationResult } from './evaluated-meshes.js';

const DERIVED = 'ifcxparam::derived';
const DEFINITION = 'ifcxparam::definition';
const PROFILE = 'ifcxparam::bakeProfile';
const DEFAULT_PROFILE = ['Body'];
const DOCUMENT_NAME = /^definition:([0-9a-f]{64})$/;
const DIGEST = /^sha256-[0-9a-f]{64}$/;

type Profile = 'Body' | 'Clearance' | 'invalid';
const WITH_CLEARANCE = ['Body', 'Clearance'];
function projectProfile(value: unknown): [Profile, string[]] {
  const names = value === undefined ? DEFAULT_PROFILE : paramRecord(value)?.representations;
  if (!Array.isArray(names) || !names.every(name => name === 'Body' || name === 'Clearance')) return ['invalid', []];
  return [names.includes('Clearance') ? 'Clearance' : 'Body', names];
}

function projectContext(composed: ReadonlyMap<string, ComposedNode>) {
  const documents = new Map<string, string>();
  const profiles = new Map<ComposedNode, Map<Profile, string[] | null>>();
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
  // Keep the authored request for dispatch. When projects share a node,
  // propagate at most one original and one merged request per profile kind.
  const roots = new Set(projects);
  const queue: [ComposedNode, Profile, string[] | null][] = [];
  function add(node: ComposedNode, kind: Profile, names: string[] | null) {
    const seen = profiles.get(node) ?? new Map<Profile, string[] | null>();
    const prior = seen.get(kind);
    if (prior === null || prior === names) return;
    const next = prior === undefined ? names : null;
    profiles.set(node, seen.set(kind, next));
    queue.push([node, kind, next]);
  }
  const requests = new Map<string, string[]>();
  for (const project of projects) {
    const [kind, names] = projectProfile(project.attributes.get(PROFILE));
    const key = JSON.stringify(names);
    const request = requests.get(key) ?? names;
    requests.set(key, request);
    add(project, kind, request);
  }
  for (const [node, kind, names] of queue) {
    for (const child of node.children.values()) {
      if (!roots.has(child)) add(child, kind, names);
    }
  }
  return { documents, profiles };
}

function readDefinition(json: string) {
  const value: unknown = JSON.parse(json);
  const doc = paramRecord(value);
  const inputs = doc?.inputs === undefined ? {} : paramRecord(doc.inputs);
  if (typeof doc?.id !== 'string' || typeof doc.version !== 'string' || inputs === undefined
      || jcsCanonicalString(value) !== json) {
    throw new Error('Invalid embedded parametric definition');
  }
  const envelopes = paramRecord(doc.interface)?.envelopes;
  const named = paramRecord(envelopes) ?? {};
  const volumes = Array.isArray(envelopes) ? envelopes : Object.values(named);
  const requiredEnvelopes = Object.entries(named)
    .filter(([, volume]) => paramRecord(volume)?.when === undefined)
    .map(([id]) => 'Clearance.' + id);
  const entries = Array.isArray(doc.representations)
    ? doc.representations.filter(r => paramRecord(r)?.identifier === 'Clearance') : [];
  const clearance = volumes.length > 0 || entries.length > 0;
  const requiresClearance = [...volumes, ...entries].some(r => paramRecord(r)?.when === undefined);
  return { id: doc.id, version: doc.version, inputs, clearance, requiresClearance, requiredEnvelopes };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function* staleOccurrences(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  { onParamDiagnostic, evaluator }: IfcxParseOptions,
) {
  const stamped = [];
  for (const node of composed.values()) {
    const expressId = pathToId.get(node.path);
    const stamp = paramRecord(node.attributes.get(DERIVED));
    // A null opinion can remove the inherited pin. Validate ownership even if the stamp also lacks a hash.
    if (expressId !== undefined && node.attributes.has(DERIVED)) {
      stamped.push({ node, expressId, stamp });
    }
  }
  if (stamped.length === 0) return;

  const { documents, profiles } = projectContext(composed);
  const verify = bakeVerifier(composed);
  const definitions = new Map<string, ReturnType<typeof readDefinition>>();
  for (const { node, expressId, stamp } of stamped) {
    const path = node.path;
    const invalid = (error: unknown) => {
      const code = error instanceof CarrierError ? error.code : undefined;
      onParamDiagnostic?.({ path, status: code === 'unverified' ? 'pending' : 'invalid',
        message: errorMessage(error), ...(code ? { code } : {}) });
    };
    let projected: ReturnType<typeof carrier>;
    try {
      projected = carrier(node, composed);
    } catch (error) {
      invalid(error);
      continue;
    }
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
    let effective: BakeProfile;
    let profileChanged = false;
    let profile = DEFAULT_PROFILE;
    try {
      let definition = definitions.get(pin.digest);
      if (!definition) {
        definition = readDefinition(definitionJson);
        definitions.set(pin.digest, definition);
      }
      if (`${definition.id}@${definition.version}` !== pin.definition) {
        throw new Error('Embedded parametric definition does not match the pinned id and version');
      }
      projection = hashInputs(projected.attributes, definition, projected.typedOwn);
      if (!stamp) throw new CarrierError('invalidStamp', path);
      // A project's requested Clearance does not require an envelope on a handle.
      const requested = profiles.get(node);
      if (requested?.has('invalid')) throw new Error('Invalid ifcx-param 1.0 bake profile');
      if (definition.clearance && requested?.has('Body') && requested.has('Clearance')) {
        throw new CarrierError('profileConflict', path);
      }
      const clearance = requested?.size === 1 && requested.has('Clearance');
      // A profile requests evaluation. Conditional geometry can emit no
      // records, so the stored child names need not cover every identifier.
      effective = {
        allowed: clearance && definition.clearance ? WITH_CLEARANCE : DEFAULT_PROFILE,
        required: clearance && definition.requiresClearance ? ['Clearance'] : [],
        requiredEnvelopes: clearance ? definition.requiredEnvelopes : [],
      };
      const authored = requested?.get(clearance ? 'Clearance' : 'Body');
      const ambiguous = requested && (requested.size > 1 || authored === null);
      profile = authored ?? DEFAULT_PROFILE;
      const { stale: reason, unverified } = verify(node, stamp, pin.digest, effective);
      profileChanged = reason === 'profile';
      if (ambiguous && (profileChanged || projection.inputsHash !== stamp.inputsHash)) {
        throw new CarrierError('profileConflict', path);
      }
      if (projected.unsupported && (projection.inputsHash !== stamp.inputsHash || profileChanged)) {
        throw new CarrierError('unverified', path);
      }
      // Missing freshness evidence cannot excuse a malformed carrier or bake.
      // A known profile change still requires a refresh, independent of the hash.
      if (!reason && typeof stamp.inputsHash !== 'string') {
        onParamDiagnostic?.({ path, status: 'pending', code: 'unverified', message: 'Missing input hash' });
        continue;
      }
      if (unverified && (projection.inputsHash === stamp.inputsHash || stamp.language !== undefined)) {
        onParamDiagnostic?.({ path, status: 'pending', code: 'unverified', message: 'Stored bake could not be verified' });
      }
      if (reason === 'dependencies' || (profileChanged && !evaluator)) {
        onParamDiagnostic?.({ path, status: 'stale', code: reason, message: 'Stored bake no longer matches ' + reason });
        continue;
      }
    } catch (error) {
      invalid(error);
      continue;
    }
    if (profileChanged || projection.inputsHash !== stamp.inputsHash) {
      yield {
        node, expressId, stamp, definitionJson, profileChanged, definitionDigest: pin.digest,
        values: projection.values, profile, effective,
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
  for (const { node, expressId, stamp, definitionJson, definitionDigest, values, profile, effective, profileChanged } of stale) {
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
        profile: [...profile],
        occurrence: { expressId, node, scene: composed },
      }));
      // An explicit default can change inputsHash without changing sourceHash.
      if (result.status === 'ok' && (profileChanged || result.sourceHash !== stamp.sourceHash)) {
        // The evaluator's record format is independent of the stored stamp
        // language. Older evaluators signal an empty result with meshes alone.
        const emptyWithoutRecords = !profileChanged && result.meshes.length === 0
          && result.records.representations === undefined && result.records.envelopes === undefined;
        // Without representation records, require Body for a nonempty result.
        // Clearance remains subject to the definition's own conditions.
        const expected = result.records.representations === undefined && !emptyWithoutRecords
          ? { ...effective, required: ['Body', ...effective.required] } : effective;
        const names = result.meshes.map(m => m.name);
        if (matchesProfile(names, expected) && matchesRecordedOutputs(names, result.records)) {
          applyEvaluatedMeshes(scene, composed, node, stamp.outputDigest, result.meshes);
        } else {
          result = { status: 'failed', code: 'profile', message: 'Evaluated outputs do not match the effective bake profile' };
        }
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
