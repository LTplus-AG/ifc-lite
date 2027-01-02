/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Evaluates one parametric occurrence of a draft and writes what an evaluated instance holds: its baked children, its
 * derived record, and the attributes and properties that follow from its values.
 */

import type { ComposedNode, IfcxNode } from '../../types.js';
import { checkOutputEdges } from '../baked-nodes.js';
import { carrier, matchesProfile } from '../carrier.js';
import { bakeDefinition } from '../bake-profile.js';
import { effectiveProfile, projectContext } from '../evaluate-occurrences.js';
import { matchesRecordedOutputs, readEvaluationResult } from '../evaluated-meshes.js';
import { embeddedDefinitionReader } from '../embedded-definitions.js';
import { evaluationNodes } from '../evaluation-nodes.js';
import type { EvaluationFile, Evaluator } from '../evaluator.js';
import { CarrierError, hashInputs, PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from '../inputs-hash.js';
import { jcsCanonicalString } from '../jcs.js';
import { typePathOf } from '../type-node.js';
import { ParamWriteError } from './errors.js';
import { ifcAttributes, writableDefinition, type WritableDefinition } from './definition.js';
import type { DraftScene } from './draft-scene.js';
import { bakedNode, derivedRecord, recordedMaterials } from './nodes.js';

/** What the values of an instance evaluate to, without its geometry. */
export type ParamValues =
  | { status: 'ok'; sourceHash: string; properties: Readonly<Record<string, unknown>>; derived: Readonly<Record<string, unknown>>; ports?: Readonly<Record<string, unknown>> }
  | ParamFailure;

export interface ParamFailure { status: 'failed' | 'pending'; message: string; code?: string }

export interface ValuesRequest {
  /** Canonical definition. */
  definition: string;
  /** Every document and mesh of the file, for what the definition pins. */
  file: EvaluationFile;
  /** Stored values by input id. */
  values: Readonly<Record<string, unknown>>;
  profile: readonly string[];
}

/** The evaluators of a writer. Both have to be of one release of ifcx-param. */
export interface ParamWriterHost {
  /** The geometry of an occurrence. */
  evaluator: Evaluator;
  /** Its properties, ports and derived values. */
  values(request: ValuesRequest): Promise<ParamValues>;
  /** Checks a definition and gives its canonical form. Needed to place one the file does not have. */
  canonical?(definition: unknown, file: EvaluationFile): Promise<{ status: 'ok'; json: string } | ParamFailure>;
  /** `<name>@<semver>`, as the derived records name it. */
  id: string;
}

/** The documents of the draft, and the definitions of it that were read. */
export class DraftDocuments {
  private readonly read = new Map<string, WritableDefinition>();
  /** One object as long as the documents stay the same: the limits of an evaluator are per file. */
  private current?: EvaluationFile;

  constructor(private readonly supplied: ParamWriterHost | undefined, readonly check: () => void) {}

  get host(): ParamWriterHost {
    if (!this.supplied) throw new ParamWriteError('This edit requires a parametric evaluator', 'unsupported');
    return this.supplied;
  }

  /** Refuse a superseded completion, including a late failure. Do not start the next evaluator. */
  async run<T>(evaluate: (host: ParamWriterHost) => Promise<T>): Promise<T> {
    this.check();
    try {
      return await evaluate(this.host);
    } finally {
      this.check();
    }
  }

  /** The definition a composed node pins, with its canonical text. */
  of(node: ComposedNode, composed: ReadonlyMap<string, ComposedNode>) {
    const pin = paramRecord(node.attributes.get(PARAM_REF));
    if (typeof pin?.definition !== 'string' || typeof pin.digest !== 'string') throw new ParamWriteError(`${node.path} is not a parametric object`, 'notParametric');
    const reader = embeddedDefinitionReader(composed);
    const embedded = reader(pin.digest);
    if (!embedded) throw new ParamWriteError(`The file does not contain the definition ${pin.definition}`, 'unresolved');
    const file = reader.file();
    if (embedded.document instanceof Error) throw new ParamWriteError(embedded.document.message, 'unresolved');
    if (!this.current || jcsCanonicalString(file) !== jcsCanonicalString(this.current)) {
      this.release();
      this.current = file;
    }
    let definition = this.read.get(pin.digest);
    if (!definition) this.read.set(pin.digest, definition = writableDefinition(embedded.json));
    if (definition.name !== pin.definition) throw new ParamWriteError(`${node.path} pins ${pin.definition}, and the document is ${definition.name}`, 'unresolved');
    return { pin: { definition: pin.definition, digest: pin.digest }, definition, json: embedded.json, embedded: embedded.document, file: this.current };
  }

  release(): void {
    const file = this.current;
    this.current = undefined;
    if (file) this.supplied?.evaluator.release?.(file);
  }
}

export function failure(path: string, { status, message, code }: ParamFailure): ParamWriteError {
  return new ParamWriteError(`${path} ${status === 'pending' ? 'could not be evaluated within the limits' : 'cannot be evaluated'}: ${message}`, code ?? status);
}

/** A catalog can also name a package. Only tables of the pinned definition stamp the bake. */
function tableDependencies(tables: Record<string, unknown> | undefined): Record<string, string> {
  const entries: [string, string][] = [];
  for (const [name, entry] of Object.entries(tables ?? {})) {
    const table = paramRecord(entry);
    if (!table || !Object.hasOwn(table, 'package')) continue;
    if (typeof table.package !== 'string' || !table.package || typeof table.digest !== 'string' || !/^sha256-[0-9a-f]{64}$/.test(table.digest)) {
      throw new ParamWriteError(`Invalid package pin for table ${name}`, 'unresolved');
    }
    entries.push([name, table.digest]);
  }
  return Object.fromEntries(entries);
}

// A marker alone cannot prove that an existing node still has the evaluated geometry.
function sameBake(scene: DraftScene, baked: IfcxNode): boolean {
  const existing = scene.authored(baked.path);
  return !!existing && jcsCanonicalString(existing.attributes) === jcsCanonicalString(baked.attributes)
    && jcsCanonicalString(existing.inherits) === jcsCanonicalString(baked.inherits ?? {});
}

/** Bakes the occurrence at `path` as its values now stand in the draft. */
export async function bakeOccurrence(scene: DraftScene, path: string, documents: DraftDocuments): Promise<{ definition: WritableDefinition; properties: Readonly<Record<string, unknown>> }> {
  const composed = scene.compose();
  const node = composed.get(path)!;
  const { pin, definition, json, embedded, file } = documents.of(node, composed);
  const packages = tableDependencies(embedded.tables);
  const { attributes, typedOwn, unsupported } = carrier(node, composed);
  if (unsupported) throw new CarrierError('unverified', path);
  const { inputsHash, values } = hashInputs(attributes, embedded, typedOwn);
  const bake = bakeDefinition(embedded);
  const { effective, profile, ambiguous, bakeProfileDigest } = effectiveProfile(bake, projectContext(composed).get(node), path);
  if (ambiguous) throw new CarrierError('profileConflict', path);

  const evaluated = await documents.run(host => host.values({ definition: json, file, values, profile }));
  if (evaluated.status !== 'ok') throw failure(path, evaluated);
  const drawn = readEvaluationResult(await documents.run(host => host.evaluator.evaluate({
    file, nodesJson: evaluationNodes(node, composed), definitionJson: json, definitionDigest: pin.digest,
    valuesJson: jcsCanonicalString(values), profile, occurrence: { expressId: 0, node, scene: composed },
  })));
  if (drawn.status !== 'ok') throw failure(path, drawn);
  if (drawn.sourceHash !== evaluated.sourceHash) {
    throw new ParamWriteError(`${path}: the evaluator and the kernel read different values. Are they of one release of ifcx-param?`, 'sourceHash');
  }
  if (drawn.bakeProfileDigest !== undefined && drawn.bakeProfileDigest !== bakeProfileDigest) {
    throw new ParamWriteError(`${path}: the kernel used a different bake profile`, 'profile');
  }
  const names = drawn.meshes.map(mesh => mesh.name);
  if (!matchesProfile(names, effective) || !matchesRecordedOutputs(names, drawn.records)) {
    throw new ParamWriteError(`${path}: the evaluated outputs do not match the bake profile of the project`, 'profile');
  }
  const meshes = drawn.meshes.filter(mesh => mesh.indices.length > 0);
  if (!meshes.some(mesh => !mesh.invisible)) throw new ParamWriteError(`${path} has no visible body with these values`, 'geometry');

  const materials = recordedMaterials(drawn.records);
  const children: Record<string, string | null> = Object.create(null);
  const outputDigest: Record<string, string> = Object.create(null);
  const stored = scene.get(path)!.children;
  const isBaked = (child: string | null) => child !== null && scene.get(child)?.attributes[PARAM_BAKED] !== undefined;
  const superseded = Object.entries(stored).filter(([, child]) => isBaked(child));
  for (const [name] of superseded) children[name] = null;
  for (const mesh of meshes) {
    const current = stored[mesh.name];
    if (current && !isBaked(current)) throw new ParamWriteError(`${path} has its own child ${mesh.name}, which the evaluation would replace`, 'child');
    const { digest, node: baked } = bakedNode(mesh, materials.get(mesh.name));
    if (!scene.has(baked.path)) scene.put(baked);
    else if (!scene.get(baked.path) || !sameBake(scene, baked)) {
      throw new ParamWriteError('The baked geometry path is already taken', 'conflict');
    }
    children[mesh.name] = baked.path;
    outputDigest[mesh.name] = digest;
  }
  const type = scene.get(typePathOf(node) ?? '');
  const own = scene.authored(path)!.attributes;
  // What the type states already is inherited. A value the occurrence once stated is stated again: a layer cannot take it back.
  const properties = Object.entries(evaluated.properties)
    .filter(([key, value]) => Object.hasOwn(own, key) || !Object.is(type?.attributes[key], value));
  const ifc = ifcAttributes(definition, 'occurrence', values, evaluated.derived);
  scene.put({
    path, children,
    attributes: {
      ...Object.fromEntries(properties), ...(ifc && { 'ifcxparam::ifc': { occurrence: ifc } }),
      [PARAM_DERIVED]: derivedRecord({
        inputsHash, sourceHash: evaluated.sourceHash, bakeProfileDigest, definition: pin.digest, packages, outputDigest,
        ...(definition.readsHandedness && { handedness: 'normal' }), ...(bake.ports && { ports: evaluated.ports ?? {} }),
        evaluator: documents.host.id, language: definition.language,
      }),
    },
  });
  dropUnused(scene, superseded.flatMap(([, child]) => child ?? []));
  // Reuse can bring in descendants outside the digest of the mesh itself.
  checkOutputEdges(scene.compose().get(path)!, outputDigest, false);
  return { definition, properties: evaluated.properties };
}

/** Takes away the baked nodes of the draft that nothing shows any more. Those of the stack stay where they are. */
export function dropUnused(scene: DraftScene, baked: readonly string[]): void {
  for (const child of new Set(baked)) if (scene.get(child) && scene.isNew(child) && !scene.parentsOf(child).size) scene.drop(child);
}
