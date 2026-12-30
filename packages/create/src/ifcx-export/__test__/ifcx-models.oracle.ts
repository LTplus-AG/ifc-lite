/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Small IFCX models for the export tests, and a reader for what the export writes. */

import { createHash } from 'node:crypto';
import { uuidV5 } from '@ifc-lite/encoding';
import { readFileSync } from 'node:fs';
import { IDENTITY_NAMESPACE, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { EntityExtractor, IfcParser } from '@ifc-lite/parser';

export const PROJECT = '00000000-0000-4000-8000-000000000001';

type Rows = number[][];

export interface NodeOptions {
  children?: Record<string, string>;
  inherits?: Record<string, string>;
  transform?: Rows;
  mesh?: boolean;
  attributes?: Record<string, unknown>;
}

/** Four triangles around a corner, no two axes alike, so that a wrong axis or winding shows. */
export const TETRAHEDRON = {
  points: [[0, 0, 0], [1, 0, 0], [0, 2, 0], [0, 0, 3]],
  faceVertexIndices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2],
};

export function node(path: string, className: string | undefined, { children, inherits, transform, mesh, attributes }: NodeOptions = {}): IfcxNode {
  return {
    path, ...(children && { children }), ...(inherits && { inherits }),
    attributes: {
      ...(className && { 'bsi::ifc::class': { code: className } }),
      ...(transform && { 'usd::xformop': { transform } }),
      ...(mesh && { 'usd::usdgeom::mesh': TETRAHEDRON }),
      ...attributes,
    },
  };
}

export function model(data: IfcxNode[], id = 'model'): IfcxFile {
  return {
    header: { id, ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'tester', timestamp: '2026-01-02T03:04:05Z' },
    imports: [], schemas: {}, data,
  };
}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  return `{${Object.entries(value).filter(([, member]) => member !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, member]) => `${JSON.stringify(key)}:${canonical(member)}`).join()}}`;
};
export const digestOf = (value: unknown): string => `sha256-${createHash('sha256').update(canonical(value)).digest('hex')}`;

const portsDigest = (ports: unknown): string => digestOf({ v: 'ifcx-param-ports/1', ports });

