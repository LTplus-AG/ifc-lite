/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The nodes and records of a parametric object, as `spec/wire-schemas.md` and `spec/hashes-records.md` of ifcx-param ask of a writer. */

import { uuidV5 } from '@ifc-lite/encoding';
import { ATTR, type IfcxNode } from '../../types.js';
import { bakedDigest, bakedPath } from '../carrier.js';
import type { EvaluationMesh } from '../evaluator.js';
import { IDENTITY_NAMESPACE } from '../generated-use.js';
import { PARAM_BAKED, paramRecord, sha256Digest } from '../inputs-hash.js';
import { jcsCanonicalBytes } from '../jcs.js';

/** The namespace of URLs (RFC 9562). */
const URL_NAMESPACE = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';

export const documentDigest = (canonical: string): string => sha256Digest(new TextEncoder().encode(canonical));

export const ifcClass = (code: string) => ({ code, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/${code}` });

/** A definition or a data package, and the name its project lists it under. */
export function embeddedDocument(canonical: string): { name: string; node: IfcxNode } {
  const digest = documentDigest(canonical);
  return {
    name: `definition:${digest.slice('sha256-'.length)}`,
    node: { path: uuidV5(IDENTITY_NAMESPACE, `definition/${digest}`), attributes: { 'ifcxparam::definition': canonical } },
  };
}

/** A material, by the URI of its dictionary entry, in NFC however it was typed. */
export function materialNode(typed: string): IfcxNode {
  const uri = typed.normalize('NFC');
  const code = uri.split('/').filter(Boolean).at(-1) ?? uri;
  return { path: uuidV5(URL_NAMESPACE, uri), attributes: { [ATTR.MATERIAL]: { code, uri } } };
}

/** A baked child. Its path and its marker are the digest of the rest, so equal shapes of a file are one node. */
export function bakedNode({ positions, indices, invisible }: Omit<EvaluationMesh, 'name'>, material?: string): { digest: string; node: IfcxNode } {
  const points = Array.from({ length: positions.length / 3 }, (_, i) => [...positions.subarray(i * 3, i * 3 + 3)]);
  const attributes = {
    [ATTR.MESH]: { faceVertexIndices: [...indices], points },
    ...(invisible && { [ATTR.VISIBILITY]: { visibility: 'invisible' } }),
  };
  const inherits: Record<string, string> = material === undefined ? {} : { material };
  const digest = bakedDigest({ attributes, inherits });
  return {
    digest,
    node: { path: bakedPath(digest), ...(material !== undefined && { inherits }), attributes: { ...attributes, [PARAM_BAKED]: { outputDigest: digest } } },
  };
}

/** The material node of each baked child that has one, from the records of its evaluation. */
export function recordedMaterials(records: Readonly<Record<string, unknown>>): Map<string, string> {
  const materials = new Map<string, string>();
  for (const [key, list] of Object.entries(paramRecord(records.representations) ?? {})) {
    if (!Array.isArray(list)) continue;
    const parts = new Map<unknown, unknown>();
    for (const value of list) {
      const { part, material } = paramRecord(value) ?? {};
      if (!parts.has(part)) parts.set(part, material);
    }
    for (const [part, material] of parts) {
      const ref = paramRecord(material)?.ref;
      if (typeof ref === 'string') materials.set(parts.size === 1 ? key : `${key}.${String(part)}`, ref);
    }
  }
  return materials;
}

export interface DerivedRecord {
  inputsHash: string;
  sourceHash: string;
  bakeProfileDigest: string;
  /** Digest of the definition and, by table, of the data packages it pins. */
  definition: string;
  packages?: Readonly<Record<string, string>>;
  /** Given when the definition reads it. */
  handedness?: 'normal' | 'mirrored';
  outputDigest: Readonly<Record<string, string>>;
  /** Given exactly when the definition declares ports. */
  ports?: Readonly<Record<string, unknown>>;
  /** `<name>@<semver>` */
  evaluator: string;
  language: string;
}

/** The value of `ifcxparam::derived` on an occurrence of release 1.0. */
export function derivedRecord({ definition, packages = {}, handedness, ports, ...record }: DerivedRecord): Record<string, unknown> {
  return {
    inputsHash: record.inputsHash, sourceHash: record.sourceHash, bakeProfileDigest: record.bakeProfileDigest,
    ...(handedness && { context: { handedness } }),
    dependencies: { definition, uses: {}, packages },
    outputDigest: record.outputDigest,
    ...(ports && { ports, portsDigest: sha256Digest(jcsCanonicalBytes({ v: 'ifcx-param-ports/1', ports })) }),
    evaluator: record.evaluator, language: record.language,
  };
}
