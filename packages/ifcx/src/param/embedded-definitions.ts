/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import { paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';

const DOCUMENT_NAME = /^definition:([0-9a-f]{64})$/;

function parseDefinition(json: string) {
  const value: unknown = JSON.parse(json);
  const doc = paramRecord(value);
  const inputs = doc?.inputs === undefined ? {} : paramRecord(doc.inputs);
  if (typeof doc?.id !== 'string' || typeof doc.version !== 'string' || inputs === undefined
      || jcsCanonicalString(value) !== json) {
    throw new Error('Invalid embedded parametric definition');
  }
  return { id: doc.id, version: doc.version, inputs, interface: doc.interface, representations: doc.representations };
}

export type EmbeddedDefinition = ReturnType<typeof parseDefinition>;

/** A lazy registry for one composed scene. Unreadable documents retain their error for diagnostics. */
export function embeddedDefinitionReader(composed: ReadonlyMap<string, ComposedNode>) {
  let documents: Map<string, string> | undefined;
  const parsed = new Map<string, EmbeddedDefinition | Error>();
  const encoder = new TextEncoder();

  function indexDocuments() {
    const indexed = new Map<string, string>();
    for (const node of composed.values()) {
      if (paramRecord(node.attributes.get(ATTR.CLASS))?.code !== 'IfcProject') continue;
      for (const [name, child] of node.children) {
        const match = DOCUMENT_NAME.exec(name);
        if (!match) continue;
        const digest = `sha256-${match[1]}`;
        const json = child.attributes.get('ifcxparam::definition');
        if (typeof json === 'string' && !indexed.has(digest) && sha256Digest(encoder.encode(json)) === digest) {
          indexed.set(digest, json);
        }
      }
    }
    return indexed;
  }

  return function getDefinition(digest: string) {
    documents ??= indexDocuments();
    const json = documents.get(digest);
    if (json === undefined) return undefined;
    let document = parsed.get(digest);
    if (document === undefined) {
      try {
        document = parseDefinition(json);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        document = error;
      }
      parsed.set(digest, document);
    }
    return { json, document };
  };
}

export type EmbeddedDefinitionReader = ReturnType<typeof embeddedDefinitionReader>;
