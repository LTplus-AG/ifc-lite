// SPDX-License-Identifier: MPL-2.0
import { uuidV5 } from '@ifc-lite/encoding';
import type { ComposedNode } from '../types.js';
import { CarrierError, PARAM_BAKED, PARAM_REF, paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalBytes, jcsCanonicalString } from './jcs.js';
import { IDENTITY_NAMESPACE } from './generated-use.js';

// Keep provenance private and scoped to the lifetime of the composed node.
// Equal values are still separate opinions, so comparing values loses information.
export const missingReferences = new WeakSet<ComposedNode>();
const own = new WeakMap<object, ReadonlySet<string>>();
export function rememberOwn(node: object, attributes: Record<string, unknown>) {
  own.set(node, new Set(Object.keys(attributes).filter((key) => attributes[key] !== null)));
}
export function transferOwn(source: object, target: ComposedNode) {
  const keys = own.get(source);
  if (keys) own.set(target, keys);
}

const MAX_CARRIER_WORK = 65_536;
const resolved = /^ifcxparam::(?:ref$|row$|catalog$|(?:value|slot|bind)::)/;
export function carrier(node: ComposedNode, scene: ReadonlyMap<string, ComposedNode>) {
  const keys = own.get(node);
  if (!node.inherits) return { attributes: node.attributes };
  let type: ComposedNode | undefined;
  const visited = new Set<ComposedNode>();
  const queue = [node];
  let work = 0;
  for (const current of queue) {
    if (visited.has(current)) continue;
    visited.add(current);
    const supplied = new Set<string>();
    for (const [edge, path] of Object.entries(current.inherits ?? {})) {
      if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', node.path);
      const parent = scene.get(path);
      if (current === node && edge.endsWith('Type')) {
        if (type || !parent || missingReferences.has(parent)) throw new CarrierError('invalidTypeEdge', edge);
        type = parent;
      }
      if (!parent) continue;
      queue.push(parent);
      for (const key of parent.attributes.keys()) {
        if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', node.path);
        if (!resolved.test(key)) continue;
        if (supplied.has(key)) throw new CarrierError('inheritsConflict', key);
        supplied.add(key);
      }
    }
  }
  if (!keys) throw new CarrierError('unverified', node.path);
  if (
    type?.attributes.has(PARAM_REF) &&
    keys.has(PARAM_REF) &&
    jcsCanonicalString(type.attributes.get(PARAM_REF)) !== jcsCanonicalString(node.attributes.get(PARAM_REF))
  ) {
    throw new CarrierError('typeOverride', PARAM_REF);
  }
  const attributes = new Map(node.attributes);
  for (const key of attributes.keys()) {
    if (resolved.test(key) && key !== PARAM_REF && !keys.has(key) && !type?.attributes.has(key)) {
      attributes.delete(key);
    }
  }
  return { attributes, typedOwn: type ? keys : undefined };
}

export function bakedIdentity(payload: {
  attributes: Record<string, unknown>;
  inherits: Record<string, string>;
}) {
  const digest = sha256Digest(jcsCanonicalBytes(payload));
  return { digest, path: uuidV5(IDENTITY_NAMESPACE, 'baked/' + digest) };
}

export function bakeVerifier() {
  const cache = new WeakMap<ComposedNode, ReturnType<typeof bakedIdentity>>();
  return (node: ComposedNode, stamp: Record<string, unknown>, pin: string, profile: readonly string[]) => {
    const dependencies = paramRecord(stamp.dependencies);
    if (!dependencies || stamp.language !== 'ifcx-param/1.0') return 'unverified';
    if (dependencies.definition !== pin) return 'dependencies';
    const outputs = paramRecord(stamp.outputDigest);
    if (!outputs) throw new CarrierError('outputDigest', node.path);
    for (const [name, expected] of Object.entries(outputs)) {
      const child = node.children.get(name);
      if (!child || paramRecord(child.attributes.get(PARAM_BAKED))?.outputDigest !== expected) {
        throw new CarrierError('outputDigest', name);
      }
      let identity = cache.get(child);
      if (!identity) {
        const keys = own.get(child);
        if (child.inherits && !keys) return 'unverified';
        const attributes = Object.fromEntries(
          [...child.attributes].filter(([key]) => key !== PARAM_BAKED && (!keys || keys.has(key))),
        );
        identity = bakedIdentity({ attributes, inherits: child.inherits ?? {} });
        cache.set(child, identity);
      }
      if (identity.digest !== expected || identity.path !== child.path)
        throw new CarrierError('outputDigest', name);
    }
    const names = new Set(Object.keys(outputs).map((name) => name.split('.')[0]));
    if (profile.some((name) => !names.has(name)) || [...names].some((name) => !profile.includes(name)))
      return 'profile';
    if (!paramRecord(dependencies.uses) || !paramRecord(dependencies.packages)) return 'unverified';
    for (const [key, value] of Object.entries(dependencies)) {
      if (key === 'definition') continue;
      if (!['uses', 'packages', 'meshes'].includes(key)) return 'unverified';
      const entries = paramRecord(value);
      if (!entries || Object.keys(entries).length) return 'unverified';
    }
    return undefined;
  };
}
