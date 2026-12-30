/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxParseOptions } from '../parse-result.js';
import { ATTR, type ComposedNode } from '../types.js';
import type { EvaluatedScene, EvaluationFile, EvaluationResult, Evaluator } from './evaluator.js';
import { BAKE_PROFILE, digestOfProfile, effectiveProfile as projectSelection, evaluationProfile, listsRepresentations } from './bake-profile.js';
import { generatedUseMembers } from './generated-use.js';
import { checkBakedNodes, hasBakedChildren, matchesStoredOutputs } from './baked-nodes.js';
import { carrier, compareStamp, matchesProfile, ownKeys, type BakeProfile } from './carrier.js';
import { CarrierError, hashInputs, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';
import { checkDerivedRecord, checkPorts, RECORD_LANGUAGE, type DerivedFault } from './derived-record.js';
import { evaluationNodes } from './evaluation-nodes.js';
import { applyEvaluatedMeshes, matchesRecordedOutputs, readEvaluationResult } from './evaluated-meshes.js';
import { typeNodes } from './type-node.js';
import { embeddedDefinitionReader, type EmbeddedDefinition, type EmbeddedDefinitionReader } from './embedded-definitions.js';

const DEFAULT_PROFILE = ['Body'];
const DIGEST = /^sha256-[0-9a-f]{64}$/;

/** Codes of a check that could not finish, so nothing is known to be wrong. */
const UNFINISHED = new Set(['unverified', 'limitMesh']);

type Profile = 'Body' | 'Clearance' | 'invalid';
function projectProfile(value: unknown): [Profile, string[]] {
  const names = listsRepresentations(value) ? paramRecord(value)?.representations : DEFAULT_PROFILE;
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) return ['invalid', []];
  return [names.includes('Clearance') ? 'Clearance' : 'Body', names];
}

export function projectContext(composed: ReadonlyMap<string, ComposedNode>) {
  const profiles = new Map<ComposedNode, Map<Profile, string[] | null>>();
  const projects: ComposedNode[] = [];
  for (const node of composed.values()) {
    if (paramRecord(node.attributes.get(ATTR.CLASS))?.code !== 'IfcProject') continue;
    projects.push(node);
  }
  // Keep the authored request to detect ambiguous placements. When projects share a node,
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
    const [kind, names] = projectProfile(project.attributes.get(BAKE_PROFILE));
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
  return profiles;
}

export function bakeDefinition(doc: EmbeddedDefinition) {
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
  const ports = Object.hasOwn(paramRecord(doc.interface) ?? {}, 'ports');
  return { doc, clearance, requiresClearance, requiredEnvelopes, ports };
}

