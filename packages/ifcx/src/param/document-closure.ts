/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an evaluator needs to load a definition. The derived record lists what an evaluation read, which leaves out what
 * only a generated child uses and what stands behind a false `when`, and both are loaded all the same.
 */

import { MAX_CARRIER_WORK } from './carrier.js';
import type { EmbeddedDefinitionReader } from './embedded-definitions.js';

const DIGEST = /^sha256-[0-9a-f]{64}$/;

/** Every digest in a value, with the `<id>@<version>` that stands beside it when it pins a document. */
type Pins = ReadonlyMap<string, string | undefined>;

function pinsIn(root: unknown): Pins {
  const pins = new Map<string, string | undefined>();
  const queue = [root];
  const seen = new Set<object>();
  for (const value of queue) {
    if (typeof value === 'string') {
      if (DIGEST.test(value) && !pins.has(value)) pins.set(value, undefined);
    } else if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) continue;
      seen.add(value);
      const { digest, definition, package: ofPackage } = value as Record<string, unknown>;
      const name = definition ?? ofPackage;
      if (typeof digest === 'string' && DIGEST.test(digest) && typeof name === 'string') pins.set(digest, name);
      for (const member of Object.values(value)) {
        if (queue.length >= MAX_CARRIER_WORK) throw new RangeError('Too many values to resolve the embedded documents');
        queue.push(member);
      }
    }
  }
  return pins;
}

export interface DocumentClosure {
  /** Canonical JSON of each document, without the definition itself. */
  documents: string[];
  meshes: string[];
  /** The documents that are pinned, and that the file does not hold. */
  missing: string[];
}

/** Reads what a definition and the values of an instance name, and what that names in turn. */
export function documentClosureReader(getDefinition: EmbeddedDefinitionReader, suppliedMeshes: ReadonlyMap<string, string>) {
  const pinsOf = new Map<string, Pins>();

  /** @param read what the instance names: its values, and what its record lists. */
  return function closureOf(definitionDigest: string, read: unknown): DocumentClosure {
    const documents: string[] = [];
    const meshes: string[] = [];
    const missing = new Set<string>();
    const seen = new Set<string>();
    const queue: [string, string | undefined][] = [[definitionDigest, undefined], ...pinsIn(read)];
    for (const [digest, name] of queue) {
      const embedded = getDefinition(digest);
      const mesh = suppliedMeshes.get(digest);
      // A digest may come without a name first, from the record.
      if (!embedded && mesh === undefined && name !== undefined) missing.add(name);
      if (seen.has(digest)) continue;
      seen.add(digest);
      if (mesh !== undefined) meshes.push(mesh);
      if (!embedded) continue;
      const { json, document } = embedded;
      if (digest !== definitionDigest) documents.push(json);
      let pins = pinsOf.get(digest);
      if (!pins) pinsOf.set(digest, pins = document instanceof Error ? new Map() : pinsIn(JSON.parse(json)));
      for (const pin of pins) {
        if (queue.length >= MAX_CARRIER_WORK) throw new RangeError('Too many references between embedded documents');
        queue.push(pin);
      }
    }
    return { documents, meshes, missing: [...missing] };
  };
}
