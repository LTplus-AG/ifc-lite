/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded SHACL shapes parser and safety validator for the SHACL-to-SPARQL compiler.
 *
 * Enforces fail-closed admission before any query is generated:
 * - Only explicitly supported `sh:` predicates and `sh:` classes are accepted.
 * - RDF lists (`sh:in`, `sh:languageIn`, `sh:ignoredProperties`) must be acyclic,
 *   well-formed, and bounded.
 * - Shape composition (`sh:property` and `sh:qualifiedValueShape`) must form a
 *   bounded acyclic DAG (depth <= 8, bounded work).
 * - Scalar parameters (counts, booleans, regex patterns/flags, IRIs) are validated.
 * - `sh:sparql` queries must pass read-only SPARQL SELECT validation (no UPDATE/SERVICE/FROM).
 */

import { Parser, Store, type Quad_Object, type Quad_Subject } from 'n3';
import { assertBoundedPattern } from './profiles.js';
import { assertReadOnlyQuery } from './query.js';
import { LIMITS } from './types.js';

export const SH = 'http://www.w3.org/ns/shacl#';
export const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
export const XSD = 'http://www.w3.org/2001/XMLSchema#';

export const MAX_SHAPE_BYTES = 512 * 1024;
export const MAX_SHAPE_QUADS = 10_000;
export const MAX_SHAPE_DEPTH = 8;
export const MAX_COMPILED_CHECKS = 500;

const SUPPORTED_SH_PREDICATES = new Set([
  'targetClass', 'targetNode', 'targetSubjectsOf', 'targetObjectsOf',
  'property', 'path', 'closed', 'ignoredProperties',
  'minCount', 'maxCount', 'minLength', 'maxLength',
  'datatype', 'nodeKind', 'class', 'pattern', 'flags', 'in', 'hasValue',
  'minInclusive', 'maxInclusive', 'minExclusive', 'maxExclusive',
  'lessThan', 'lessThanOrEquals', 'equals', 'disjoint',
  'qualifiedValueShape', 'qualifiedMinCount', 'qualifiedMaxCount',
  'uniqueLang', 'languageIn',
  'sparql', 'select', 'prefixes', 'declare', 'prefix', 'namespace',
  'severity', 'message', 'name', 'description', 'deactivated', 'order', 'group',
]);

const SUPPORTED_SH_TYPES = new Set([
  'NodeShape', 'PropertyShape', 'SPARQLConstraint', 'PrefixDeclaration',
  'IRI', 'Literal', 'BlankNode', 'BlankNodeOrIRI', 'BlankNodeOrLiteral', 'IRIOrLiteral',
  'Violation', 'Warning', 'Info',
]);

const COUNT_PREDICATES = new Set([
  'minCount', 'maxCount', 'minLength', 'maxLength', 'qualifiedMinCount', 'qualifiedMaxCount',
]);
const BOOL_PREDICATES = new Set(['closed', 'uniqueLang', 'deactivated']);
const IRI_PARAM_PREDICATES = new Set(['path', 'datatype', 'class', 'lessThan', 'lessThanOrEquals', 'equals', 'disjoint']);
const NODE_KINDS = new Set([
  SH + 'IRI', SH + 'Literal', SH + 'BlankNode',
  SH + 'BlankNodeOrIRI', SH + 'BlankNodeOrLiteral', SH + 'IRIOrLiteral',
]);

export function termKey(term: { termType: string; value: string }): string {
  return `${term.termType}:${term.value}`;
}