/** What the bake of one occurrence may and must hold, from the profiles of the projects that place it. */
export function effectiveProfile(
  definition: ReturnType<typeof bakeDefinition>,
  requested: ReadonlyMap<Profile, string[] | null> | undefined,
  path: string,
) {
  // A project's requested Clearance does not require an envelope on a handle.
  if (requested?.has('invalid')) throw new Error('Invalid ifcx-param 1.0 bake profile');
  if (definition.clearance && requested?.has('Body') && requested.has('Clearance')) {
    throw new CarrierError('profileConflict', path);
  }
  const clearance = requested?.size === 1 && requested.has('Clearance');
  // A profile requests evaluation. Conditional geometry can emit no
  // records, so the stored child names need not cover every identifier.
  const authored = requested?.get(clearance ? 'Clearance' : 'Body');
  const request = { representations: authored ?? DEFAULT_PROFILE };
  const selected = projectSelection(definition.doc, request);
  const effective: BakeProfile = {
    digest: digestOfProfile(selected),
    allowed: selected.representations,
    required: clearance && definition.requiresClearance ? ['Clearance'] : [],
    requiredEnvelopes: clearance ? definition.requiredEnvelopes : [],
  };
  return {
    effective,
    bakeProfileDigest: effective.digest,
    profile: evaluationProfile(definition.doc, request, selected),
    /** The projects ask for different profiles, or for the same outputs in different words. */
    ambiguous: requested !== undefined && (requested.size > 1 || authored === null),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function* staleOccurrences(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  { onParamDiagnostic, evaluator }: IfcxParseOptions,
  getDefinition: EmbeddedDefinitionReader,
) {
  const bakes = checkBakedNodes(composed);
  // Validate ownership even for classless types whose baked children were
  // already checked through an occurrence and thus omitted from bakes.
  for (const path of typeNodes(composed).keys()) {
    const node = composed.get(path);
    if (!node || (!ownKeys(node).has(PARAM_DERIVED) && !hasBakedChildren(node))) continue;
    const error = bakes.get(node)?.error;
    onParamDiagnostic?.(error?.code === 'outputDigest'
      ? { path, status: 'invalid', code: error.code, message: error.message }
      : { path, status: 'invalid', message: 'A type node cannot carry a derived record or baked geometry' });
    bakes.delete(node);
  }
  if (bakes.size === 0) return;
  const profiles = projectContext(composed);
  const definitions = new Map<string, ReturnType<typeof bakeDefinition>>();
  for (const [node, bake] of bakes) {
    const path = node.path;
    const expressId = pathToId.get(path);
    const recorded = node.attributes.has(PARAM_DERIVED);
    const invalid = (error: unknown) => {
      const code = error instanceof CarrierError ? error.code : undefined;
      onParamDiagnostic?.({ path, status: code && UNFINISHED.has(code) ? 'unverified' : 'invalid',
        message: errorMessage(error), ...(code ? { code } : {}),
        ...(error instanceof CarrierError && error.edge !== undefined ? { node: error.key } : {}) });
    };
    const stamp = paramRecord(node.attributes.get(PARAM_DERIVED));
    const fault = ({ code, pointer }: DerivedFault, message: string) =>
      onParamDiagnostic?.({ path, status: 'invalid', code, pointer, message: `${message} at ${pointer}` });
    // The stored ports stand beside the stored geometry: a fault in them changes nothing about its status.
    if (expressId !== undefined && stamp && (stamp.language === undefined || stamp.language === RECORD_LANGUAGE)) {
      const ports = checkPorts(stamp);
      if (ports) fault(ports, 'The stored ports cannot be used: invalid derived record');
    }
    // A known mismatch comes first: whatever else is wrong, this geometry is not what its stamps say.
    // A classless node has no express id, but a tampered bake still has to be reported.
    if (bake.error?.code === 'outputDigest') {
      invalid(bake.error);
      continue;
    }
    if (recorded && expressId === undefined) continue;
    if (!recorded || expressId === undefined) {
      if (node.attributes.has(PARAM_REF)) invalid(new Error('Baked parametric geometry has no derived record'));
      else if (bake.error) invalid(bake.error);
      continue;
    }
    // A null opinion can remove the inherited pin. Validate ownership even if the stamp also lacks a hash.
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
    // A record without a language is checked as far as this reader uses it.
    const malformed = stamp?.language === RECORD_LANGUAGE ? checkDerivedRecord(stamp) : undefined;
    if (malformed) {
      fault(malformed, 'Invalid derived record');
      continue;
    }
    const embedded = getDefinition(pin.digest);
    if (embedded === undefined) {
      onParamDiagnostic?.({ path, status: 'unresolved', message: 'Pinned parametric definition is unavailable',
        // The stored bake is all there is to show, so say if it could not be checked.
        ...(bake.error ? { code: bake.error.code } : {}) });
      continue;
    }

    let projection: ReturnType<typeof hashInputs>;
    let effective: BakeProfile;
    let profileChanged = false;
    let profile = DEFAULT_PROFILE;
    try {
      const { document } = embedded;
      if (document instanceof Error) throw document;
      if (`${document.id}@${document.version}` !== pin.definition) {
        throw new Error('Embedded parametric definition does not match the pinned id and version');
      }
      let definition = definitions.get(pin.digest);
      if (!definition) {
        definition = bakeDefinition(document);
        definitions.set(pin.digest, definition);
      }
      projection = hashInputs(projected.attributes, document, projected.typedOwn);
      if (!stamp) throw new CarrierError('invalidStamp', path);
      const requested = effectiveProfile(definition, profiles.get(node), path);
      ({ effective, profile } = requested);
      if (bake.error) throw bake.error;
      const { stale: reason, unverified } = compareStamp(stamp, pin.digest, document.tables, effective, bake.emptyOutput);
      // A record has ports exactly when its definition declares some.
      const otherPorts = definition.ports !== Object.hasOwn(stamp, 'ports');
      profileChanged = reason === 'profile';
      if (requested.ambiguous && (profileChanged || projection.inputsHash !== stamp.inputsHash)) {
        throw new CarrierError('profileConflict', path);
      }
      // Missing freshness evidence cannot excuse a malformed carrier or bake.
      // A known profile change still requires a refresh, independent of the hash.
      if (!reason && typeof stamp.inputsHash !== 'string') {
        onParamDiagnostic?.({ path, status: 'unverified', code: 'unverified', message: 'Missing input hash' });
        continue;
      }
      if (reason === 'dependencies' || (profileChanged && !evaluator)) {
        onParamDiagnostic?.({ path, status: 'stale', code: reason, message: 'Stored bake no longer matches ' + reason });
        continue;
      }
      if (!profileChanged && projection.inputsHash === stamp.inputsHash) {
        // Matching stamps do not show that the geometry follows from the inputs. Only an
        // evaluation makes an occurrence current.
        onParamDiagnostic?.(unverified
          ? { path, status: 'unverified', code: 'unverified', message: 'Stored bake could not be verified' }
          : otherPorts
          ? { path, status: 'unverified', code: 'unverified', pointer: '/ports',
              message: 'The ports of the derived record do not fit its definition' }
          : { path, status: 'unverified', message: 'Stored bake matches its stamps and was not evaluated' });
        continue;
      }
      if (projected.unsupported) {
        onParamDiagnostic?.({ path, status: 'stale', code: 'unverified',
          message: 'Parametric inputs have changed, and an inherited input cannot be evaluated' });
        continue;
      }
    } catch (error) {
      invalid(error);
      continue;
    }
    yield {
      node, expressId, stamp, definitionJson: embedded.json, profileChanged, definitionDigest: pin.digest,
      values: projection.values, profile, effective,
    };
  }
}

type StaleOccurrence = ReturnType<typeof staleOccurrences> extends Iterable<infer T> ? T : never;

async function evaluateStale(
  stale: ReturnType<typeof staleOccurrences>,
  composed: Map<string, ComposedNode>,
  evaluator: Evaluator,
  onParamDiagnostic: IfcxParseOptions['onParamDiagnostic'],
  getDefinition: EmbeddedDefinitionReader,
) {
  const scene: EvaluatedScene = { edges: new Map(), meshes: new Map() };
  // The per-file limits stop at one occurrence, so the order is fixed. `<` compares UTF-16 code units.
  const occurrences = [...stale].sort((a, b) => (a.node.path < b.node.path ? -1 : 1));
  if (!occurrences.length) return scene;
  const file = getDefinition.file();
  try {
    await evaluateInto(scene, occurrences, file, composed, evaluator, onParamDiagnostic);
  } finally {
    evaluator.release?.(file);
  }
  return scene;
}

/** Both a stale bake and an interactive preview must account for the whole requested output. */
export function matchesEvaluationProfile(
  result: Extract<EvaluationResult, { status: 'ok' }>, effective: BakeProfile, profileChanged: boolean,
): boolean {
  if (result.bakeProfileDigest !== undefined && result.bakeProfileDigest !== effective.digest) return false;
  // Older evaluators signal an empty result with meshes alone. Without representation
  // records a nonempty result must include Body, even when clearance is also requested.
  const emptyWithoutRecords = !profileChanged && result.meshes.length === 0
    && result.records.representations === undefined && result.records.envelopes === undefined;
  const expected = result.records.representations === undefined && !emptyWithoutRecords
    ? { ...effective, required: ['Body', ...effective.required] } : effective;
  const names = result.meshes.map(m => m.name);
  return matchesProfile(names, expected) && matchesRecordedOutputs(names, result.records);
}

async function evaluateInto(
  scene: EvaluatedScene,
  occurrences: Iterable<StaleOccurrence>,
  file: EvaluationFile,
  composed: Map<string, ComposedNode>,
  evaluator: Evaluator,
  onParamDiagnostic: IfcxParseOptions['onParamDiagnostic'],
) {
  let generated: Set<string> | undefined;
  for (const { node, expressId, stamp, definitionJson, definitionDigest, values, profile, effective, profileChanged } of occurrences) {
    const path = node.path;
    generated ??= generatedUseMembers(composed);
    if (generated.has(path)) {
      onParamDiagnostic?.({ path, status: 'pending', message: 'Shared use evaluation requires the whole instance group' });
      continue;
    }
    let result: EvaluationResult;
    try {
      result = readEvaluationResult(await evaluator.evaluate({
        file,
        nodesJson: evaluationNodes(node, composed),
        definitionJson,
        definitionDigest,
        valuesJson: jcsCanonicalString(values),
        profile: [...profile],
        occurrence: { expressId, node, scene: composed },
      }));
      // An explicit default can change inputsHash without changing sourceHash.
      if (result.status === 'ok' && result.bakeProfileDigest !== undefined && result.bakeProfileDigest !== effective.digest) {
        result = { status: 'failed', code: 'profile', message: 'The evaluator used a different bake profile' };
      } else if (result.status === 'ok' && (profileChanged || result.sourceHash !== stamp.sourceHash)) {
        if (matchesEvaluationProfile(result, effective, profileChanged)) {
          applyEvaluatedMeshes(scene, composed, node, stamp.outputDigest, result.meshes);
        } else {
          result = { status: 'failed', code: 'profile', message: 'Evaluated outputs do not match the effective bake profile' };
        }
      } else if (result.status === 'ok' && !matchesStoredOutputs(node, stamp.outputDigest, result.meshes)) {
        // The stamps say nothing has to be rebaked, so the stored geometry stays. It is not `current`, and
        // not `stale` or `invalid` either: a boolean's mesh may differ between two correct kernels.
        onParamDiagnostic?.({ path, status: 'unverified', code: 'outputDigest',
          message: 'Evaluated geometry differs from the stored bake' });
      }
    } catch (error) {
      result = { status: 'failed', message: errorMessage(error) };
    }
    if (result.status !== 'ok') {
      onParamDiagnostic?.({ path, ...result });
    }
  }
}

/** Check baked stamps synchronously. Only an injected evaluator can suspend finalize. */
export function evaluateOccurrences(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  options: IfcxParseOptions,
  getDefinition = embeddedDefinitionReader(composed),
) {
  const stale = staleOccurrences(composed, pathToId, options, getDefinition);
  const { evaluator, onParamDiagnostic } = options;
  if (evaluator) return evaluateStale(stale, composed, evaluator, onParamDiagnostic, getDefinition);
  for (const { node } of stale) {
    onParamDiagnostic?.({ path: node.path, status: 'stale', message: 'Parametric inputs have changed since the stored bake' });
  }
  return undefined;
}
