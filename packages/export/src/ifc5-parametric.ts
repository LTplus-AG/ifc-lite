/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parametric data (`ifcxparam::*`) of an IFCX source in a full export (#14872). The stamps of an instance hold
 * checksums of its inputs and of its stored shape. So it goes over whole or not at all: the element keeps its inputs, its
 * stamps, its type and the stored shape as the source has them, with the nodes these name. An element the session
 * changed, or whose stamps do not fit, is written like any other one and named in the result.
 */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import {
  ATTR, IFCX_APPEARANCE, readExportScene, type ComposedNode, type ExportElement, type ExportSpatialNode, type IfcxFile, type IfcxNode, type Matrix,
} from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { sourceGlobalIds } from './ifc5-changes-only.js';
import type { Ifc5EntityMaps } from './ifc5-entity-maps.js';
import { composeIfcxStore, ifcxSourceFile } from './ifc5-ifcx-compose.js';
import { convertIfc5MeshesToUsd } from './ifc5-mesh-geometry.js';
import type { Ifc5ExportOptions, IfcxNodeOutput } from './ifc5-types.js';

const PARAM = 'ifcxparam::';
const DERIVED = `${PARAM}derived`;
const BAKED = `${PARAM}baked`;
/** The documents an instance is evaluated from. They are children of the project. */
const DOCUMENTS = [`${PARAM}definition`, `${PARAM}mesh`];
const IDENTITY: Matrix = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
/** What the reader of the scene says of a node whose shape or type would not be the same in the new file. */
const REFUSED = new Set(['sharedNode', 'typeNotWritten', 'geometryNotVerified', 'geometryNotWritten']);

interface Instance {
  element: ExportElement;
  source: ComposedNode;
  /** Its placement in the model. The nodes above it have none in an export. */
  world: Matrix;
  /** Its parametric data. */
  attributes: Record<string, unknown>;
  colour: Record<string, unknown>;
  inherits: Record<string, string> | undefined;
}

export interface Ifc5ParametricInput {
  dataStore: IfcDataStore;
  /** The session, or `null` when its edits are not applied. */
  view: MutablePropertyView | null;
  maps: Pick<Ifc5EntityMaps, 'entityUuids' | 'childrenOf' | 'rootPath'>;
  /** What the export draws of each element. Empty when it was given no geometry. */
  meshes: ReadonlyMap<number, MeshData[]>;
  coordinateInfo?: GeometryResult['coordinateInfo'];
  options: Ifc5ExportOptions;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
/** Whether inputs, stamps and type disagree. A `value` fault is a limit of IFC alone, such as a dimension without a measure. */
const isStale = ({ fault }: ExportElement): boolean => fault !== undefined && fault.code !== 'value';
const isProject = (node: ComposedNode): boolean => (node.attributes.get(ATTR.CLASS) as { code?: unknown } | undefined)?.code === 'IfcProject';
const bakedChildren = (node: ComposedNode): [name: string, child: ComposedNode][] => [...node.children].filter(([, child]) => child.attributes.has(BAKED));

/** Whether the element has a mesh that is none of its stored shapes: on its own node, or on a node without a class below it. */
function hasOtherMesh(source: ComposedNode): boolean {
  const nodes = new Set([source]);
  for (const node of nodes) { // grows while it is read
    if (node.attributes.has(ATTR.MESH)) return true;
    for (const child of node.children.values()) {
      if (!child.attributes.has(ATTR.CLASS) && !(node === source && child.attributes.has(BAKED))) nodes.add(child);
    }
  }
  return false;
}

/** `local` placed in `parent`, both with row vectors as `usd::xformop` has them. */
function multiply(local: Matrix, parent: Matrix): Matrix {
  return local.map((row) => [0, 1, 2, 3].map((c) => row.reduce((sum, value, i) => sum + value * parent[i][c], 0)));
}

/** The inverse of an affine matrix, or `undefined` for one that makes things flat. */
function inverse(m: Matrix): Matrix | undefined {
  const cofactor = (r: number, c: number): number => {
    const [r1, r2, c1, c2] = [(r + 1) % 3, (r + 2) % 3, (c + 1) % 3, (c + 2) % 3];
    return m[r1][c1] * m[r2][c2] - m[r1][c2] * m[r2][c1];
  };
  const determinant = m[0][0] * cofactor(0, 0) + m[0][1] * cofactor(0, 1) + m[0][2] * cofactor(0, 2);
  if (!determinant) return undefined;
  const turn = [0, 1, 2].map((r) => [0, 1, 2].map((c) => cofactor(c, r) / determinant));
  const back = [0, 1, 2].map((c) => -(m[3][0] * turn[0][c] + m[3][1] * turn[1][c] + m[3][2] * turn[2][c]));
  return [...turn.map((row) => [...row, 0]), [...back, 1]];
}

/** Uneven directions tell a turned shape from the one before, also where their boxes are the same. */
const DIRECTIONS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 2, 3], [3, -1, 2], [-2, 3, 1]].flatMap((d) => [d, d.map((v) => -v)]);

