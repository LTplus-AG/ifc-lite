/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The bolt head as our kernel tessellated it, and what the IFC file says about it. */
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { IfcFact, LevelContext } from '../../contract.js';

type Triple = [number, number, number];

/** Written by world/blender/mesh_kernel.mjs: millimetres in the bolt's own frame. */
export interface HeadFile {
  quality: string;
  heroVertex: number;
  head: { vertices: Triple[]; triangles: Triple[] };
}

async function json<T>(context: LevelContext, path: string): Promise<T> {
  const response = await fetch(context.asset(path), { signal: context.signal });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

export const loadHead = (context: LevelContext): Promise<HeadFile> => json<HeadFile>(context, 'mesh/head.json');

/** One flat normal per triangle: the kernel's triangles exactly, in its order, so a face index is a triangle index. */
export function headGeometry({ head }: HeadFile): BufferGeometry {
  const count = head.triangles.length * 9;
  const position = new Float32Array(count);
  const normal = new Float32Array(count);
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  head.triangles.forEach((triangle, t) => {
    const corners = triangle.map((i) => head.vertices[i]);
    a.set(...corners[0]);
    b.set(...corners[1]).sub(a);
    c.set(...corners[2]).sub(a);
    b.cross(c).normalize();
    corners.forEach((p, k) => {
      position.set(p, t * 9 + k * 3);
      normal.set([b.x, b.y, b.z], t * 9 + k * 3);
    });
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  return geometry;
}

interface StepLine {
  line: number;
  expressId: number;
  type: string;
  text: string;
}

export interface Facts {
  bolt: IfcFact;
  washer: IfcFact | null;
  faceSet: StepLine;
  heroVertex: StepLine;
}

interface ModelFile {
  step: Partial<Record<string, StepLine>>;
  elements: Array<IfcFact & { objectType?: string; material?: string }>;
}

const toFact = (element: ModelFile['elements'][number]): IfcFact => ({
  expressId: element.expressId,
  type: element.type,
  name: element.name,
  globalId: element.globalId,
  properties: [
    ...(element.objectType ? [{ set: element.type, name: 'ObjectType', value: element.objectType }] : []),
    ...(element.properties ?? []),
  ],
});

/** Ids and lines of the hero bolt from the building's own file. They move with every build, so they are read, not known. */
export async function loadFacts(context: LevelContext): Promise<Facts> {
  const model = await json<ModelFile>(context, 'model/terrace.json');
  const { bolt, faceSet, heroVertex } = model.step;
  const element = model.elements.find((e) => e.expressId === bolt?.expressId);
  if (!element || !faceSet || !heroVertex) throw new Error('terrace.json does not name the hero bolt');
  const washer = model.elements.find((e) => e.name === `${element.name} Washer`);
  return { bolt: toFact(element), washer: washer ? toFact(washer) : null, faceSet, heroVertex };
}
