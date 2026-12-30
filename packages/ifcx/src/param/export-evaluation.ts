/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The evaluated part of an export scene: solids beside the stored triangles, and the instances whose stored geometry
 * was made from other inputs than the evaluator reads.
 */

import type { ComposedNode } from '../types.js';
import { checkDerivedRecord } from './derived-record.js';
import { documentClosureReader } from './document-closure.js';
import { readInstance, type DefinitionEvaluator, type DefinitionResult, type EvaluatedInstance } from './definition-evaluator.js';
import type { EmbeddedDefinitionReader } from './embedded-definitions.js';
import { parseBakedName } from './export-meshes.js';
import type { ExportElement, ExportIssue, ExportMesh, ExportSolid } from './export-scene-types.js';
import { hashInputs, isKnownRelease, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';
import { readRecord } from './procedural-records.js';

const BAKE_PROFILE = 'ifcxparam::bakeProfile';
const MESH_NAME = /^mesh:([0-9a-f]{64})$/;

/** An element, and what it was read from. */
export interface ExportInstance {
  element: ExportElement;
  node: ComposedNode;
  inputs: ReadonlyMap<string, unknown>;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The records by the name of the stored mesh they make (spec/hashes-records.md, Material partition). */
function recordsByMesh({ records }: EvaluatedInstance): Map<string, unknown[]> {
  const byMesh = new Map<string, unknown[]>();
  for (const [key, list] of Object.entries(paramRecord(records.representations) ?? {})) {
    if (!Array.isArray(list)) continue;
    const parts = new Map<unknown, unknown[]>();
    for (const record of list) {
      const part = paramRecord(record)?.part;
      const group = parts.get(part);
      if (group) group.push(record);
      else parts.set(part, [record]);
    }
    for (const [part, ofPart] of parts) byMesh.set(parts.size === 1 ? key : `${key}.${String(part)}`, ofPart);
  }
  for (const [id, record] of Object.entries(paramRecord(records.envelopes) ?? {})) byMesh.set(`Clearance.${id}`, [record]);
  return byMesh;
}

/** The solids of a stored mesh, or why it has to be written as its triangles. */
function solidsOf(mesh: ExportMesh, records: readonly unknown[] | undefined): readonly ExportSolid[] | string {
  const shapes = records?.map(readRecord).filter(shape => shape !== undefined);
  if (!records || !shapes?.length || shapes.length !== records.length) return `the evaluation has no record of ${mesh.name} that can be read`;
  if (mesh.key !== mesh.path) return `the file moves ${mesh.name} within the element`;
  const without = shapes.filter(({ solid }) => !solid);
  return without.length ? without.map(({ op, path }) => `${op} at ${path}`).join(', ') : shapes.flatMap(({ solid }) => solid ?? []);
}

/**
 * Add the solids to the meshes of each representation in which everything is one. The Reference View has a type for
 * solids and one for triangles, and none for both (Body Geometry General).
 */
function addSolids(meshes: readonly ExportMesh[], byMesh: ReadonlyMap<string, readonly unknown[]>, report: (message: string) => void): void {
  const representations = new Map<string, ExportMesh[]>();
  for (const mesh of meshes) {
    const { identifier, view } = parseBakedName(mesh.name) ?? {};
    const name = view === undefined ? identifier ?? mesh.name : `${identifier}@${view}`;
    const group = representations.get(name);
    if (group) group.push(mesh);
    else representations.set(name, [mesh]);
  }
  for (const [name, ofShape] of representations) {
    const found = ofShape.map(mesh => solidsOf(mesh, byMesh.get(mesh.name)));
    const reasons = found.filter(solids => typeof solids === 'string');
    if (reasons.length) report(`${name} is written as a mesh, as a whole, with the triangles that the file stores: ${reasons.join(', ')}`);
    else for (const [i, solids] of found.entries()) if (typeof solids !== 'string') ofShape[i].solids = solids;
  }
}

/**
 * Evaluate the instances and add the solids to their meshes. The rest of the scene stays as it is, so that an export
 * with an evaluator and one without differ in their geometry alone, and in the instances that turn out to be stale.
 *
 * @param instances hosts before what they host.
 */
export async function evaluateInstances(
  instances: readonly ExportInstance[], project: ComposedNode, getDefinition: EmbeddedDefinitionReader,
  evaluator: DefinitionEvaluator, issues: ExportIssue[],
): Promise<void> {
  const named = paramRecord(project.attributes.get(BAKE_PROFILE))?.representations;
  const representations = Array.isArray(named) && named.every(name => typeof name === 'string') ? named : ['Body'];
  const suppliedMeshes = new Map([...project.children].flatMap(([name, { attributes }]) => {
    const mesh = attributes.get('ifcxparam::mesh');
    const hex = MESH_NAME.exec(name)?.[1];
    return hex !== undefined && typeof mesh === 'string' ? [[`sha256-${hex}`, mesh] as const] : [];
  }));
  const closureOf = documentClosureReader(getDefinition, suppliedMeshes);
  const results = new Map<string, DefinitionResult>();
  const evaluated = new Map<ExportElement, EvaluatedInstance>();

  async function evaluate({ element, node, inputs }: ExportInstance): Promise<DefinitionResult> {
    const { host, generated, name } = element;
    const stamp = paramRecord(node.attributes.get(PARAM_DERIVED));
    if (!isKnownRelease(stamp?.language)) return { status: 'failed', message: 'Unknown derived record language' };
    const malformed = stamp && checkDerivedRecord(stamp);
    if (malformed) return { status: 'failed', message: `Invalid derived record at ${malformed.pointer}` };
    if (generated && host) {
      // Its host makes it, with values that it gets from there.
      const parent = evaluated.get(host);
      if (!parent) return { status: 'failed', message: `${host.path}, which makes it, is not evaluated` };
      const child = readInstance(parent.sharedChildren[name.replaceAll('~', '/')]);
      return child ? { status: 'ok', ...child } : { status: 'failed', message: `the evaluation of ${host.path} has no ${name}` };
    }
    const pin = paramRecord(node.attributes.get(PARAM_REF));
    const digest = pin?.digest;
    const embedded = typeof digest === 'string' ? getDefinition(digest) : undefined;
    if (typeof digest !== 'string' || !embedded) return { status: 'failed', message: 'the file does not hold the definition' };
    const { json, document } = embedded;
    if (document instanceof Error) return { status: 'failed', message: document.message };
    if (!isKnownRelease(document.language)) return { status: 'failed', message: 'Unknown definition language' };
    if (pin?.definition !== `${document.id}@${document.version}`) {
      return { status: 'failed', message: 'The embedded definition does not match the pinned id and version' };
    }
    const { values } = hashInputs(inputs, document);
    const { uses, packages, meshes } = paramRecord(stamp?.dependencies) ?? {};
    const handedness = paramRecord(stamp?.context)?.handedness === 'mirrored' ? 'mirrored' : 'normal';
    const read = [values, uses ?? null, packages ?? null, meshes ?? null];
    const key = jcsCanonicalString([digest, handedness, ...read]);
    let result = results.get(key);
    if (!result) {
      const { missing, ...found } = closureOf(digest, read);
      result = await evaluator.evaluate({ definitionJson: json, definitionDigest: digest, values, representations, handedness, ...found });
      if (result.status !== 'ok' && missing.length) {
        result = { status: 'failed', message: `the file does not hold ${missing.join(', ')} (${result.message})` };
      }
      results.set(key, result);
    }
    return result;
  }

  const dropped = new Set<ExportElement>();
  for (const instance of instances) {
    const { element, node } = instance;
    if (element.fault || (element.host && dropped.has(element.host))) dropped.add(element);
    if (dropped.has(element) || !node.attributes.has(PARAM_REF)) continue;
    let result: DefinitionResult;
    try {
      result = await evaluate(instance);
    } catch (error) {
      result = { status: 'failed', message: errorMessage(error) };
    }
    const report = (message: string): void => { issues.push({ path: element.path, code: 'storedGeometry', message, effect: 'notice' }); };
    if (result.status !== 'ok') {
      report(`Not evaluated${element.meshes.length ? ', so its geometry keeps the triangles that the file stores' : ''}: ${result.message}`);
      continue;
    }
    if (result.sourceHash !== paramRecord(node.attributes.get(PARAM_DERIVED))?.sourceHash) {
      element.fault = { code: 'instanceStatus', message: 'Its evaluation has another sourceHash than its record, so the stored geometry was made from something else' };
      dropped.add(element);
      continue;
    }
    evaluated.set(element, result);
    addSolids(element.meshes, recordsByMesh(result), report);
  }
}