interface Shape { points: readonly (readonly number[])[]; indices: readonly number[] }

/** How far the faces of the shapes reach in each direction. */
function reach(shapes: readonly Shape[], place: Matrix = IDENTITY): number[] {
  const out = DIRECTIONS.map(() => -Infinity);
  for (const { points, indices } of shapes) {
    for (const index of indices) {
      const point = points[index];
      if (!point) continue;
      const [x, y, z] = point;
      const [px, py, pz] = [0, 1, 2].map((c) => x * place[0][c] + y * place[1][c] + z * place[2][c] + place[3][c]);
      DIRECTIONS.forEach(([dx, dy, dz], i) => { out[i] = Math.max(out[i], px * dx + py * dy + pz * dz); });
    }
  }
  return out;
}

/** Whether `inner` stays within `outer`. Drawn meshes are single precision, and compact ones on a lattice of a millimetre. */
function within(inner: readonly number[], outer: readonly number[]): boolean {
  const size = Math.max(0, ...inner.filter(Number.isFinite).map(Math.abs));
  return inner.every((value, i) => value <= outer[i] + (6e-4 + 5e-7 * size) * DIRECTIONS[i].reduce((sum, v) => sum + Math.abs(v), 0));
}

/** Whether the export draws the stored shape where the source has it: a moved or evaluated one is another shape. */
function drawsStoredShape({ element, source, world }: Pick<Instance, 'element' | 'source' | 'world'>, input: Ifc5ParametricInput, id: number): boolean {
  if (!input.meshes.size) return true;
  const { points, faceVertexIndices: indices } = convertIfc5MeshesToUsd(input.meshes.get(id) ?? [], input.coordinateInfo);
  const drawn = reach([{ points, indices }]);
  const isVisible = (name: string): boolean =>
    (source.children.get(name)?.attributes.get(ATTR.VISIBILITY) as { visibility?: unknown } | undefined)?.visibility !== 'invisible';
  return within(reach(element.meshes.filter(({ name }) => isVisible(name)), world), drawn) && within(drawn, reach(element.meshes, world));
}

/**
 * The colour of the element's own node, for the stored shapes that state none. `undefined` when what is drawn cannot be
 * stated beside the stored shapes, whose checksum covers a colour or a texture of their own.
 */
function presentation(source: ComposedNode, meshes: readonly MeshData[]): Record<string, unknown> | undefined {
  const stored = bakedChildren(source).map(([, child]) => child.attributes);
  if (stored.some((attributes) => attributes.has(IFCX_APPEARANCE)) || meshes.some((mesh) => mesh.texture || mesh.textureRef)) return undefined;
  const isSame = (a: readonly number[], b: readonly number[]): boolean => a.every((value, i) => Math.abs(value - b[i]) < 1e-6);
  const own = stored.filter((attributes) => attributes.has(ATTR.DIFFUSE_COLOR)).map((attributes) =>
    ({ colour: [...attributes.get(ATTR.DIFFUSE_COLOR) as number[], (attributes.get(ATTR.OPACITY) as number | undefined) ?? 1], isShown: attributes.get(ATTR.VISIBILITY) === undefined }));
  if (meshes.length && own.some(({ colour, isShown }) => isShown && !meshes.some((mesh) => isSame(mesh.color, colour)))) return undefined;
  const others = meshes.map(({ color }) => color).filter((colour) => !own.some((stated) => isSame(stated.colour, colour)));
  if (others.some((colour) => !isSame(colour, others[0]))) return undefined;
  if (others.length) {
    const [r, g, b, a] = others[0];
    // An opaque one is stated too where the element would take another opacity from its type or material.
    return { [ATTR.DIFFUSE_COLOR]: [r, g, b], ...(a < 1 || source.attributes.has(ATTR.OPACITY) ? { [ATTR.OPACITY]: a } : {}) };
  }
  return Object.fromEntries([ATTR.DIFFUSE_COLOR, ATTR.OPACITY].filter((key) => source.attributes.has(key)).map((key) => [key, source.attributes.get(key)]));
}

