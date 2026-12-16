/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EXTRAS_KEY } from './glb-format.js';
import { contextObject as object, finiteTriplet, SiteContextFormatError } from './glb-validation.js';

function indices(value: unknown, size: number, name: string): number[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= size)) {
    throw new SiteContextFormatError(`${name} must reference existing nodes`);
  }
  return value as number[];
}

/** The supported context graph is one untransformed root, layer groups and feature leaves. */
export function validateContextGraph(value: unknown, layers: unknown, origin: [number, number, number]): void {
  const json = object(value, 'glTF');
  if (json.animations !== undefined || json.skins !== undefined || json.extensions !== undefined) throw new SiteContextFormatError('context GLB does not support animations, skins or root extensions');
  if (!Array.isArray(json.nodes) || !Array.isArray(layers) || !Array.isArray(json.scenes) || json.scenes.length !== 1 || (json.scene !== undefined && json.scene !== 0)) {
    throw new SiteContextFormatError('context GLB requires one scene with a root and layer groups');
  }
  if (layers.length > 4 || json.nodes.length > 300_005) throw new SiteContextFormatError('context graph exceeds its node/layer budget');
  const nodes = json.nodes.map((n) => object(n, 'glTF node'));
  const scene = object(json.scenes[0], 'glTF scene');
  const roots = indices(scene.nodes, nodes.length, 'scene nodes');
  if (roots.length !== 1) throw new SiteContextFormatError('context scene must have exactly one root');
  const root = roots[0];
  const groups = layers.map((l) => object(l, 'layer').node);
  const rootChildren = indices(nodes[root].children, nodes.length, 'root children');
  if (rootChildren.length !== groups.length || groups.some((group, i) => group !== rootChildren[i])) {
    throw new SiteContextFormatError('scene root must contain exactly the declared layer groups');
  }
  const roles = new Map<number, 'root' | 'group' | 'feature'>([[root, 'root']]);
  for (const group of rootChildren) {
    if (roles.has(group)) throw new SiteContextFormatError('context node has repeated graph ownership');
    roles.set(group, 'group');
    for (const feature of indices(nodes[group].children, nodes.length, 'layer children')) {
      if (roles.has(feature)) throw new SiteContextFormatError('context node has repeated graph ownership');
      roles.set(feature, 'feature');
    }
  }
  if (roles.size !== nodes.length) throw new SiteContextFormatError('context graph contains undeclared nodes');
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.skin !== undefined || node.weights !== undefined || node.extensions !== undefined) throw new SiteContextFormatError('unsupported node deformation or extension');
    if (node.matrix !== undefined || node.rotation !== undefined || node.scale !== undefined) {
      throw new SiteContextFormatError('unsupported glTF node matrix, rotation or scale');
    }
    const translation = node.translation ?? [0, 0, 0];
    finiteTriplet(translation, 'node translation');
    const extras = node.extras === undefined ? undefined : object(node.extras, 'node extras')[EXTRAS_KEY];
    if (roles.get(i) !== 'feature') {
      if (extras !== undefined || node.mesh !== undefined || translation.some((n) => n !== 0)) {
        throw new SiteContextFormatError('root/group nodes cannot carry feature data, meshes or translations');
      }
      continue;
    }
    if (indices(node.children, nodes.length, 'feature children').length !== 0) throw new SiteContextFormatError('feature nodes must be leaves');
    const feature = object(extras, 'feature extras');
    if (feature.origin !== undefined) {
      finiteTriplet(feature.origin, 'feature origin');
      const expected = [feature.origin[0] - origin[0], feature.origin[2] - origin[2], -(feature.origin[1] - origin[1])];
      finiteTriplet(expected, 'feature translation');
      if (!expected.every((n, k) => n === translation[k])) throw new SiteContextFormatError('feature origin and node translation disagree');
    } else {
      finiteTriplet([origin[0] + translation[0], origin[1] - translation[2], origin[2] + translation[1]], 'resolved feature origin');
    }
  }
}
