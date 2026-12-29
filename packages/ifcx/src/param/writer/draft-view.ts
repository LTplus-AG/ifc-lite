/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an editor needs to show a draft of parametric objects without composing the whole model again: what can be
 * placed and where, where the objects of the draft stand, and a small file that holds these objects and nothing else.
 */

import { IFCX_VERSION } from '@ifc-lite/data';
import { ATTR, type IfcxFile } from '../../types.js';
import { PARAM_REF, paramRecord } from '../inputs-hash.js';
import { typePathOf } from '../type-node.js';
import type { ParamDraftContent, ParamPoint } from './draft-ops.js';
import { DraftScene, pinnedDefinition } from './draft-scene.js';
import { inStorey, parentOf as parentIn } from './placement.js';
import { multiply, type Matrix } from '../matrix.js';
import { rotationOf, transformOf } from './transform.js';

export interface ParamDraftStorey {
  path: string;
  name: string | null;
  /** Its placement in the file: metres, Z up, a point as a row before the matrix. */
  transform: Matrix;
}

export interface ParamDraftObject {
  path: string;
  name: string | null;
  /** Whether the draft placed it. */
  isNew: boolean;
  deleted: boolean;
  /** Path of its type, and of the storey it is in, also when something else in the storey holds it. */
  type?: string;
  storey?: string;
  /** Metres in the frame of `storey`, or in that of the file without one. */
  position: ParamPoint;
  /** Degrees about the vertical axis. Undefined for an object that is tilted, scaled or mirrored. */
  rotation?: number;
}

export interface ParamDraftView {
  storeys: ParamDraftStorey[];
  /** Types an object can be placed of. */
  types: { path: string; name: string | null; definition: string }[];
  /** Definitions of the file, as `<id>@<version>`. */
  definitions: string[];
  /** The objects asked for, in that order. */
  objects: ParamDraftObject[];
  /** Those that are not deleted, where the draft has them, as a file of their own. */
  file: IfcxFile;
}

function nameOf(attributes: Readonly<Record<string, unknown>>, edge?: string): string | null {
  const name = ['Name', 'TypeName'].map(key => attributes[`${ATTR.PROP_PREFIX}${key}`]).find(value => typeof value === 'string' && value);
  return typeof name === 'string' ? name : edge ?? null;
}

/** Reads the draft as it stands. `paths` are the objects to show. */
export function viewParamDraft(content: ParamDraftContent, paths: readonly string[]): ParamDraftView {
  const scene = new DraftScene(content.stack, content);
  const parentOf = (path: string) => parentIn(scene, path);
  const edgeTo = (parent: string, path: string) => Object.entries(scene.get(parent)!.children).find(([, child]) => child === path)?.[0];

  function placement(path: string): Matrix {
    let matrix = transformOf(scene.get(path)?.attributes ?? {});
    const seen = new Set([path]);
    for (let parent = parentOf(path); parent !== undefined && !seen.has(parent); parent = parentOf(parent)) {
      seen.add(parent);
      matrix = multiply(matrix, transformOf(scene.get(parent)!.attributes));
    }
    return matrix;
  }

  const storeys: ParamDraftStorey[] = [];
  const types: ParamDraftView['types'] = [];
  const definitions = new Set<string>();
  for (const path of scene.paths()) {
    const { attributes } = scene.get(path)!;
    const code = scene.classOf(path);
    if (!code) continue;
    const parent = code === 'IfcBuildingStorey' ? parentOf(path) : undefined;
    if (parent !== undefined) {
      storeys.push({ path, name: nameOf(attributes, edgeTo(parent, path)), transform: placement(path) });
    }
    const definition = pinnedDefinition(attributes[PARAM_REF]);
    if (definition && !scene.parentsOf(path).size) {
      types.push({ path, name: nameOf(attributes), definition });
    }
  }
  for (const json of scene.documents()) {
    const { kind, id, version } = paramRecord(JSON.parse(json)) ?? {};
    if (kind === 'definition' && typeof id === 'string' && typeof version === 'string') definitions.add(`${id}@${version}`);
  }

  const objects = paths.map((path): ParamDraftObject => {
    const node = scene.get(path);
    if (!node) return { path, name: null, isNew: scene.isNew(path), deleted: true, position: [0, 0, 0] };
    const { storey, placement: own } = inStorey(scene, path);
    const [parent, rotation] = [parentOf(path), rotationOf(own)];
    const inherits = Object.fromEntries(Object.entries(node.inherits).filter((edge): edge is [string, string] => edge[1] !== null));
    const type = typePathOf({ path, attributes: new Map(Object.entries(node.attributes)), children: new Map(), inherits });
    return {
      path, name: nameOf(node.attributes, parent && edgeTo(parent, path)), isNew: scene.isNew(path), deleted: false,
      position: [own[3][0], own[3][1], own[3][2]],
      ...(rotation !== undefined && { rotation }), ...(type !== undefined && { type }), ...(storey !== undefined && { storey }),
    };
  });
  return {
    storeys, types, definitions: [...definitions].sort(), objects,
    file: {
      header: { id: 'draft', ifcxVersion: IFCX_VERSION, dataVersion: '1.0.0', author: '', timestamp: '' }, imports: [], schemas: {},
      data: scene.extract(objects.filter(({ deleted }) => !deleted).map(({ path }) => path)),
    },
  };
}
