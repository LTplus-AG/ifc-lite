/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an exporter needs from a composed IFCX file with ifcx-param data. This is the only
 * place that knows the carrier keys for an export. The IFC side is in `@ifc-lite/create`.
 */

import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import { composeIfcx } from '../composition.js';
import { composeFederated } from '../federated-composition.js';
import { LayerStack } from '../layer-stack.js';
import { ATTR, type ComposedNode, type IfcxFile } from '../types.js';
import { checkExportBakes } from './baked-nodes.js';
import { BAKE_PROFILE } from './bake-profile.js';
import { ownKeys } from './carrier.js';
import type { DefinitionEvaluator } from './definition-evaluator.js';
import { evaluateInstances, type ExportInstance } from './export-evaluation.js';
import { definedMaterial } from './default-material.js';
import { embeddedDefinitionReader, type EmbeddedDefinition } from './embedded-definitions.js';
import { danglingEdges, ignoredNodes, IFC_ATTRIBUTES, layersOfNodes, ROW, TYPE_NAME, unwrittenContent, type NodeRole } from './export-accounting.js';
import { addAuthoredMesh, addBakedMeshes, type Report } from './export-meshes.js';
import type {
  ExportElement, ExportIssue, ExportMesh, ExportNode, ExportProduct, ExportScene, ExportSpatialNode, ExportType, StatedAttributes,
} from './export-scene-types.js';
import { readCatalog, readClassifications, readMaterials, readPorts } from './export-product.js';
import { inputsUnknown, instanceFault, pinnedDefinition, typeConflict } from './export-status.js';
import { readValues, valueContext, type ValueContext } from './export-values.js';
import { isGeneratedChild } from './generated-use.js';
import { PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';
import { IDENTITY, localMatrix, multiply, type Matrix } from './matrix.js';
import { occurrenceInputs, typeInputs } from './stored-inputs.js';
import { typeNodes, typePathOf } from './type-node.js';

export type * from './export-scene-types.js';

const UNRESOLVED = 'The pinned definition is not in the file or cannot be read, so defaults, units and envelope kinds are unknown';
const SPATIAL = new Set(['IfcSite', 'IfcBuilding', 'IfcBuildingStorey']);
/** Bounds the walk over a file whose nodes share children many times over. */
const MAX_VISITS = 10_000_000;

/** Every class under `IfcElement` in any schema, without the features that only change another element. */
let elementClasses: ReadonlySet<string> | undefined;
function isElement(code: string): boolean {
  if (!elementClasses) {
    const features = new Set(expandTypeNamesToDescendants(['IfcFeatureElement'], 'IFC4X3'));
    elementClasses = new Set([...expandTypeNamesToDescendants(['IfcElement'], 'IFC4X3')].filter(name => !features.has(name)));
  }
  return elementClasses.has(code.toUpperCase());
}

function classOf(node: ComposedNode): string | undefined {
  const code = paramRecord(node.attributes.get(ATTR.CLASS))?.code;
  return typeof code === 'string' ? code : undefined;
}

function compose(layers: readonly IfcxFile[]): Map<string, ComposedNode> {
  if (layers.length === 1) return composeIfcx(layers[0]);
  const stack = new LayerStack();
  for (const [index, file] of layers.entries()) stack.addLayer(file, new ArrayBuffer(0), `layer-${index}`);
  return composeFederated(stack).composed;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

function libraryOf(node: ComposedNode, uri: string | undefined): ExportProduct['library'] {
  const pin = paramRecord(node.attributes.get(PARAM_REF));
  return typeof pin?.definition === 'string' && typeof pin.digest === 'string' ? { definition: pin.definition, digest: pin.digest, uri } : undefined;
}

function readType(
  node: ComposedNode, className: string, order: number, edgeName: string | undefined, taken: ReadonlySet<string>, context: ValueContext, report: Report,
): ExportType {
  const definition = pinnedDefinition(node, context.getDefinition);
  if (!definition) report('unresolvedDefinition', UNRESOLVED);
  const own = ownKeys(node);
  const name = own.has(TYPE_NAME) ? text(node.attributes.get(TYPE_NAME)) : undefined;
  const catalog = readCatalog(node, report);
  const pin = text(paramRecord(node.attributes.get(PARAM_REF))?.definition);
  const { values, fault } = readValues({ node, inputs: typeInputs(node), taken }, definition, ['type'], context, report);
  const conflict = typeConflict(node, context.composed);
  return {
    path: node.path,
    className,
    order,
    name: name ?? text(node.attributes.get(ROW))
      ?? pin?.replace(/@[^@]*$/, '') ?? edgeName ?? node.path,
    tag: catalog.articleNumber,
    row: text(node.attributes.get(ROW)),
    catalog, classifications: own.has('ifcxparam::classification') ? readClassifications(node, report) : [],
    library: libraryOf(node, catalog.uri), material: node.inherits?.material,
    values, fault: conflict === undefined ? fault : { code: 'value', message: `Two edges of the type say different things: ${conflict}` },
    attributes: own.has(IFC_ATTRIBUTES) ? stated(node, 'type') : {},
  };
}

function stated(node: ComposedNode, member: 'type' | 'occurrence'): StatedAttributes {
  return paramRecord(paramRecord(node.attributes.get(IFC_ATTRIBUTES))?.[member]) ?? {};
}

function envelopeKinds(definition: EmbeddedDefinition | undefined): ReadonlyMap<string, string> {
  const envelopes = Object.entries(paramRecord(paramRecord(definition?.interface)?.envelopes) ?? {});
  return new Map(envelopes.flatMap(([id, envelope]) => {
    const kind = text(paramRecord(envelope)?.kind);
    return kind ? [[id, kind] as const] : [];
  }));
}

/** Documents, which the pin names, and materials. What a node only inherits makes it neither. */
function accessoryRole(node: ComposedNode): 'document' | 'material' | undefined {
  const own = ownKeys(node);
  if (classOf(node) !== undefined) return undefined;
  if (own.has('ifcxparam::definition') || own.has('ifcxparam::mesh')) return 'document';
  return own.has(ATTR.MATERIAL) ? 'material' : undefined;
}

/** The type nodes with their class. A node with a derived record is an occurrence, whatever else it holds. */
function typeNodesOf(composed: ReadonlyMap<string, ComposedNode>): Map<string, string | undefined> {
  const isOccurrence = (node: ComposedNode | undefined): boolean => !!node?.attributes.has(PARAM_DERIVED) && ownKeys(node).has(PARAM_DERIVED);
  const types = typeNodes(composed);
  for (const [path] of types) {
    const node = composed.get(path);
    if (isOccurrence(node)) types.delete(path);
    else if (node && !ownKeys(node).has(ATTR.CLASS)) types.set(path, undefined);
  }
  return types;
}

interface Frame {
  node: ComposedNode;
  parent: ComposedNode;
  name: string;
  /** Transform of the parent relative to the last written node, `undefined` when it cannot be read. */
  base: Matrix | undefined;
  spatial: ExportSpatialNode | undefined;
  host: ExportElement | undefined;
  /** Names of the parent's children that its bake accounts for. */
  outputs?: ReadonlySet<string>;
}

/** Order by code points. `<` compares UTF-16 units, which puts U+1F3E0 before U+FF21. */
function byCodePoint(a: string, b: string): number {
  for (let i = 0; i < a.length && i < b.length;) {
    const [one, other] = [a.codePointAt(i)!, b.codePointAt(i)!];
    if (one !== other) return one - other;
    i += one > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

function elementReader(
  profile: unknown,
  composed: ReadonlyMap<string, ComposedNode>,
  taken: Map<string, Set<string>>,
  instances: ExportInstance[] | undefined,
  setRole: (path: string, role: NodeRole) => void,
  report: (path: string, effect: ExportIssue['effect']) => Report,
) {
  const typeClasses = typeNodesOf(composed);
  const getDefinition = embeddedDefinitionReader(composed);
  const context = valueContext(composed, getDefinition);
  const { bakes, faultOf } = checkExportBakes(composed);
  /** The definition of an element, or of the nearest one above it that has one. */
  const enclosing = new Map<ExportElement, EmbeddedDefinition | undefined>();

  /** A `*Type` edge that does not follow from the class of the occurrence, and leads to a type of another class. */
  function typeFault(node: ComposedNode, className: string): ExportElement['fault'] {
    const base = (name: string): string => name.replace(/StandardCase$/, '');
    if (typePathOf(node) !== undefined) return undefined;
    for (const [edge, target] of Object.entries(node.inherits ?? {})) {
      const type = composed.get(target);
      const typeClass = type && edge.endsWith('Type') && type.attributes.has(PARAM_REF) ? classOf(type) : undefined;
      if (typeClass !== undefined && base(typeClass) !== base(className)) {
        return { code: 'typeNotWritten', message: `Its class is ${className}, and ${edge} leads to a type of the class ${typeClass}` };
      }
    }
    return undefined;
  }

  function readElement(frame: Frame, node: ComposedNode, className: string, matrix: Matrix | undefined, visits: number): { element: ExportElement; outputs: ReadonlySet<string> } {
    const { host, spatial, name } = frame;
    const parent = host && composed.get(host.path);
    const lost = report(node.path, 'loss');
    const definition = pinnedDefinition(node, getDefinition);
    if (!definition && node.attributes.has(PARAM_REF)) {
      lost('unresolvedDefinition', UNRESOLVED);
    }
    const type = typePathOf(node);
    const typeNode = type === undefined || !typeClasses.has(type) ? undefined : composed.get(type);
    const typePath = typeNode && typeClasses.get(typeNode.path) && typeNode.attributes.has(PARAM_REF) ? type : undefined;
    if (type !== undefined && !typePath) lost('typeNotWritten', `The type ${type} is not in the file, has no class, pins no definition or is an occurrence itself`);
    const otherEdges = Object.entries(node.inherits ?? {}).filter(([edge, target]) => edge !== 'material' && target !== type).map(([edge]) => edge);
    if (otherEdges.length) lost('typeNotWritten', `Not the type edge of ${className}, so neither a type nor its inputs are written for it: ${otherEdges.join(', ')}`);
    const own = ownKeys(node);
    /** Keys whose composed value came from a non-selected `*Type` edge rather than a later non-type inherit. */
    const otherType = new Set<string>();
    for (const edge of otherEdges) {
      const parent = composed.get(node.inherits![edge]);
      if (!parent) continue;
      for (const key of parent.attributes.keys()) {
        if (edge.endsWith('Type')) otherType.add(key);
        else otherType.delete(key);
      }
    }
    if (typeNode) {
      const keys = taken.get(typeNode.path) ?? new Set();
      for (const key of typeNode.attributes.keys()) if (!own.has(key)) keys.add(key);
      taken.set(typeNode.path, keys);
    }
    const ownType = Object.keys(stated(node, 'type'));
    if (ownType.length && (own.has(IFC_ATTRIBUTES) || !typeNode?.attributes.has(IFC_ATTRIBUTES))) {
      lost('attribute', `This is an occurrence, and only its type can state ${ownType.join(', ')}`);
    }
    // The type holds the values of its own scope. An instance without one holds them all.
    const inputs = occurrenceInputs(node, typeNode);
    const { values, fault } = readValues({ node, inputs, type: typeNode, otherType }, definition, typePath ? ['instance'] : ['type', 'instance'], context, lost);
    const element: ExportElement = {
      path: node.path, name, className, order: visits, matrix, host, spatial,
      fault: typeFault(node, className),
      values, ports: readPorts(node, lost), material: node.inherits?.material,
      library: typePath || !own.has(PARAM_REF) ? undefined : libraryOf(node, definition?.uri),
      generated: !!parent && isGeneratedChild(parent, name, node.path, host && enclosing.get(host), getDefinition),
      parametric: node.attributes.has(PARAM_REF) || node.attributes.has(PARAM_DERIVED),
      typePath, attributes: stated(node, 'occurrence'), meshes: [], envelopeKinds: envelopeKinds(definition),
    };
    instances?.push({ element, node, inputs });
    enclosing.set(element, definition ?? (host && enclosing.get(host)));
    const outputs = addBakedMeshes(element, node, bakes.get(node), faultOf, lost, output => definedMaterial(output, definition, inputs, composed));
    element.fault ??= instanceFault(node, composed, definition, inputs, typeNode, profile, outputs) ?? fault;
    for (const output of outputs) setRole(node.children.get(output)?.path ?? node.path, 'geometry');
    if (outputs.size && !element.fault && inputsUnknown(node)) {
      report(node.path, 'notice')('instanceStatus', 'The file does not say from which inputs the stored geometry was made, so it may be out of date');
    }
    if (node.attributes.has(ATTR.MESH)) addAuthoredMesh(element, node, IDENTITY, lost);
    return { element, outputs };
  }

  return { readElement, typeClasses, context };
}

/**
 * Read the layers of one model, the weakest first, as a composition of them shows it. The header and the order of
 * the nodes come from the first layer that has them.
 */
export function readExportScene(layers: readonly IfcxFile[]): ExportScene {
  return readScene(layers).scene;
}

/** Add evaluated solids only to verified geometry and flag any stale occurrences. */
export async function readEvaluatedExportScene(layers: readonly IfcxFile[], evaluator: DefinitionEvaluator): Promise<ExportScene> {
  const instances: ExportInstance[] = [];
  const { scene, project, getDefinition } = readScene(layers, instances);
  await evaluateInstances(instances, project, getDefinition, evaluator, scene.issues);
  return scene;
}

function readScene(layers: readonly IfcxFile[], instances?: ExportInstance[]) {
  const composed = compose(layers);
  const order = new Map<string, number>();
  for (const { data } of layers) for (const { path } of data) if (!order.has(path)) order.set(path, order.size);
  const orderOf = (path: string): number => order.get(path) ?? order.size;
  const inFileOrder = [...composed.values()].sort((a, b) => orderOf(a.path) - orderOf(b.path));
  const [project, ...others] = inFileOrder.filter(node => classOf(node) === 'IfcProject');
  if (!project) throw new Error('The IFCX file has no node of class IfcProject, which an IFC file needs');

  const issues: ExportIssue[] = [];
  const report = (path: string, effect: ExportIssue['effect']): Report => (code, message, shapeError) => {
    const issue = { path, code, message, effect };
    // Private CLI signal. Keep the library's issue schema and serialized warnings unchanged.
    if (shapeError) Object.defineProperty(issue, Symbol.for('ifc-lite.ifcx.storedShapeError'), { value: shapeError });
    issues.push(issue);
  };
  for (const { path } of others) report(path, 'dropped')('unsupportedClass', 'An IFC file has one IfcProject, and the first one is written');
  if (layers.some(({ imports }) => imports?.length)) report(project.path, 'loss')('notMapped', 'Imported files are not read');

  const header = paramRecord(layers[0].header);
  const scene: ExportScene = {
    header: { id: text(header?.id), author: text(header?.author), timestamp: text(header?.timestamp) },
    projectPath: project.path, spatial: [], elements: [], types: [], materials: readMaterials(inFileOrder.filter(node => accessoryRole(node) === 'material'), path => report(path, 'loss')), issues,
  };

  const typeNames = new Map<string, string>();
  /** What became of each node, `named` when a report is all of it. */
  const roles = new Map<string, NodeRole | 'named'>(others.map(({ path }) => [path, 'named']));
  roles.set(project.path, 'project');
  const setRole = (path: string, role: NodeRole): void => { if (!roles.has(path)) roles.set(path, role); };
  /** What the occurrences of a type have from it and nowhere else. */
  const taken = new Map<string, Set<string>>();
  const { readElement, typeClasses, context } = elementReader(project.attributes.get(BAKE_PROFILE), composed, taken, instances, setRole, report);

  /** Nodes that the walk below has reached, so the place in the tree of the one it is at. */
  let visits = 0;
  const stack: Frame[] = [{ node: project, parent: project, name: '', base: IDENTITY, spatial: undefined, host: undefined }];
  while (stack.length) {
    const frame = stack.pop()!;
    if (++visits > MAX_VISITS) throw new RangeError('The IFCX file has too many nodes under its project');
    const { node, name } = frame;
    let { spatial, host } = frame;
    let base: Matrix | undefined = IDENTITY;
    let outputs: ReadonlySet<string> | undefined;
    if (node !== project) {
      const { path } = node;
      if (!order.has(path)) continue;
      const above = host?.path ?? spatial?.path ?? project.path;
      if (composed.get(path) !== node) {
        report(path, 'loss')('sharedNode', `The node stands above itself, and is left out below ${above}`);
        continue;
      }
      if (typeClasses.has(path)) { typeNames.set(path, name); continue; }
      if (node.attributes.has(PARAM_BAKED)) {
        if (!frame.outputs?.has(name)) {
          setRole(path, 'geometry');
          report(path, 'loss')('geometryNotWritten', `The baked geometry is no output of an element where it stands below ${above}`);
        }
        continue;
      }
      if (accessoryRole(node)) {
        if (frame.parent !== project) report(frame.parent.path, 'loss')('notMapped', `Not written: the child ${name}, a document or material that belongs below the project`);
        continue;
      }
      const className = classOf(node);
      const local = localMatrix(node);
      const matrix = local && frame.base && multiply(local, frame.base);
      const again = roles.has(path);
      // A mesh node may serve many elements, and so may a node that groups such meshes.
      if (again && (className || !host)) {
        report(path, 'dropped')('sharedNode', `The node is already written, and is left out below ${above}`);
        continue;
      }
      if (className && SPATIAL.has(className) && !host) {
        setRole(path, 'spatial');
        const entry: ExportNode = { path, name, className, order: visits, matrix };
        const z = matrix === IDENTITY ? undefined : matrix?.[3][2];
        scene.spatial.push(spatial = { ...entry, parent: spatial, elevation: typeof z === 'number' && Number.isFinite(z) ? z : undefined });
      } else if (className && isElement(className)) {
        setRole(path, 'element');
        ({ element: host, outputs } = readElement(frame, node, className, matrix, visits));
        scene.elements.push(host);
      } else {
        // What stands below a node that is not written keeps its place through the transform.
        base = matrix;
        const isMesh = !className && host && node.attributes.has(ATTR.MESH);
        setRole(path, isMesh ? 'geometry' : 'passed');
        if (isMesh) addAuthoredMesh(host!, node, matrix, report(host!.path, 'loss'), name);
        else if (className) report(path, 'dropped')('unsupportedClass', `${className} has no place in the export`);
        else if (!again) report(path, 'dropped')('unsupportedClass', 'The node has no class. What stands below it is written without it');
      }
    }
    // The children of a type that is written are reported there, and are none of the occurrence.
    const typePath = host?.path === node.path ? host.typePath : undefined;
    const ofType = typePath === undefined ? undefined : composed.get(typePath)?.children;
    // JSON gives the members of an object no order. The first place of a node that has several is by the names, and a
    // node that is not written counts with its own.
    for (const [childName, child] of [...node.children].sort(([a], [b]) => byCodePoint(b, a))) {
      if (ofType?.get(childName) !== child) stack.push({ node: child, parent: node, name: childName, base, spatial, host, outputs });
    }
  }

  const holders = layersOfNodes(layers);
  // Every node is written, on the list of what needs no report, or named here.
  for (const node of inFileOrder) {
    const { path } = node;
    // A node without a place in the file is a stand-in for one that an edge names, which is reported below.
    if (!order.has(path)) continue;
    if (typeClasses.has(path)) {
      const className = typeClasses.get(path) && classOf(node);
      if (className && node.attributes.has(PARAM_REF)) {
        roles.set(path, 'type');
        scene.types.push(readType(node, className, scene.types.length, typeNames.get(path), taken.get(path) ?? new Set(), context, report(path, 'loss')));
      } else {
        roles.set(path, 'named');
        report(path, 'dropped')('unsupportedClass', `The type ${className ? 'pins no definition' : 'has no class'}, so its occurrences are written without a type`);
      }
    }
    const role = roles.get(path) ?? accessoryRole(node);
    if (!role) {
      const from = holders.get(path)?.join(', ');
      report(path, 'dropped')('notInProject', `The node${from ? ` of ${from}` : ''} is not below the project, or belongs to nothing there`);
    }
    if (!role || role === 'named') continue;
    const typePath = role === 'element' ? typePathOf(node) : undefined;
    const sources = [typePath, node.inherits?.material].map(source => (source === undefined ? undefined : composed.get(source)));
    const content = unwrittenContent(node, role, sources, taken.get(path));
    if (content.length) report(path, 'loss')('notMapped', `Not written: ${content.join(', ')}`);
    const forOccurrences = role === 'type' && !taken.get(path)?.has(IFC_ATTRIBUTES) ? Object.keys(stated(node, 'occurrence')) : [];
    if (forOccurrences.length) report(path, 'loss')('attribute', `No occurrence takes ${forOccurrences.join(', ')} from the type`);
  }
  // In the order of their names, the parts of a body last.
  const rank = ({ name, part }: ExportMesh): string => (part === undefined ? `0${name}` : `1${part}`);
  for (const { meshes } of scene.elements) meshes.sort((a, b) => (rank(a) < rank(b) ? -1 : Number(rank(a) > rank(b))));
  for (const { path, layer } of ignoredNodes(layers, composed)) {
    report(path, 'dropped')('notMapped', `What ${layer} says of this node is left out, since layers are composed by the paths of nodes and not by child names`);
  }
  for (const { path, edge, target } of danglingEdges(layers, composed, order)) {
    report(path, 'loss')('notMapped', `${edge} leads to ${target}, which the file does not hold`);
  }
  return { scene, project, getDefinition: context.getDefinition };
}