/** Every path that a stored value names with `{ ref }`. */
function* references(value: unknown): Iterable<string> {
  if (!isObject(value)) return;
  for (const [key, member] of Object.entries(value)) {
    if (key === 'ref' && typeof member === 'string') yield member;
    else yield* references(member);
  }
}

/** The paths of what the session changed. */
function editedPaths({ entities }: IfcDataStore, view: MutablePropertyView | null): Set<string> {
  const paths = new Set<string>();
  for (const id of view?.getEditedEntityIds?.() ?? []) if (view?.getEffectiveChanges?.(id).length) paths.add(entities.getGlobalId(id));
  return paths;
}

/** The placement of every element and spatial node, and of none whose own or whose parent's cannot be read. */
function placements(spatial: readonly ExportSpatialNode[], elements: readonly ExportElement[]): Map<ExportSpatialNode | ExportElement, Matrix> {
  const placed = new Map<ExportSpatialNode | ExportElement, Matrix>();
  const place = (node: ExportSpatialNode | ExportElement, above: ExportSpatialNode | ExportElement | undefined): void => {
    const parent = above ? placed.get(above) : IDENTITY;
    if (node.matrix && parent) placed.set(node, multiply(node.matrix, parent));
  };
  for (const node of spatial) place(node, node.parent); // parents come first in both lists
  for (const element of elements) place(element, element.host ?? element.spatial);
  return placed;
}

/** The instances of an IFCX source that one export writes with their parametric data. */
export class Ifc5ParametricData {
  private readonly instances = new Map<number, Instance>();
  private readonly records = new Map<string, IfcxNode[]>();
  /** Paths of the nodes that go over as they are. */
  private readonly copied = new Set<string>();
  private readonly written: ReadonlySet<string>;
  private readonly file: IfcxFile | null = null;
  private project: ComposedNode | undefined;

  constructor(private readonly input: Ifc5ParametricInput) {
    const { dataStore, maps, options } = input;
    this.written = new Set([maps.rootPath, ...maps.entityUuids.values()]);
    // Without the shapes or the values there is nothing the stamps could fit, and a changes-only file leaves them in the source.
    if (!dataStore.derivedEntities?.parametric?.size || options.changesOnly || options.includeGeometry === false
      || options.includeProperties === false || options.onlyTreeEntities === false) return;
    this.file = ifcxSourceFile(dataStore);
    const composed = this.file && composeIfcxStore(dataStore);
    if (this.file && composed && [...composed.values()].some(isProject)) this.collect(this.file, composed);
  }

  /** Whether the element is written with its parametric data. */
  has(id: number): boolean {
    return this.instances.has(id);
  }