/** The catalogue example of ifcx-param, filling in port digests only for versions that predate them. */
export function catalogExample(): IfcxFile {
  const file = JSON.parse(readFileSync(new URL('../../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8')) as IfcxFile;
  for (const { attributes } of file.data) {
    const record = attributes?.['ifcxparam::derived'] as Record<string, unknown> | undefined;
    if (record?.ports) record.portsDigest ??= portsDigest(record.ports);
  }
  return file;
}

const REF = 'ifcxparam::ref';
const MESH = 'usd::usdgeom::mesh';

export interface Definition {
  id: string;
  version: string;
  inputs: Record<string, unknown>;
  properties?: Record<string, unknown>;
  representations?: object[];
}

/**
 * The file as a bake leaves it. Every type gets a pin, and every occurrence of one a derived record: its own mesh and
 * those of its children become baked nodes under their digests, and `ports` by the path of the occurrence get theirs.
 * A type that `definitions` names by its path is pinned to that document, which the file then holds.
 */
export function baked(
  { data, ...file }: IfcxFile, definitions: Record<string, Definition> = {}, ports: Record<string, Record<string, unknown>> = {},
): IfcxFile {
  const nodes = structuredClone(data);
  const byPath = new Map(nodes.map(entry => [entry.path, entry]));
  const occurrences = nodes.flatMap(entry => {
    const [, target] = Object.entries(entry.inherits ?? {}).find(([edge]) => edge.endsWith('Type')) ?? [];
    const type = target ? byPath.get(target) : undefined;
    return type ? [{ entry, type }] : [];
  });
  const added = new Map<string, IfcxNode>();
  for (const { type } of occurrences) type.attributes = { [REF]: { definition: 'example.org/thing@1.0.0', digest: `sha256-${'0'.repeat(64)}` }, ...type.attributes };
  for (const [path, definition] of Object.entries(definitions)) {
    const digest = digestOf(definition);
    const at = `definition-${digest}`;
    added.set(at, { path: at, attributes: { 'ifcxparam::definition': canonical(definition) } });
    const project = nodes.find(({ attributes }) => (attributes?.['bsi::ifc::class'] as { code: string } | undefined)?.code === 'IfcProject')!;
    project.children = { ...project.children, [`definition:${digest.slice(7)}`]: at };
    byPath.get(path)!.attributes![REF] = { definition: `${definition.id}@${definition.version}`, digest };
  }
  for (const { entry, type } of occurrences) {
    const outputDigest: Record<string, string> = {};
    const bake = (name: string, mesh: unknown, inherits: IfcxNode['inherits'] = {}): void => {
      const attributes = { [MESH]: mesh };
      const digest = outputDigest[name] = digestOf({ attributes, inherits });
      const path = uuidV5(IDENTITY_NAMESPACE, `baked/${digest}`);
      added.set(path, { path, inherits, attributes: { ...attributes, 'ifcxparam::baked': { outputDigest: digest } } });
      entry.children = { ...entry.children, [name]: path };
    };
    for (const [name, path] of Object.entries(entry.children ?? {})) {
      const child = path ? byPath.get(path) : undefined;
      if (child?.attributes?.[MESH] && !child.attributes['bsi::ifc::class']) bake(name, child.attributes[MESH], child.inherits);
    }
    const { [MESH]: mesh, ...attributes } = entry.attributes ?? {};
    if (mesh) bake('Body', mesh);
    const inputs = Object.fromEntries(Object.entries({ ...type.attributes, ...attributes })
      .filter(([key]) => /^ifcxparam::(ref$|row$|value::|slot::|bind::)/.test(key)));
    const own = ports[entry.path];
    entry.attributes = { ...attributes, 'ifcxparam::derived': {
      language: 'ifcx-param/1.0', inputsHash: digestOf({ v: 'ifcx-param-inputs/1', attributes: inputs }), outputDigest,
      // These projects omit the profile, so a 0.6 writer stamps the default Body selection.
      bakeProfileDigest: digestOf({ v: 'ifcx-param-profile/1', bakeProfile: { representations: ['Body'] } }),
      dependencies: { definition: (type.attributes![REF] as { digest: string }).digest, uses: {}, packages: {} },
      ...(own && { ports: own, portsDigest: portsDigest(own) }),
    } };
  }
  return { ...file, data: [...nodes, ...added.values()] };
}

/** Rows of a row-vector transform: the images of x, y and z, and the translation. */
export const rows = (x: number[], y: number[], z: number[], t: number[]): Rows => [[...x, 0], [...y, 0], [...z, 0], [...t, 1]];
export const moved = (...t: number[]): Rows => rows([1, 0, 0], [0, 1, 0], [0, 0, 1], t);

export interface ReadEntity {
  id: number;
  type: string;
  attributes: unknown[];
}

export interface ReadModel {
  of(type: string): ReadEntity[];
  get(id: unknown): ReadEntity;
}

/** Read a STEP file with the parser of this repository. */
export async function readBack(content: string): Promise<ReadModel> {
  const bytes = new TextEncoder().encode(content);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const extractor = new EntityExtractor(store.source);
  const get = (id: unknown): ReadEntity => {
    // @raw-entity-enumeration-ok a test reads back a file it has just written, which has no edits
    const entry = typeof id === 'number' ? store.entityIndex.byId.get(id) : undefined;
    const entity = entry && extractor.extractEntity(entry);
    if (!entity) throw new Error(`no entity #${String(id)}`);
    return { id: entity.expressId, type: entity.type.toUpperCase(), attributes: entity.attributes };
  };
  // @raw-entity-enumeration-ok a test reads back a file it has just written, which has no edits
  return { get, of: type => (store.entityIndex.byType.get(type.toUpperCase()) ?? []).map(get) };
}

const numbers = (value: unknown): number[] => (value as unknown[]).map(Number);
const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The triangles of a product in world coordinates, by the rules of IFC and not by those of the exporter. */
export function worldTriangles(file: ReadModel, product: ReadEntity): number[][][] {
  const [placement, shape] = product.attributes.slice(5, 7);
  const toWorld = (at: unknown, point: number[]): number[] => {
    if (at === null || at === undefined) return point;
    const [parent, axes] = file.get(at).attributes;
    const [location, axis, ref] = file.get(axes).attributes;
    const direction = (id: unknown, otherwise: number[]): number[] => (id == null ? otherwise : numbers(file.get(id).attributes[0]));
    const z = direction(axis, [0, 0, 1]);
    const x = direction(ref, [1, 0, 0]);
    const y = cross(z, x);
    const origin = numbers(file.get(location).attributes[0]);
    return toWorld(parent, [0, 1, 2].map(i => origin[i] + point[0] * x[i] + point[1] * y[i] + point[2] * z[i]));
  };
  const triangles: number[][][] = [];
  const collect = (representation: ReadEntity): void => {
    for (const item of representation.attributes[3] as number[]) {
      const entity = file.get(item);
      if (entity.type === 'IFCMAPPEDITEM') {
        collect(file.get(file.get(entity.attributes[0]).attributes[1]));
        continue;
      }
      const points = (file.get(entity.attributes[0]).attributes[0] as unknown[]).map(numbers);
      for (const triangle of entity.attributes[3] as unknown[]) {
        triangles.push(numbers(triangle).map(index => toWorld(placement, points[index - 1])));
      }
    }
  };
  for (const representation of file.get(shape).attributes[2] as number[]) collect(file.get(representation));
  return triangles;
}

/** Volume inside the triangles, negative when they face inwards. */
export function volume(triangles: number[][][]): number {
  return triangles.reduce((sum, [a, b, c]) => {
    const n = cross(b, c);
    return sum + (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
  }, 0);
}

/** What the catalogue example lacks: missing levels, a mirrored host, own geometry, a space that is left out and mandatory enumerations. */
export const house = (): IfcxFile => baked(model([
  node(PROJECT, 'IfcProject', { children: { Loose: 'loose', House: 'house' } }),
  node('loose', 'IfcFurniture', { mesh: true }),
  node('house', 'IfcBuilding', { children: { Ground: 'ground' } }),
  node('ground', 'IfcBuildingStorey', { transform: moved(0, 0, 0.5), children: { Room: 'room', Wall: 'wall' } }),
  node('room', 'IfcSpace', { children: { Chair: 'chair' } }),
  node('chair', 'IfcFurniture', { inherits: { furnitureType: 'chairType' }, mesh: true }),
  node('wall', 'IfcWall', { transform: rows([-1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 2, 0]), mesh: true, children: { Door: 'door', Window: 'window' } }),
  node('door', 'IfcDoor', { inherits: { doorType: 'doorTypeNode' }, mesh: true, attributes: { 'ifcxparam::ifc': { occurrence: { OverallHeight: 2, OverallWidth: 1 } } } }),
  node('window', 'IfcWindow', { inherits: { windowType: 'windowTypeNode' }, mesh: true }),
  node('chairType', 'IfcFurniture'), node('doorTypeNode', 'IfcDoor'), node('windowTypeNode', 'IfcWindow'),
]));