export function serializeSparqlTerm(term: Quad_Object | Quad_Subject): string {
  if (term.termType === 'NamedNode') {
    if (/[\s<>"{}|^`\\]/u.test(term.value)) throw new Error(`Invalid IRI in SHACL shape: ${term.value}`);
    return `<${term.value}>`;
  }
  if (term.termType === 'Literal') {
    const escaped = JSON.stringify(term.value);
    if (term.language) return `${escaped}@${term.language}`;
    const dt = term.datatype?.value;
    if (!dt || dt === XSD + 'string') return escaped;
    if (/[\s<>"{}|^`\\]/u.test(dt)) throw new Error(`Invalid datatype IRI in SHACL shape: ${dt}`);
    return `${escaped}^^<${dt}>`;
  }
  throw new Error(`Unsupported RDF term in SHACL constraint: ${term.termType}`);
}

export function readRdfList(store: Store, root: Quad_Object | Quad_Subject, verified: Set<string>): Quad_Object[] {
  if (root.termType !== 'NamedNode' && root.termType !== 'BlankNode') {
    throw new Error('SHACL list constraints require RDF resource lists');
  }
  const items: Quad_Object[] = [];
  const visited = new Set<string>();
  let cursor: Quad_Object | Quad_Subject = root;
  while (cursor.value !== RDF + 'nil') {
    const key = termKey(cursor);
    if (visited.has(key) || visited.size > LIMITS.findings) {
      throw new Error('Cyclic or oversized SHACL RDF list');
    }
    visited.add(key);
    const first = store.getQuads(cursor as Quad_Subject, RDF + 'first', null, null);
    const rest = store.getQuads(cursor as Quad_Subject, RDF + 'rest', null, null);
    if (first.length !== 1 || rest.length !== 1) throw new Error('Malformed SHACL RDF list');
    items.push(first[0].object);
    const next = rest[0].object;
    if (next.termType !== 'NamedNode' && next.termType !== 'BlankNode') {
      throw new Error('Invalid SHACL RDF list tail');
    }
    cursor = next;
  }
  for (const node of visited) verified.add(node);
  return items;
}

export function parseAndValidateShapes(shapesText: string, format: 'turtle' | 'ntriples' = 'turtle'): Store {
  if (new TextEncoder().encode(shapesText).byteLength > MAX_SHAPE_BYTES) {
    throw new Error(`SHACL shapes exceed the ${MAX_SHAPE_BYTES} byte limit`);
  }
  const parsed = new Parser(format === 'ntriples' ? { format: 'N-Triples' } : undefined).parse(shapesText);
  if (parsed.length > MAX_SHAPE_QUADS) {
    throw new Error(`SHACL shapes exceed the ${MAX_SHAPE_QUADS} quad limit`);
  }
  const store = new Store(parsed);
  if (store.countQuads(null, RDF + 'type', RDFS + 'Class', null)) {
    throw new Error('Implicit class shapes are unsupported; declare explicit SHACL targets');
  }
  if (store.countQuads(null, RDFS + 'subClassOf', null, null)) {
    throw new Error('Subclass definitions in shapes are unsupported; supply local class relationships in the data graph');
  }

  const seenSingleton = new Set<string>();
  for (const quad of store) {
    if (quad.predicate.value.startsWith(SH)) {
      const local = quad.predicate.value.slice(SH.length);
      if (!SUPPORTED_SH_PREDICATES.has(local)) {
        throw new Error(`Unsupported SHACL constraint: ${quad.predicate.value}`);
      }
      validateParameterQuad(quad.subject, local, quad.object, seenSingleton);
    }
    if (quad.predicate.value === RDF + 'type' && quad.object.termType === 'NamedNode' && quad.object.value.startsWith(SH)) {
      const local = quad.object.value.slice(SH.length);
      if (!SUPPORTED_SH_TYPES.has(local)) {
        throw new Error(`Unsupported SHACL shape declaration: ${quad.object.value}`);
      }
    }
  }

  validateLists(store);
  validateShapeDag(store);
  return store;
}

interface RdfTermLike {
  termType: string;
  value: string;
  language?: string;
  datatype?: { value: string };
}

function validateParameterQuad(subject: RdfTermLike, local: string, value: RdfTermLike, seen: Set<string>): void {
  if (COUNT_PREDICATES.has(local) || BOOL_PREDICATES.has(local) || local === 'pattern' || local === 'flags' || local === 'severity' || local === 'path' || local === 'select') {
    const key = `${termKey(subject)}|${local}`;
    if (seen.has(key)) throw new Error(`SHACL ${local} requires at most one value per shape`);
    seen.add(key);
  }
  if (COUNT_PREDICATES.has(local)) {
    if (value.termType !== 'Literal' || value.datatype?.value !== XSD + 'integer'
      || !/^\+?\d+$/.test(value.value) || !Number.isSafeInteger(Number(value.value))) {
      throw new Error(`SHACL ${local} must be a non-negative integer within the supported safe range`);
    }
  } else if (BOOL_PREDICATES.has(local)) {
    if (value.termType !== 'Literal' || value.datatype?.value !== XSD + 'boolean' || !/^(true|false|1|0)$/.test(value.value)) {
      throw new Error(`SHACL ${local} must be an xsd:boolean`);
    }
  } else if (IRI_PARAM_PREDICATES.has(local)) {
    if (value.termType !== 'NamedNode') {
      throw new Error(local === 'path' ? 'Only direct IRI property paths are supported' : `SHACL ${local} requires an IRI`);
    }
  } else if (local === 'nodeKind') {
    if (value.termType !== 'NamedNode' || !NODE_KINDS.has(value.value)) {
      throw new Error(`Unsupported SHACL nodeKind: ${value.value}`);
    }
  } else if (local === 'pattern') {
    if (value.termType !== 'Literal' || value.datatype?.value !== XSD + 'string') throw new Error('SHACL pattern must be an xsd:string');
    assertBoundedPattern(value.value, 'SHACL shape');
  } else if (local === 'flags') {
    if (value.termType !== 'Literal' || value.datatype?.value !== XSD + 'string') throw new Error('SHACL flags must be an xsd:string');
    if (!/^[is]*$/.test(value.value) || new Set(value.value).size !== value.value.length) {
      throw new Error('Unsupported SHACL regular-expression flags');
    }
  } else if (local === 'select') {
    if (value.termType !== 'Literal' || value.datatype?.value !== XSD + 'string') throw new Error('SHACL sh:select must be an xsd:string');
  }
}

function validateLists(store: Store): void {
  const verified = new Set<string>();
  const roots = [
    ...store.getQuads(null, RDF + 'first', null, null).map((q) => q.subject),
    ...['in', 'ignoredProperties', 'languageIn'].flatMap((p) => store.getQuads(null, SH + p, null, null).map((q) => q.object)),
  ];
  for (const root of roots) readRdfList(store, root, verified);
}

function validateShapeDag(store: Store): void {
  const children = new Map<string, Set<string>>();
  const parents = new Map<string, Set<string>>();
  for (const edge of ['property', 'qualifiedValueShape']) {
    for (const quad of store.getQuads(null, SH + edge, null, null)) {
      if (quad.object.termType !== 'NamedNode' && quad.object.termType !== 'BlankNode') {
        throw new Error(`SHACL ${edge} requires a resource reference`);
      }
      const p = termKey(quad.subject);
      const c = termKey(quad.object);
      const kids = children.get(p) ?? new Set<string>();
      kids.add(c);
      children.set(p, kids);
      if (!children.has(c)) children.set(c, new Set());
      const anc = parents.get(c) ?? new Set<string>();
      anc.add(p);
      parents.set(c, anc);
    }
  }
  const remaining = new Map([...children].map(([n, set]) => [n, set.size]));
  const work = new Map([...children.keys()].map((n) => [n, 1]));
  const depth = new Map([...children.keys()].map((n) => [n, 1]));
  const queue = [...children.keys()].filter((n) => remaining.get(n) === 0);
  let processed = 0;
  let total = 0;
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    processed += 1;
    total += work.get(node)!;
    if (total > MAX_SHAPE_QUADS * 2) throw new Error('SHACL shape DAG exceeds the supported work budget');
    for (const parent of parents.get(node) ?? []) {
      const nextWork = work.get(parent)! + work.get(node)!;
      const nextDepth = Math.max(depth.get(parent)!, depth.get(node)! + 1);
      if (nextWork > MAX_SHAPE_QUADS) throw new Error('SHACL shape DAG exceeds the supported work budget');
      if (nextDepth > MAX_SHAPE_DEPTH) throw new Error(`SHACL shape nesting exceeds the supported ${MAX_SHAPE_DEPTH}-level depth`);
      work.set(parent, nextWork);
      depth.set(parent, nextDepth);
      const rem = remaining.get(parent)! - 1;
      remaining.set(parent, rem);
      if (rem === 0) queue.push(parent);
    }
  }
  if (processed !== children.size) throw new Error('Cyclic SHACL shape references are unsupported');
}

export function isDeactivated(store: Store, shape: Quad_Subject): boolean {
  const val = store.getObjects(shape, SH + 'deactivated', null)[0];
  return val?.termType === 'Literal' && (val.value === 'true' || val.value === '1');
}

export function readSeverity(store: Store, shape: Quad_Subject): 'Violation' | 'Warning' | 'Info' {
  const val = store.getObjects(shape, SH + 'severity', null)[0]?.value;
  if (val === SH + 'Warning') return 'Warning';
  if (val === SH + 'Info') return 'Info';
  return 'Violation';
}

export function readMessage(store: Store, shape: Quad_Subject): string | undefined {
  const msgs = store.getObjects(shape, SH + 'message', null).map((t) => t.value);
  return msgs.length > 0 ? msgs.join('; ') : undefined;
}

export function readPrefixesForSparql(store: Store, constraintNode: Quad_Subject): string {
  const declarations = new Map<string, string>();
  const collect = (owner: Quad_Subject) => {
    for (const decl of store.getObjects(owner, SH + 'declare', null)) {
      if (decl.termType !== 'NamedNode' && decl.termType !== 'BlankNode') continue;
      const pfx = store.getObjects(decl, SH + 'prefix', null)[0]?.value;
      const ns = store.getObjects(decl, SH + 'namespace', null)[0]?.value;
      if (pfx !== undefined && ns !== undefined && /^[A-Za-z_][A-Za-z0-9_-]*$|^$/.test(pfx) && !/[\s<>"{}|^`\\]/u.test(ns)) {
        declarations.set(pfx, ns);
      }
    }
  };
  for (const prefixesNode of store.getObjects(constraintNode, SH + 'prefixes', null)) {
    if (prefixesNode.termType === 'NamedNode' || prefixesNode.termType === 'BlankNode') collect(prefixesNode);
  }
  return [...declarations.entries()].map(([p, ns]) => `PREFIX ${p}: <${ns}>`).join('\n');
}

/** Rewrite `$this` -> `?this` outside string literals and `<IRIs>`, then verify read-only SELECT. */
export function rewriteShaclSelect(selectText: string, extraPrefixes: string, targetPattern: string): string {
  const rewritten = replaceDollarThis(selectText);
  const fullForCheck = extraPrefixes ? `${extraPrefixes}\n${rewritten}` : rewritten;
  const kind = assertReadOnlyQuery(fullForCheck);
  if (kind !== 'select') throw new Error('SHACL sh:select must be a read-only SELECT query');
  const whereMatch = /\bWHERE\s*\{/i.exec(fullForCheck);
  if (!whereMatch) throw new Error('SHACL sh:select requires an explicit WHERE { ... } clause');
  const insertPos = whereMatch.index + whereMatch[0].length;
  return `${fullForCheck.slice(0, insertPos)} { SELECT DISTINCT ?this WHERE { ${targetPattern} } } ${fullForCheck.slice(insertPos)}`;
}

function replaceDollarThis(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '<') {
      const end = source.indexOf('>', i + 1);
      if (end === -1) { out += source.slice(i); break; }
      out += source.slice(i, end + 1);
      i = end + 1;
    } else if (ch === '"' || ch === "'") {
      const triple = source.slice(i, i + 3) === ch.repeat(3);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < source.length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source.startsWith(quote, j)) { j += quote.length; break; }
        j += 1;
      }
      out += source.slice(i, j);
      i = j;
    } else if (ch === '#') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) { out += source.slice(i); break; }
      out += source.slice(i, nl + 1);
      i = nl + 1;
    } else if (ch === '$' && source.startsWith('$this', i) && !/[A-Za-z0-9_]/.test(source[i + 5] ?? '')) {
      out += '?this';
      i += 5;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}