  private collect(file: IfcxFile, composed: ReadonlyMap<string, ComposedNode>): void {
    const { dataStore, view, maps } = this.input;
    for (const record of file.data) {
      const same = this.records.get(record.path);
      if (same) same.push(record);
      else this.records.set(record.path, [record]);
    }
    const scene = readExportScene([file]);
    const project = composed.get(scene.projectPath);
    // The definitions hang below the project. A placement there or above would move what an export has at absolute coordinates.
    if (!project || !this.written.has(project.path) || project.attributes.has(ATTR.TRANSFORM)
      || [...composed.values()].some((node) => node.attributes.has(ATTR.TRANSFORM) && [...node.children.values()].includes(project))) return;
    const ids = new Map<string, number>();
    for (const [id, path] of sourceGlobalIds(dataStore)) if (!ids.has(path)) ids.set(path, id);
    const edited = editedPaths(dataStore, view);
    const refused = new Set(scene.issues.filter(({ code }) => REFUSED.has(code)).map(({ path }) => path));
    const placed = placements(scene.spatial, scene.elements);
    const incomplete = new Set<ExportElement>();
    // Hosts come last: without a part that its definition made, the stamps of a host say more than the file has.
    for (const element of [...scene.elements].reverse()) {
      const id = ids.get(element.path), source = composed.get(element.path), world = placed.get(element);
      let instance: Instance | undefined;
      if (id !== undefined && source && world && inverse(world) && maps.entityUuids.get(id) === element.path
        && !isStale(element) && !incomplete.has(element)
        && ![source, ...bakedChildren(source).map(([, child]) => child)].some(({ path }) => refused.has(path) || edited.has(path))) {
        instance = this.instance(element, source, world, composed, edited, this.input.meshes.get(id) ?? []);
      }
      if (id === undefined || !instance || !drawsStoredShape(instance, this.input, id)) {
        if (element.generated && element.host) incomplete.add(element.host);
      } else if (dataStore.derivedEntities?.parametric?.has(id) || bakedChildren(instance.source).length) {
        this.instances.set(id, instance);
      }
    }
    if (!this.instances.size) return;
    this.project = project;
    for (const { source, inherits } of this.instances.values()) for (const path of this.needs(source, inherits, composed, edited) ?? []) this.copied.add(path);
    for (const document of this.documents(project)) this.copied.add(document[1].path);
  }

  /** What the element has in the new file, or `undefined` when that would not read as in the source. */
  private instance(
    element: ExportElement, source: ComposedNode, world: Matrix, composed: ReadonlyMap<string, ComposedNode>, edited: ReadonlySet<string>,
    meshes: readonly MeshData[],
  ): Instance | undefined {
    if (hasOtherMesh(source)) return undefined; // only the stored shapes go over
    const attributes = this.stated(source.path);
    const edges = Object.entries(source.inherits ?? {}).filter(([name, target]) => name === 'material' || target === element.typePath);
    const inherits = edges.length ? Object.fromEntries(edges) : undefined;
    // Every value is the element's own or that of its type or material. One from elsewhere would be missing.
    const isKept = (key: string): boolean => Object.hasOwn(attributes, key) || edges.some(([, target]) => composed.get(target)?.attributes.has(key));
    for (const key of source.attributes.keys()) if (key.startsWith(PARAM) && !isKept(key)) return undefined;
    const colour = presentation(source, meshes);
    return colour && this.needs(source, inherits, composed, edited) && { element, source, world, attributes, colour, inherits };
  }

  /** The parametric data the records of a node state themselves, a `null` that removes an inherited value included. */
  private stated(path: string): Record<string, unknown> {
    const entries = (this.records.get(path) ?? []).flatMap(({ attributes }) => Object.entries(attributes ?? {}));
    return Object.fromEntries(entries.filter(([key]) => key.startsWith(PARAM)));
  }

  /** The nodes an instance needs beside its own: shapes, materials and the type. `undefined` when one cannot go over as it is. */
  private needs(
    source: ComposedNode, inherits: Record<string, string> | undefined, composed: ReadonlyMap<string, ComposedNode>, edited: ReadonlySet<string>,
  ): Set<string> | undefined {
    const paths = new Set([...bakedChildren(source).map(([, child]) => child.path), ...Object.values(inherits ?? {})]);
    for (const [key, value] of source.attributes) {
      if (!key.startsWith(PARAM) || key === DERIVED) continue;
      for (const path of references(value)) {
        if (!this.records.has(path) || this.written.has(path)) continue;
        if (composed.get(path)?.attributes.has(ATTR.CLASS)) return undefined; // an element that is not in the file
        paths.add(path);
      }
    }
    for (const path of paths) { // grows while it is read
      const node = composed.get(path);
      if (!node || !this.records.has(path) || this.written.has(path) || edited.has(path) || node.children.size) return undefined;
      for (const target of Object.values(node.inherits ?? {})) paths.add(target);
    }
    return paths;
  }

