/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Hover facts. Baked groups carry, per vertex, which element of the IFC file they came from (`_part`). */
import { BufferAttribute, InterleavedBufferAttribute, Mesh, Object3D } from 'three';
import type { IfcFact, LevelContext } from '../../contract.js';

interface ModelFile {
  elements: Array<IfcFact & { storey?: string; objectType?: string; material?: string }>;
  spaces: IfcFact[];
}

export interface Facts {
  describe(object: Object3D, face: number): IfcFact | null;
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;

const partOf = (mesh: Mesh): Attribute | undefined => mesh.geometry.getAttribute('_part') ?? mesh.geometry.getAttribute('_PART');

/** `parts[i]` is the expressId behind part number i; 0 stands for furniture, which is not in the model. */
export async function loadFacts(context: LevelContext, parts: readonly number[]): Promise<Facts> {
  const response = await fetch(context.asset('model/terrace.json'), { signal: context.signal });
  if (!response.ok) throw new Error(`terrace.json: ${response.status}`);
  const file = (await response.json()) as ModelFile;
  const known = new Map<number, IfcFact>([...file.elements, ...file.spaces].map((e) => [e.expressId, e]));
  return {
    describe(object, face) {
      if (!(object instanceof Mesh)) return null;
      const attribute = partOf(object);
      if (!attribute) return null;
      const index = object.geometry.index;
      const vertex = index ? index.getX(face * 3) : face * 3;
      const id = parts[Math.round(attribute.getX(vertex))];
      const element = id ? known.get(id) : undefined;
      if (!element) return null;
      const { expressId, type, name, globalId, properties } = element;
      return { expressId, type, name, globalId, properties };
    },
  };
}
