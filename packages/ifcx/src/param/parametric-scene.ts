/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What stays of a composed scene for its parametric occurrences, so that one of them can be evaluated with other
 * values after the parse. It holds the occurrences, the nodes they inherit from and where they are placed, and no
 * other part of the scene. Nothing here changes the file or its stored geometry.
 */

import { POINTCLOUD_ATTR_KEYS } from '@ifc-lite/pointcloud/ifcx';
import { ATTR, type ComposedNode } from '../types.js';
import type { MeshData } from '../geometry-extractor.js';
import { extractImportedScene } from '../imported-scene.js';
import { IFCX_APPEARANCE, IFCX_IMAGE } from '../appearance-wire.js';
import { nodeName } from '../names.js';
import type { EvaluatedScene, EvaluationFile, Evaluator } from './evaluator.js';
import { carrier, matchesProfile, ownKeys, ownNullMasks, rememberOwn, renderMasksOf, retainedSource, transferOwn } from './carrier.js';
import { CarrierError, definitionKeyOf, hashInputs, PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';
import { bakeDefinition } from './bake-profile.js';
import { effectiveProfile, matchesEvaluationProfile, projectContext } from './evaluate-occurrences.js';
import { applyEvaluatedMeshes, readEvaluationResult, recordedBakes } from './evaluated-meshes.js';
import { evaluationNodes } from './evaluation-nodes.js';
import { generatedUseMembers } from './generated-use.js';
import { typeNodes, typePathOf } from './type-node.js';
import type { EmbeddedDefinition, EmbeddedDefinitionReader } from './embedded-definitions.js';

/** A type of the file, with the values it states for its definition. */
export interface ParametricType {
  path: string;
  name: string | null;
  definition: ParametricPin;
  /** The catalog row it is made from, and the package that holds the row. */
  row?: string;
  catalog?: { package: string; digest: string };
  /** Stored values by input id: quantities in SI units. */
  values: Readonly<Record<string, unknown>>;
}

export interface ParametricPin {
  /** `<id>@<version>` */
  definition: string;
  digest: string;
}

/** An occurrence with a pinned definition, as the file states it. */
export interface ParametricOccurrence {
  path: string;
  expressId: number;
  pin: ParametricPin;
  /** Canonical definition, when the file embeds it. */
  definitionJson?: string;
  type?: ParametricType;
  /** Stored values by input id, those of the type included. */
  values: Readonly<Record<string, unknown>>;
  /** Input ids the occurrence states itself. */
  own: ReadonlySet<string>;
  /** Why it cannot be evaluated with any values. */
  fault?: { message: string; code?: string };
}

export type ParametricEvaluation =
  | { status: 'ok'; meshes: MeshData[]; records: Readonly<Record<string, unknown>> }
  | { status: 'failed' | 'pending'; message: string; code?: string };

export interface ParametricScene {
  /** Express ids of the occurrences with a pinned definition. */
  readonly expressIds: ReadonlySet<number>;
  /** The types of the file with a pinned definition. */
  readonly types: readonly ParametricType[];
  /** Every definition, data package and mesh the file embeds. */
  readonly file: EvaluationFile;
  occurrence(expressId: number): ParametricOccurrence | undefined;
  /** An embedded definition or data package by its digest, as canonical JSON. */
  document(digest: string): string | undefined;
  /** The name of the material a stored value refers to. */
  materialName(path: string): string | undefined;
  /**
   * The meshes the occurrence has with `own` as the values it states itself. An input it leaves out has the value of
   * the type or its default. Undeclared inputs fail the preview. The placement, colour and authored parts are those
   * of the parse.
   */
  evaluate(expressId: number, own: Readonly<Record<string, unknown>>, evaluator: Evaluator): Promise<ParametricEvaluation>;
}

/** What an ancestor would draw itself. */
const PAYLOAD: ReadonlySet<string> = new Set([ATTR.MESH, ...POINTCLOUD_ATTR_KEYS]);
const DIGEST = /^sha256-[0-9a-f]{64}$/;
const INPUT_KEY = /^ifcxparam::(value|slot)::(.+)::([^:]+)$/;

function pinOf(node: ComposedNode): ParametricPin | undefined {
  const pin = paramRecord(node.attributes.get(PARAM_REF));
  return typeof pin?.definition === 'string' && typeof pin.digest === 'string' && DIGEST.test(pin.digest)
    ? { definition: pin.definition, digest: pin.digest } : undefined;
}

/** The values a node holds for its pinned definition, by input id. */
function valuesOf(node: ComposedNode, pin: ParametricPin): Record<string, unknown> {
  const definitionKey = definitionKeyOf(pin.definition.split('@')[0]);
  const values: Record<string, unknown> = Object.create(null);
  for (const [key, value] of node.attributes) {
    const match = INPUT_KEY.exec(key);
    if (match?.[2] === definitionKey) values[match[3]] = value;
  }
  return values;
}

function typeOf(node: ComposedNode): ParametricType | undefined {
  const definition = pinOf(node);
  if (!definition) return undefined;
  const row = node.attributes.get('ifcxparam::row');
  const catalog = paramRecord(node.attributes.get('ifcxparam::catalog'));
  return {
    path: node.path, name: nodeName(node, []), definition,
    ...(typeof row === 'string' ? { row } : {}),
    ...(typeof catalog?.package === 'string' && typeof catalog.digest === 'string'
      ? { catalog: { package: catalog.package, digest: catalog.digest } } : {}),
    values: valuesOf(node, definition),
  };
}

function faultOf(error: unknown): { message: string; code?: string } {
  return { message: error instanceof Error ? error.message : String(error), ...(error instanceof CarrierError ? { code: error.code } : {}) };
}

/** A node of the retained scene that no longer leads to the rest of the file. */
function shallow({ path, attributes, inherits }: ComposedNode): ComposedNode {
  return { path, attributes, children: new Map(), ...(inherits ? { inherits } : {}) };
}

/** Undefined for a scene without a pinned occurrence. */
export function retainParametricScene(
  composed: ReadonlyMap<string, ComposedNode>,
  pathToId: ReadonlyMap<string, number>,
  getDefinition: EmbeddedDefinitionReader,
  useMeshOrigins = false,
): ParametricScene | undefined {
  const pinned = [...composed.values()].filter(node => node.attributes.has(PARAM_REF));
  if (!pinned.length) return undefined;
  const typePaths = typeNodes(composed);
  const occurrences = new Map<number, ComposedNode>();
  for (const node of pinned) {
    const expressId = pathToId.get(node.path);
    if (expressId !== undefined && !typePaths.has(node.path) && pinOf(node)) occurrences.set(expressId, node);
  }
  if (!occurrences.size) return undefined;
  const types = pinned.filter(node => typePaths.has(node.path)).flatMap(node => typeOf(node) ?? []);
  const typesByPath = new Map(types.map(type => [type.path, type]));

  // Nodes the values are read from, and nodes an authored part of an occurrence needs to be drawn.
  const sources = new Map<string, ComposedNode>();
  const materials = new Map<string, string>();
  const materialNodes = new Map<string, ComposedNode>();
  const retainAppearanceNode = (path: string, target: ComposedNode | undefined, requireMaterial: boolean) => {
    if (!target || materialNodes.has(path)) return;
    if (requireMaterial && !target.attributes.has(ATTR.MATERIAL)) return;
    const attributes = new Map<string, unknown>();
    for (const key of [ATTR.MATERIAL, ATTR.DIFFUSE_COLOR, ATTR.OPACITY] as const) {
      if (target.attributes.has(key)) attributes.set(key, target.attributes.get(key));
    }
    const copy: ComposedNode = { path, attributes, children: new Map() };
    const masks = renderMasksOf(target);
    if (masks?.size) transferOwn(target, copy, new Set(masks));
    materialNodes.set(path, copy);
  };
  for (const [path, node] of composed) {
    if (node.attributes.has(ATTR.MATERIAL)) retainAppearanceNode(path, node, true);
  }
  for (const occ of occurrences.values()) {
    for (const child of occ.children.values()) {
      if (!child.attributes.has(PARAM_BAKED) || !child.inherits) continue;
      for (const [edge, parentPath] of Object.entries(child.inherits)) {
        if (edge !== 'material') retainAppearanceNode(parentPath, composed.get(parentPath), false);
      }
    }
  }
  const inherited = [...occurrences.values()];
  for (const node of inherited) {
    for (const path of Object.values(node.inherits ?? {})) {
      const parent = composed.get(path);
      if (!parent || sources.has(path)) continue;
      sources.set(path, retainedSource(parent));
      inherited.push(parent);
    }
    for (const value of node.attributes.values()) {
      const ref = paramRecord(value)?.ref;
      const target = typeof ref === 'string' ? composed.get(ref) : undefined;
      if (typeof ref === 'string' && target) {
        retainAppearanceNode(ref, target, true);
        const code = paramRecord(target.attributes.get(ATTR.MATERIAL))?.code;
        if (typeof code === 'string') materials.set(ref, code);
      }
    }
  }
  const images = new Map<string, ComposedNode>();
  // Set iteration visits newly added children once, even for very wide or shared subtrees.
  const subtree = new Set(occurrences.values());
  for (const node of subtree) {
    for (const child of node.children.values()) subtree.add(child);
    const image = paramRecord(paramRecord(node.attributes.get(IFCX_APPEARANCE))?.image)?.ref;
    const source = typeof image === 'string' ? composed.get(image) : undefined;
    if (source && !images.has(source.path)) {
      const attributes = new Map([[IFCX_IMAGE, source.attributes.get(IFCX_IMAGE)]]);
      images.set(source.path, { path: source.path, attributes, children: new Map() });
    }
  }

  // Every way from the top of the file to an occurrence, without what else hangs there.
  const parentsOf = new Map<string, { parent: ComposedNode; edge: string }[]>();
  for (const parent of composed.values()) {
    for (const [edge, child] of parent.children) {
      const list = parentsOf.get(child.path);
      if (list) list.push({ parent, edge });
      else parentsOf.set(child.path, [{ parent, edge }]);
    }
  }
  const placed = new Map<string, { parent: string; edge: string }[]>();
  const ancestors = new Map<string, Pick<ComposedNode, 'attributes' | 'inherits'>>();
  const queue = [...occurrences.values()].map(node => node.path);
  for (const path of queue) {
    if (placed.has(path)) continue;
    const parents = parentsOf.get(path) ?? [];
    placed.set(path, parents.map(({ parent, edge }) => ({ parent: parent.path, edge })));
    for (const { parent } of parents) {
      const attributes = new Map([...parent.attributes].filter(([key]) => !PAYLOAD.has(key)));
      ancestors.set(parent.path, { attributes, inherits: parent.inherits });
      queue.push(parent.path);
    }
  }
  const order = [...composed.keys()].filter(path => ancestors.has(path));
  const generated = generatedUseMembers(composed);
  const file = getDefinition.file();
  // Not in a callback: what one closure of this function reads, all of them keep, and `pathToId` has the whole file.
  const expressIdOf = new Map<string, number>();
  for (const path of [...order, ...[...subtree].map(node => node.path)]) {
    const id = pathToId.get(path);
    if (id !== undefined) expressIdOf.set(path, id);
  }

  /** The target where the file places it, and nothing else that is drawn. */
  function placedScene(target: ComposedNode): Map<string, ComposedNode> {
    const scene = new Map<string, ComposedNode>();
    const reached = new Set<string>();
    const pending = [target.path];
    for (const path of pending) {
      for (const { parent } of placed.get(path) ?? []) {
        if (reached.has(parent)) continue;
        reached.add(parent);
        pending.push(parent);
      }
    }
    for (const path of order) {
      if (reached.has(path) && path !== target.path) scene.set(path, shallow({ path, children: new Map(), ...ancestors.get(path)! }));
    }
    for (const [path, node] of [...sources, ...images]) if (!scene.has(path) && path !== target.path) scene.set(path, shallow(node));
    scene.set(target.path, target);
    for (const path of [...reached, target.path]) {
      for (const { parent, edge } of placed.get(path) ?? []) scene.get(parent)?.children.set(edge, scene.get(path)!);
    }
    return scene;
  }

  function definitionOf(pin: ParametricPin): { json: string; document: EmbeddedDefinition } {
    const embedded = getDefinition(pin.digest);
    if (!embedded) throw new CarrierError('unresolved', pin.definition);
    const { json, document } = embedded;
    if (document instanceof Error) throw document;
    if (`${document.id}@${document.version}` !== pin.definition) {
      throw new Error('Embedded parametric definition does not match the pinned id and version');
    }
    return { json, document };
  }

  const withNode = (node: ComposedNode) => new Map(sources).set(node.path, node);

  function previewProfile(node: ComposedNode, document: EmbeddedDefinition, scene: ReadonlyMap<string, ComposedNode>) {
    const result = effectiveProfile(bakeDefinition(document), projectContext(scene).get(node), node.path);
    if (result.ambiguous) throw new CarrierError('profileConflict', node.path);
    return result;
  }

  function check(node: ComposedNode): ParametricOccurrence['fault'] {
    try {
      const { document } = definitionOf(pinOf(node)!);
      const { attributes, typedOwn, unsupported } = carrier(node, withNode(node));
      hashInputs(attributes, document, typedOwn);
      if (unsupported) throw new CarrierError('unverified', node.path);
      if (generated.has(node.path)) return { message: 'Shared use evaluation requires the whole instance group', code: 'sharedUse' };
      const { effective } = previewProfile(node, document, placedScene(node));
      const baked = recordedBakes(node, paramRecord(node.attributes.get(PARAM_DERIVED))?.outputDigest);
      const authored = [...node.children.keys()].find(name => effective.allowed.includes(name) && !baked.has(name));
      return authored === undefined ? undefined
        : { message: `An evaluation would replace the child ${authored}, which is not marked as evaluated`, code: 'authoredChild' };
    } catch (error) {
      return faultOf(error);
    }
  }

  /** The occurrence with other values of its own. */
  function changed(node: ComposedNode, document: EmbeddedDefinition, own: Readonly<Record<string, unknown>>): ComposedNode {
    for (const id of Object.keys(own)) {
      if (!Object.hasOwn(document.inputs, id)) throw new Error(`Undeclared parametric input key ${id}`);
    }
    const definitionKey = definitionKeyOf(document.id);
    const keys = ownKeys(node);
    const type = sources.get(typePathOf(node) ?? '');
    const attributes = new Map(node.attributes);
    const stated = new Map([...node.attributes].filter(([key]) => keys.has(key)));
    for (const key of ownNullMasks(node) ?? []) stated.set(key, null);
    for (const id of Object.keys(document.inputs)) {
      const slot = Object.hasOwn(paramRecord(paramRecord(document.inputs[id])?.type) ?? {}, 'slot');
      const key = `ifcxparam::${slot ? 'slot' : 'value'}::${definitionKey}::${id}`;
      stated.delete(key);
      if (Object.hasOwn(own, id)) {
        stated.set(key, own[id]);
        attributes.set(key, own[id]);
      } else if (type?.attributes.has(key)) attributes.set(key, type.attributes.get(key));
      else attributes.delete(key);
    }
    const next: ComposedNode = { path: node.path, attributes, children: node.children, ...(node.inherits ? { inherits: node.inherits } : {}) };
    rememberOwn(next, { attributes: Object.fromEntries(stated), inherits: node.inherits ?? {} });
    return next;
  }

  return {
    expressIds: new Set(occurrences.keys()),
    types,
    file,
    document: digest => getDefinition(digest)?.json,
    materialName: path => materials.get(path),
    occurrence(expressId) {
      const node = occurrences.get(expressId);
      const pin = node && pinOf(node);
      if (!node || !pin) return undefined;
      const keys = ownKeys(node);
      const own = new Set([...node.attributes.keys()].filter(key => keys.has(key)).flatMap(key => INPUT_KEY.exec(key)?.[3] ?? []));
      const fault = check(node);
      const definitionJson = getDefinition(pin.digest)?.json;
      const type = typesByPath.get(typePathOf(node) ?? '');
      return {
        path: node.path, expressId, pin, values: valuesOf(node, pin), own,
        ...(definitionJson === undefined ? {} : { definitionJson }), ...(type ? { type } : {}), ...(fault ? { fault } : {}),
      };
    },
    async evaluate(expressId, own, evaluator) {
      const stored = occurrences.get(expressId);
      if (!stored) throw new Error(`No parametric occurrence has the id ${expressId}`);
      const fault = check(stored);
      if (fault) return { status: fault.code === 'sharedUse' ? 'pending' : 'failed', ...fault };
      // Another object for each evaluation: what one costs does not count against the next.
      const source: EvaluationFile = { ...file };
      try {
        const pin = pinOf(stored)!;
        const { json, document } = definitionOf(pin);
        const node = changed(stored, document, own);
        const scene = withNode(node);
        const { attributes, typedOwn } = carrier(node, scene);
        const { values } = hashInputs(attributes, document, typedOwn);
        const drawn = placedScene(node);
        const { effective, profile } = previewProfile(node, document, drawn);
        const result = readEvaluationResult(await evaluator.evaluate({
          file: source, nodesJson: evaluationNodes(node, scene), definitionJson: json, definitionDigest: pin.digest,
          valuesJson: jcsCanonicalString(values), profile: [...profile], occurrence: { expressId, node, scene },
        }));
        if (result.status !== 'ok') return result;
        const stamp = paramRecord(node.attributes.get(PARAM_DERIVED));
        const outputDigest = stamp?.outputDigest;
        const profileChanged = (stamp?.bakeProfileDigest !== undefined && stamp.bakeProfileDigest !== effective.digest)
          || !matchesProfile(Object.keys(paramRecord(outputDigest) ?? {}), effective);
        if (!matchesEvaluationProfile(result, effective, profileChanged)) {
          return { status: 'failed', code: 'profile', message: 'Evaluated outputs do not match the effective bake profile' };
        }
        const evaluated: EvaluatedScene = { edges: new Map(), meshes: new Map() };
        applyEvaluatedMeshes(evaluated, drawn, node, outputDigest, result.meshes, result.records, materialNodes);
        const { meshes } = extractImportedScene(drawn, expressIdOf, evaluated, undefined, useMeshOrigins);
        return { status: 'ok', meshes: meshes.filter(mesh => mesh.expressId === expressId), records: result.records };
      } catch (error) {
        return { status: 'failed', ...faultOf(error) };
      } finally {
        evaluator.release?.(source);
      }
    },
  };
}