  private documents(project: ComposedNode): [name: string, node: ComposedNode][] {
    return [...project.children].filter(([, { path, attributes, children }]) =>
      DOCUMENTS.some((key) => attributes.has(key)) && !children.size && this.records.has(path) && !this.written.has(path));
  }

  /** Put the data of an instance on its node, in place of the geometry of the export. */
  write(id: number, node: IfcxNodeOutput, attributes: Record<string, unknown>): void {
    const instance = this.instances.get(id);
    if (!instance) return;
    Object.assign(attributes, instance.colour, instance.attributes);
    if (instance.inherits) node.inherits = { ...instance.inherits };
    // A part is known by its name in the source, and the record names the shapes.
    const children: Record<string, string | null> = Object.create(null);
    for (const [name, child] of bakedChildren(instance.source)) children[name] = child.path;
    const names = new Map([...instance.source.children].map(([name, child]) => [child.path, name]));
    const listed = Object.entries(node.children ?? {});
    for (const [, path] of listed) if (path !== null && names.has(path)) children[names.get(path)!] = path;
    for (const [name, path] of listed) {
      if (path !== null && names.has(path)) continue;
      let free = name;
      while (Object.hasOwn(children, free)) free += '_';
      children[free] = path;
    }
    if (Object.keys(children).length) node.children = children;
  }

  /** Place the instances and add the nodes they need. Returns the schemas of the new keys and the number of shapes. */
  finish(nodes: IfcxNodeOutput[], emitted: ReadonlyMap<number, IfcxNodeOutput>): { schemas: IfcxFile['schemas']; meshCount: number } {
    if (!this.project || !this.file) return { schemas: {}, meshCount: 0 };
    for (const [parent, children] of this.input.maps.childrenOf) {
      for (const child of children) this.place(emitted.get(child), this.instances.get(child), parent === undefined ? undefined : this.instances.get(parent));
    }
    const { path } = this.project;
    const project = nodes.find((node) => node.path === path && node.attributes?.[ATTR.CLASS]);
    if (project) {
      Object.assign(project.attributes ??= {}, this.stated(path));
      project.children ??= Object.create(null) as Record<string, string | null>;
      for (const [name, child] of this.documents(this.project)) project.children[name] = child.path;
    }
    const copies = [...this.copied].flatMap((copied) => this.records.get(copied) ?? []);
    for (const copy of copies) nodes.push(copy);
    const keys = [...copies.map(({ attributes }) => attributes), this.stated(path), ...[...this.instances.values()].map(({ attributes }) => attributes)]
      .flatMap((attributes) => Object.keys(attributes ?? {}));
    const isShape = (copied: string): boolean => Boolean(this.records.get(copied)?.some(({ attributes }) => attributes?.[ATTR.MESH]));
    return { schemas: this.schemas(keys, this.file.schemas ?? {}), meshCount: [...this.copied].filter(isShape).length };
  }

  /** What the source declares of the keys, with what those declarations name. The official schemas are imported. */
  private schemas(keys: readonly string[], declared: IfcxFile['schemas']): IfcxFile['schemas'] {
    const out: IfcxFile['schemas'] = {};
    const wanted = new Set(keys);
    for (const key of wanted) {
      if (/^(?:bsi::ifc|usd)::/.test(key) || !Object.hasOwn(declared, key)) continue;
      out[key] = declared[key];
      for (const base of declared[key].value?.inherits ?? []) wanted.add(base);
    }
    return out;
  }

  /** The export writes shapes at absolute coordinates, but what hangs below a placed instance is moved with it. */
  private place(node: IfcxNodeOutput | undefined, own: Instance | undefined, parent: Instance | undefined): void {
    if (!node || (!own && !parent)) return;
    const isOfHost = own && parent && own.element.host === parent.element;
    const transform = isOfHost ? own.element.matrix : parent ? multiply(own?.world ?? IDENTITY, inverse(parent.world)!) : own?.world;
    (node.attributes ??= {})[ATTR.TRANSFORM] = { transform };
  }
}
