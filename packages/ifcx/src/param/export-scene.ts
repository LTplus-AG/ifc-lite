/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an exporter needs from a composed IFCX file with ifcx-param data, read without an evaluator. This is the only
 * place that knows the carrier keys for an export. The IFC side is in `@ifc-lite/create`.
 */

import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import { composeIfcx } from '../composition.js';
import { composeFederated } from '../federated-composition.js';
import { LayerStack } from '../layer-stack.js';
import { ATTR, type ComposedNode, type IfcxFile } from '../types.js';
import { checkBakedNodes, outputFaultReader } from './baked-nodes.js';
import { embeddedDefinitionReader, type EmbeddedDefinition } from './embedded-definitions.js';
import { addAuthoredMesh, addBakedMeshes, hasColour, type Report } from './export-meshes.js';
import { danglingEdges, unwrittenContent } from './export-losses.js';
import type { ExportElement, ExportIssue, ExportNode, ExportScene, ExportSpatialNode, ExportType, StatedAttributes } from './export-scene-types.js';
import { instanceFault, pinnedDefinition } from './export-status.js';
import { isGeneratedChild } from './generated-use.js';
import { PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';
import { IDENTITY, localMatrix, multiply, type Matrix } from './matrix.js';
import { typeNodes, typePathOf } from './type-node.js';

export type * from './export-scene-types.js';

const IFC_ATTRIBUTES = 'ifcxparam::ifc';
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

function fileOrder(layers: readonly IfcxFile[]): Map<string, number> {
  const order = new Map<string, number>();
  for (const { data } of layers) for (const { path } of data) if (!order.has(path)) order.set(path, order.size);
  return order;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

function readType(node: ComposedNode, className: string, order: number, edgeName: string | undefined): ExportType {
  const pin = text(paramRecord(node.attributes.get(PARAM_REF))?.definition);
  return {
    path: node.path,
    className,
    order,
    name: text(node.attributes.get('bsi::ifc::prop::TypeName')) ?? text(node.attributes.get('ifcxparam::row'))
      ?? pin?.replace(/@[^@]*$/, '') ?? edgeName ?? node.path,
    tag: text(paramRecord(node.attributes.get('ifcxparam::catalog'))?.articleNumber),
    attributes: stated(node, 'type'),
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

/** Documents, which the pin names, and materials, which are reported where they are used. */
function isAccessory({ attributes }: ComposedNode): boolean {
  return ['ifcxparam::definition', 'ifcxparam::mesh', ATTR.MATERIAL].some(key => attributes.has(key));
}

interface Frame {
  node: ComposedNode;
  name: string;
  /** Transform of the parent relative to the last written node, `undefined` when it cannot be read. */
  base: Matrix | undefined;
  spatial: ExportSpatialNode | undefined;
  host: ExportElement | undefined;
}

/**
 * Read the layers of one model, the weakest first, as a composition of them shows it. The header and the order of
 * the nodes come from the first layer that has them.
 */
export function readExportScene(layers: readonly IfcxFile[]): ExportScene {
  const composed = compose(layers);
  const order = fileOrder(layers);
  const orderOf = (path: string): number => order.get(path) ?? order.size;
  const inFileOrder = [...composed.values()].sort((a, b) => orderOf(a.path) - orderOf(b.path));
  const [project, ...others] = inFileOrder.filter(node => classOf(node) === 'IfcProject');
  if (!project) throw new Error('The IFCX file has no node of class IfcProject, which an IFC file needs');

  const issues: ExportIssue[] = [];
  const report = (path: string, effect: ExportIssue['effect']): Report =>
    (code, message) => { issues.push({ path, code, message, effect }); };
  for (const { path } of others) report(path, 'dropped')('unsupportedClass', 'An IFC file has one IfcProject, and the first one is written');
  if (layers.some(({ imports }) => imports?.length)) report(project.path, 'loss')('notMapped', 'Imported files are not read');

  const reportContent = (node: ComposedNode): void => {
    const content = unwrittenContent(node);
    if (content.length) report(node.path, 'loss')('notMapped', `Not written: ${content.join(', ')}`);
  };

  const typeClasses = typeNodes(composed);
  const getDefinition = embeddedDefinitionReader(composed);
  const bakes = checkBakedNodes(composed);
  const faultOf = outputFaultReader(composed);
  const { header } = layers[0];
  const scene: ExportScene = {
    header: { id: header.id, author: header.author, timestamp: header.timestamp },
    projectPath: project.path, spatial: [], elements: [], types: [], issues,
  };

  const typeNames = new Map<string, string>();
  const written = new Set([project.path]);
  /** Every node the tree leads to, and the baked nodes of the elements. */
  const reached = new Set([project.path]);

  function readElement(frame: Frame, node: ComposedNode, className: string, matrix: Matrix | undefined): ExportElement {
    const { host, spatial, name } = frame;
    const lost = report(node.path, 'loss');
    const definition = pinnedDefinition(node, getDefinition);
    if (!definition && node.attributes.has(PARAM_REF)) {
      lost('unresolvedDefinition', 'The pinned definition is not in the file or cannot be read, so defaults, units and envelope kinds are unknown');
    }
    const type = typePathOf(node);
    const typePath = type !== undefined && typeClasses.get(type) ? type : undefined;
    if (type !== undefined && !typePath) lost('typeNotWritten', `The type ${type} is not in the file or has no class`);
    const otherEdges = type === undefined ? Object.keys(node.inherits ?? {}).filter(edge => edge.endsWith('Type')) : [];
    if (otherEdges.length) lost('typeNotWritten', `The edge ${otherEdges.join(', ')} is not the type edge of the class, so it names no type`);
    const ownType = stated(node, 'type');
    if (!typePath && Object.keys(ownType).length) {
      lost('attribute', `No type to write ${Object.keys(ownType).join(', ')} on`);
    }
    const element: ExportElement = {
      path: node.path, name, className, order: orderOf(node.path), matrix, host, spatial,
      fault: instanceFault(node, composed, definition),
      generated: !!host && isGeneratedChild(composed.get(host.path), name, node.path),
      parametric: node.attributes.has(PARAM_REF) || node.attributes.has(PARAM_DERIVED),
      typePath, attributes: stated(node, 'occurrence'), meshes: [], envelopeKinds: envelopeKinds(definition),
    };
    addBakedMeshes(element, node, bakes.get(node), faultOf, reached, lost);
    if (node.attributes.has(ATTR.MESH)) addAuthoredMesh(element, node, IDENTITY, lost);
    return element;
  }

  const coloured = new Set<string>();
  const colourLoss = (element: ExportElement, node: ComposedNode): void => {
    if (!hasColour(node) || coloured.has(element.path)) return;
    coloured.add(element.path);
    report(element.path, 'loss')('notMapped', 'Colours are not written');
  };

  const stack: Frame[] = [{ node: project, name: '', base: IDENTITY, spatial: undefined, host: undefined }];
  let visits = 0;
  while (stack.length) {
    const frame = stack.pop()!;
    if (++visits > MAX_VISITS) throw new RangeError('The IFCX file has too many nodes under its project');
    const { node, name } = frame;
    if (node === project) reportContent(node);
    let { spatial, host } = frame;
    let base: Matrix | undefined = IDENTITY;
    if (node !== project) {
      if (typeClasses.has(node.path)) { typeNames.set(node.path, name); continue; }
      if (node.attributes.has(PARAM_BAKED)) { if (host) colourLoss(host, node); continue; }
      const className = classOf(node);
      if (!className && (isAccessory(node) || !order.has(node.path))) continue;
      const local = localMatrix(node);
      const matrix = local && frame.base && multiply(local, frame.base);
      const again = reached.has(node.path);
      reached.add(node.path);
      // A mesh node may serve many elements, and so may a node that groups such meshes.
      if (className ? written.has(node.path) : again && !host) {
        report(node.path, 'dropped')('sharedNode', `The node is already written, and is left out below ${host?.path ?? spatial?.path ?? project.path}`);
        continue;
      }
      if (className) written.add(node.path);
      if (!again) reportContent(node);
      if (className && SPATIAL.has(className) && !host) {
        const entry: ExportNode = { path: node.path, name, className, order: orderOf(node.path), matrix };
        scene.spatial.push(spatial = { ...entry, parent: spatial, elevation: matrix === IDENTITY ? undefined : matrix?.[3][2] });
      } else if (className && isElement(className)) {
        scene.elements.push(host = readElement(frame, node, className, matrix));
        colourLoss(host, node);
      } else {
        // What stands below a node that is not written keeps its place through the transform.
        base = matrix;
        if (className) report(node.path, 'dropped')('unsupportedClass', `${className} has no place in the export`);
        else if (node.attributes.has(ATTR.MESH)) {
          if (host) {
            addAuthoredMesh(host, node, matrix, report(host.path, 'loss'), name);
            colourLoss(host, node);
          } else report(node.path, 'dropped')('geometryNotWritten', 'The geometry belongs to no element');
        } else if (!again) report(node.path, 'dropped')('unsupportedClass', 'The node has no class. What stands below it is written without it');
      }
    }
    for (const [childName, child] of [...node.children].reverse()) stack.push({ node: child, name: childName, base, spatial, host });
  }

  for (const node of inFileOrder) {
    if (typeClasses.has(node.path)) {
      const className = classOf(node);
      reportContent(node);
      if (className) scene.types.push(readType(node, className, orderOf(node.path), typeNames.get(node.path)));
      else report(node.path, 'dropped')('unsupportedClass', 'The type has no class');
      continue;
    }
    if (node.attributes.has('ifclite::georeference::v1')) report(node.path, 'loss')('notMapped', 'The georeference is not written');
    // A node without a place in the file is a stand-in for one that an edge names, which is reported below.
    if (classOf(node) === 'IfcProject' || reached.has(node.path) || !order.has(node.path) || isAccessory(node)) continue;
    report(node.path, 'dropped')('notInProject', 'The node is not below the project, or belongs to nothing there');
  }
  for (const { path, edge, target } of danglingEdges(layers)) report(path, 'loss')('notMapped', `${edge} leads to ${target}, which the file does not hold`);
  return scene;
}
