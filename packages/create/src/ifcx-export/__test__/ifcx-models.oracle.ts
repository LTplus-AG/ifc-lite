/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Small IFCX models for the export tests, and a reader for what the export writes. */

import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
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
    const entry = typeof id === 'number' ? store.entityIndex.byId.get(id) : undefined;
    const entity = entry && extractor.extractEntity(entry);
    if (!entity) throw new Error(`no entity #${String(id)}`);
    return { id: entity.expressId, type: entity.type.toUpperCase(), attributes: entity.attributes };
  };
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
