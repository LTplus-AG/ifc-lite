/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import type { EvaluationFile } from './evaluator.js';
import { paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';

const DOCUMENT_NAME = /^definition:([0-9a-f]{64})$/;
const MESH_NAME = /^mesh:([0-9a-f]{64})$/;

/** The ids of the `element` ops in a definition, at any depth: each makes children named after it. */
function childOps(document: unknown) {
  let hasUse = false;
  const elementOps = new Set<string>();
  const queue = [document];
  for (const value of queue) {
    if (typeof value !== 'object' || value === null) continue;
    const { op, id } = value as Record<string, unknown>;
    if (op === 'element' && typeof id === 'string') elementOps.add(id);
    if (op === 'use') hasUse = true;
    for (const member of Object.values(value)) queue.push(member);
  }
  return { elementOps, hasUse };
}

function parseDefinition(json: string) {
  const value: unknown = JSON.parse(json);
  const doc = paramRecord(value);
  const inputs = doc?.inputs === undefined ? {} : paramRecord(doc.inputs);
  if (typeof doc?.id !== 'string' || typeof doc.version !== 'string' || inputs === undefined
      || jcsCanonicalString(value) !== json) {
    throw new Error('Invalid embedded parametric definition');
  }
  return {
    id: doc.id, version: doc.version, language: doc.language, context: doc.context, inputs, interface: doc.interface, representations: doc.representations,
    ...childOps(doc),
    uri: typeof doc.uri === 'string' ? doc.uri : undefined,
    derived: paramRecord(doc.derived), properties: paramRecord(doc.properties), tables: paramRecord(doc.tables),
    /** Of a package. */
    columns: paramRecord(doc.columns),
  };
}

export type EmbeddedDefinition = ReturnType<typeof parseDefinition>;

/** A lazy registry for one composed scene. Unreadable documents retain their error for diagnostics. */
export function embeddedDefinitionReader(composed: ReadonlyMap<string, ComposedNode>) {
  // A reader outlives the parse, so it lets go of the scene once it has read the documents.
  let scene: ReadonlyMap<string, ComposedNode> | undefined = composed;
  let documents: Map<string, string> | undefined;
  const meshes = new Set<string>();
  const parsed = new Map<string, EmbeddedDefinition | Error>();
  const encoder = new TextEncoder();

  function indexDocuments() {
    const indexed = new Map<string, string>();
    // Multiple project edges can name the same payload, including under wrong
    // digests. Cache only for this pass and still verify every edge's name.
    const digests = new Map<string, string>();
    function digestOf(text: string): string {
      let digest = digests.get(text);
      if (digest === undefined) {
        digest = sha256Digest(encoder.encode(text));
        digests.set(text, digest);
      }
      return digest;
    }
    for (const node of scene?.values() ?? []) {
      if (paramRecord(node.attributes.get(ATTR.CLASS))?.code !== 'IfcProject') continue;
      for (const [name, child] of node.children) {
        const meshName = MESH_NAME.exec(name);
        if (meshName) {
          const mesh = child.attributes.get('ifcxparam::mesh');
          if (typeof mesh === 'string' && digestOf(mesh) === `sha256-${meshName[1]}`) meshes.add(mesh);
          continue;
        }
        const match = DOCUMENT_NAME.exec(name);
        if (!match) continue;
        const digest = `sha256-${match[1]}`;
        const json = child.attributes.get('ifcxparam::definition');
        if (typeof json === 'string' && !indexed.has(digest) && digestOf(json) === digest) {
          indexed.set(digest, json);
        }
      }
    }
    scene = undefined;
    return indexed;
  }

  /** Everything the scene embeds, for an evaluator. */
  function file(): EvaluationFile {
    documents ??= indexDocuments();
    return { documents: [...documents.values()], meshes: [...meshes] };
  }

  function getDefinition(digest: string) {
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
  }
  return Object.assign(getDefinition, { file });
}

/**
 * The definitions, data packages and supplied meshes that a composed scene embeds, such as the ones a pin of an
 * object may name. A document whose name is not the digest of its text is left out.
 */
export function embeddedDocuments(composed: ReadonlyMap<string, ComposedNode>): EvaluationFile {
  return embeddedDefinitionReader(composed).file();
}

export type EmbeddedDefinitionReader = ReturnType<typeof embeddedDefinitionReader>;
