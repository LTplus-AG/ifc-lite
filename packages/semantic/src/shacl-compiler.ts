/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded SHACL-to-SPARQL compiler.
 *
 * Compiles any shapes graph admitted by `parseAndValidateShapes` into a finite,
 * deterministic list of read-only SPARQL SELECT queries that execute inside the
 * metered Oxigraph WebAssembly graph.
 */

import type { Quad_Subject, Store } from 'n3';
import {
  MAX_COMPILED_CHECKS,
  RDF,
  RDFS,
  SH,
  isDeactivated,
  parseAndValidateShapes,
  readMessage,
  readPrefixesForSparql,
  readRdfList,
  readSeverity,
  rewriteShaclSelect,
  serializeSparqlTerm,
  termKey,
} from './shacl-compiler-ir.js';
import { assertSupportedShapePredicates, buildConformanceClause, compileValueConstraints } from './shacl-compiler-clauses.js';

export interface CompiledShaclCheck {
  sourceShape: string;
  path?: string;
  severity: 'Violation' | 'Warning' | 'Info';
  message?: string;
  sourceConstraintComponent: string;
  query: string;
  hasValueBinding: boolean;
  isSparqlConstraint?: boolean;
}

export interface CompiledShaclProgram {
  checks: CompiledShaclCheck[];
  targetedShapes: number;
}

const PAIR_COMPARE_OPS: ReadonlyArray<[string, string, string]> = [
  ['lessThan', '<', 'LessThanConstraintComponent'],
  ['lessThanOrEquals', '<=', 'LessThanOrEqualsConstraintComponent'],
];

const TARGETED_NODE_SHAPE_PREDICATES = new Set([
  'targetClass', 'targetNode', 'targetSubjectsOf', 'targetObjectsOf',
  'property', 'closed', 'ignoredProperties', 'sparql', 'declare', 'prefixes',
  'datatype', 'class', 'nodeKind', 'minExclusive', 'minInclusive', 'maxExclusive', 'maxInclusive',
  'minLength', 'maxLength', 'pattern', 'flags', 'in', 'languageIn', 'hasValue',
  'severity', 'message', 'name', 'description', 'deactivated', 'order', 'group',
]);

const PROPERTY_SHAPE_PREDICATES = new Set([
  'path', 'minCount', 'maxCount', 'hasValue',
  'lessThan', 'lessThanOrEquals', 'equals', 'disjoint', 'uniqueLang',
  'qualifiedValueShape', 'qualifiedMinCount', 'qualifiedMaxCount',
  'datatype', 'class', 'nodeKind', 'minExclusive', 'minInclusive', 'maxExclusive', 'maxInclusive',
  'minLength', 'maxLength', 'pattern', 'flags', 'in', 'languageIn',
  'severity', 'message', 'name', 'description', 'deactivated', 'order', 'group',
]);

const TARGETED_PROP_SHAPE_PREDICATES = new Set([
  ...PROPERTY_SHAPE_PREDICATES,
  'targetClass', 'targetNode', 'targetSubjectsOf', 'targetObjectsOf',
  'sparql', 'declare', 'prefixes',
]);

/** Compile a Turtle or N-Triples SHACL shapes document into bounded SPARQL SELECT checks. */
export function compileShaclShapes(
  shapesText: string,
  format: 'turtle' | 'ntriples' = 'turtle',
): CompiledShaclProgram {
  const store = parseAndValidateShapes(shapesText, format);
  const shapes = collectTargetedShapes(store);
  const checks: CompiledShaclCheck[] = [];
  const nextVar = createVarGen();

const MAX_COMPILED_QUERY_BYTES = 64 * 1024;
const UTF8_ENCODER = new TextEncoder();

  const pushCheck = (check: CompiledShaclCheck) => {
    if (checks.length >= MAX_COMPILED_CHECKS) {
      throw new Error(`Compiled SHACL check count exceeds the ${MAX_COMPILED_CHECKS} check limit`);
    }
    if (UTF8_ENCODER.encode(check.query).byteLength > MAX_COMPILED_QUERY_BYTES) {
      throw new Error(`Compiled SHACL query exceeds the ${MAX_COMPILED_QUERY_BYTES} byte limit`);
    }
    checks.push(check);
  };

  for (const shape of shapes) {
    if (isDeactivated(store, shape)) continue;
    const targetForFocus = buildTargetPattern(store, shape, '?focus');
    if (!targetForFocus) continue;
    const distinctFocus = `{ SELECT DISTINCT ?focus WHERE { ${targetForFocus} } }`;
    const shapeId = shape.termType === 'NamedNode' ? shape.value : `_:${shape.value}`;
    const defaultSeverity = readSeverity(store, shape);
    const defaultMessage = readMessage(store, shape);

    const pathNode = store.getObjects(shape, SH + 'path', null)[0];
    const isTypedPropShape = store.countQuads(shape, RDF + 'type', SH + 'PropertyShape', null) > 0;
    if (pathNode || isTypedPropShape) {
      if (!pathNode || pathNode.termType !== 'NamedNode') {
        throw new Error('Targeted SHACL property shape is missing a direct IRI sh:path');
      }
      assertSupportedShapePredicates(store, shape, TARGETED_PROP_SHAPE_PREDICATES, 'targeted sh:PropertyShape');
      compilePropertyShape(store, shape, distinctFocus, pathNode.value, shapeId, defaultSeverity, defaultMessage, nextVar, pushCheck);
    } else {
      assertSupportedShapePredicates(store, shape, TARGETED_NODE_SHAPE_PREDICATES, 'sh:NodeShape');
      compileValueConstraints(store, shape, distinctFocus, undefined, shapeId, defaultSeverity, defaultMessage, pushCheck);
      compileClosedConstraint(store, shape, distinctFocus, shapeId, defaultSeverity, defaultMessage, pushCheck);

      for (const propObj of store.getObjects(shape, SH + 'property', null)) {
        if (propObj.termType !== 'NamedNode' && propObj.termType !== 'BlankNode') {
          throw new Error('SHACL sh:property must reference a resource');
        }
        if (isDeactivated(store, propObj)) continue;
        assertSupportedShapePredicates(store, propObj, PROPERTY_SHAPE_PREDICATES, 'sh:property shape');
        const propPath = store.getObjects(propObj, SH + 'path', null)[0];
        if (!propPath || propPath.termType !== 'NamedNode') {
          throw new Error('SHACL property shape is missing a direct IRI sh:path');
        }
        const severity = store.getObjects(propObj, SH + 'severity', null).length > 0 ? readSeverity(store, propObj) : defaultSeverity;
        const message = readMessage(store, propObj) ?? defaultMessage;
        const propShapeId = propObj.termType === 'NamedNode' ? propObj.value : `_:${propObj.value}`;
        compilePropertyShape(store, propObj, distinctFocus, propPath.value, propShapeId, severity, message, nextVar, pushCheck);
      }
    }

    const sparqlPathIri = (pathNode && pathNode.termType === 'NamedNode') ? pathNode.value : undefined;
    for (const sparqlObj of store.getObjects(shape, SH + 'sparql', null)) {
      if (sparqlObj.termType !== 'NamedNode' && sparqlObj.termType !== 'BlankNode') {
        throw new Error('SHACL sh:sparql constraint must reference a resource');
      }
      if (isDeactivated(store, sparqlObj)) continue;
      const selectLit = store.getObjects(sparqlObj, SH + 'select', null)[0];
      if (!selectLit || selectLit.termType !== 'Literal') {
        throw new Error('SHACL sh:sparql constraint requires an sh:select query');
      }
      const prefixes = readPrefixesForSparql(store, sparqlObj);
      const targetForThis = buildTargetPattern(store, shape, '?this')!;
      const query = rewriteShaclSelect(selectLit.value, prefixes, targetForThis, sparqlPathIri);
      const severity = store.getObjects(sparqlObj, SH + 'severity', null).length > 0 ? readSeverity(store, sparqlObj) : defaultSeverity;
      const message = readMessage(store, sparqlObj) ?? defaultMessage;
      pushCheck({
        sourceShape: shapeId,
        ...(sparqlPathIri ? { path: sparqlPathIri } : {}),
        severity,
        message,
        sourceConstraintComponent: SH + 'SPARQLConstraintComponent',
        query,
        hasValueBinding: false,
        isSparqlConstraint: true,
      });
    }
  }

  return { checks, targetedShapes: shapes.length };
}

function createVarGen(): (prefix: string) => string {
  let n = 0;
  return (prefix: string) => `?__${prefix}_${n++}`;
}

function collectTargetedShapes(store: Store): Quad_Subject[] {
  const seen = new Map<string, Quad_Subject>();
  for (const pred of ['targetClass', 'targetNode', 'targetSubjectsOf', 'targetObjectsOf']) {
    for (const quad of store.getQuads(null, SH + pred, null, null)) {
      seen.set(termKey(quad.subject), quad.subject);
    }
  }
  return [...seen.values()];
}

function buildTargetPattern(store: Store, shape: Quad_Subject, focusVar: string): string | undefined {
  const clauses: string[] = [];
  for (const cls of store.getObjects(shape, SH + 'targetClass', null)) {
    clauses.push(`${focusVar} <${RDF}type>/<${RDFS}subClassOf>* ${serializeSparqlTerm(cls)} .`);
  }
  const nodes = store.getObjects(shape, SH + 'targetNode', null);
  if (nodes.length > 0) {
    clauses.push(`VALUES ${focusVar} { ${nodes.map(serializeSparqlTerm).join(' ')} }`);
  }
  for (const pred of store.getObjects(shape, SH + 'targetSubjectsOf', null)) {
    clauses.push(`${focusVar} ${serializeSparqlTerm(pred)} [] .`);
  }
  for (const pred of store.getObjects(shape, SH + 'targetObjectsOf', null)) {
    clauses.push(`[] ${serializeSparqlTerm(pred)} ${focusVar} .`);
  }
  if (clauses.length === 0) return undefined;
  return clauses.length === 1 ? clauses[0] : clauses.map((c) => `{ ${c} }`).join(' UNION ');
}

function compileClosedConstraint(
  store: Store,
  shape: Quad_Subject,
  distinctFocus: string,
  sourceShape: string,
  severity: 'Violation' | 'Warning' | 'Info',
  message: string | undefined,
  pushCheck: (c: CompiledShaclCheck) => void,
): void {
  const closed = store.getObjects(shape, SH + 'closed', null)[0];
  if (!closed || (closed.value !== 'true' && closed.value !== '1')) return;
  const allowed = new Set<string>();
  for (const propObj of store.getObjects(shape, SH + 'property', null)) {
    if (propObj.termType !== 'NamedNode' && propObj.termType !== 'BlankNode') continue;
    const path = store.getObjects(propObj, SH + 'path', null)[0];
    if (path?.termType === 'NamedNode') allowed.add(path.value);
  }
  for (const listRoot of store.getObjects(shape, SH + 'ignoredProperties', null)) {
    for (const item of readRdfList(store, listRoot, new Set())) {
      if (item.termType === 'NamedNode') allowed.add(item.value);
    }
  }
  const filter = allowed.size === 0
    ? ''
    : ` FILTER(?path NOT IN (${[...allowed].map((iri) => `<${iri}>`).join(', ')}))`;
  pushCheck({
    sourceShape,
    severity,
    message,
    sourceConstraintComponent: SH + 'ClosedConstraintComponent',
    query: `SELECT DISTINCT ?focus ?path ?value WHERE { ${distinctFocus} ?focus ?path ?value .${filter} }`,
    hasValueBinding: true,
  });
}

function compilePropertyShape(
  store: Store,
  prop: Quad_Subject,
  distinctFocus: string,
  pathIri: string,
  sourceShape: string,
  severity: 'Violation' | 'Warning' | 'Info',
  message: string | undefined,
  nextVar: (p: string) => string,
  pushCheck: (c: CompiledShaclCheck) => void,
): void {
  const pathTerm = `<${pathIri}>`;

  const minCountLit = store.getObjects(prop, SH + 'minCount', null)[0];
  if (minCountLit) {
    const minCount = Number(minCountLit.value);
    if (minCount === 1) {
      pushCheck({
        sourceShape, path: pathIri, severity, message,
        sourceConstraintComponent: SH + 'MinCountConstraintComponent',
        query: `SELECT DISTINCT ?focus WHERE { ${distinctFocus} FILTER NOT EXISTS { ?focus ${pathTerm} ?__v } }`,
        hasValueBinding: false,
      });
    } else if (minCount > 1) {
      pushCheck({
        sourceShape, path: pathIri, severity, message,
        sourceConstraintComponent: SH + 'MinCountConstraintComponent',
        query: `SELECT ?focus WHERE { { SELECT ?focus (COUNT(DISTINCT ?__v) AS ?__c) WHERE { ${distinctFocus} OPTIONAL { ?focus ${pathTerm} ?__v } } GROUP BY ?focus } FILTER(?__c < ${minCount}) }`,
        hasValueBinding: false,
      });
    }
  }

  const maxCountLit = store.getObjects(prop, SH + 'maxCount', null)[0];
  if (maxCountLit) {
    const maxCount = Number(maxCountLit.value);
    const query = maxCount === 0
      ? `SELECT DISTINCT ?focus WHERE { ${distinctFocus} FILTER EXISTS { ?focus ${pathTerm} ?__v } }`
      : `SELECT ?focus WHERE { { SELECT ?focus (COUNT(DISTINCT ?__v) AS ?__c) WHERE { ${distinctFocus} ?focus ${pathTerm} ?__v } GROUP BY ?focus } FILTER(?__c > ${maxCount}) }`;
    pushCheck({
      sourceShape, path: pathIri, severity, message,
      sourceConstraintComponent: SH + 'MaxCountConstraintComponent',
      query,
      hasValueBinding: false,
    });
  }

  for (const reqVal of store.getObjects(prop, SH + 'hasValue', null)) {
    pushCheck({
      sourceShape, path: pathIri, severity, message,
      sourceConstraintComponent: SH + 'HasValueConstraintComponent',
      query: `SELECT DISTINCT ?focus WHERE { ${distinctFocus} FILTER NOT EXISTS { ?focus ${pathTerm} ${serializeSparqlTerm(reqVal)} } }`,
      hasValueBinding: false,
    });
  }

  for (const [pred, op, comp] of PAIR_COMPARE_OPS) {
    for (const other of store.getObjects(prop, SH + pred, null)) {
      pushCheck({
        sourceShape, path: pathIri, severity, message,
        sourceConstraintComponent: SH + comp,
        query: `SELECT DISTINCT ?focus ?value WHERE { ${distinctFocus} ?focus ${pathTerm} ?value ; ${serializeSparqlTerm(other)} ?__other . BIND((?value ${op} ?__other) AS ?__ok) FILTER(!BOUND(?__ok) || !?__ok) }`,
        hasValueBinding: true,
      });
    }
  }
  for (const other of store.getObjects(prop, SH + 'equals', null)) {
    const otherTerm = serializeSparqlTerm(other);
    pushCheck({
      sourceShape, path: pathIri, severity, message,
      sourceConstraintComponent: SH + 'EqualsConstraintComponent',
      query: `SELECT DISTINCT ?focus ?value WHERE { ${distinctFocus} { ?focus ${pathTerm} ?value . FILTER NOT EXISTS { ?focus ${otherTerm} ?value } } UNION { ?focus ${otherTerm} ?value . FILTER NOT EXISTS { ?focus ${pathTerm} ?value } } }`,
      hasValueBinding: true,
    });
  }
  for (const other of store.getObjects(prop, SH + 'disjoint', null)) {
    pushCheck({
      sourceShape, path: pathIri, severity, message,
      sourceConstraintComponent: SH + 'DisjointConstraintComponent',
      query: `SELECT DISTINCT ?focus ?value WHERE { ${distinctFocus} ?focus ${pathTerm} ?value ; ${serializeSparqlTerm(other)} ?value . }`,
      hasValueBinding: true,
    });
  }

  const uniqueLang = store.getObjects(prop, SH + 'uniqueLang', null)[0];
  if (uniqueLang && (uniqueLang.value === 'true' || uniqueLang.value === '1')) {
    pushCheck({
      sourceShape, path: pathIri, severity, message,
      sourceConstraintComponent: SH + 'UniqueLangConstraintComponent',
      query: `SELECT DISTINCT ?focus WHERE { ${distinctFocus} ?focus ${pathTerm} ?__v1, ?__v2 . FILTER(isLiteral(?__v1) && isLiteral(?__v2) && LANG(?__v1) != "" && LCASE(LANG(?__v1)) = LCASE(LANG(?__v2)) && ?__v1 != ?__v2) }`,
      hasValueBinding: false,
    });
  }

  const qvsNodes = store.getObjects(prop, SH + 'qualifiedValueShape', null);
  const qMinLit = store.getObjects(prop, SH + 'qualifiedMinCount', null)[0];
  const qMaxLit = store.getObjects(prop, SH + 'qualifiedMaxCount', null)[0];
  if ((qMinLit || qMaxLit) && qvsNodes.length === 0) {
    throw new Error('SHACL qualifiedMinCount/qualifiedMaxCount requires sh:qualifiedValueShape');
  }
  if (qvsNodes.length > 0 && (qMinLit || qMaxLit)) {
    if (qvsNodes.length > 1) throw new Error('SHACL qualifiedValueShape requires at most one shape per property shape');
    const qvs = qvsNodes[0];
    if (qvs.termType !== 'NamedNode' && qvs.termType !== 'BlankNode') {
      throw new Error('SHACL qualifiedValueShape requires a resource reference');
    }
    const qVar = nextVar('q');
    const conforms = buildConformanceClause(store, qvs, qVar, nextVar);
    const countSubquery = `{ SELECT ?focus (COUNT(DISTINCT ${qVar}) AS ?__qc) WHERE { ${distinctFocus} OPTIONAL { ?focus ${pathTerm} ${qVar} . ${conforms} } } GROUP BY ?focus }`;
    if (qMinLit && Number(qMinLit.value) > 0) {
      pushCheck({
        sourceShape, path: pathIri, severity, message,
        sourceConstraintComponent: SH + 'QualifiedMinCountConstraintComponent',
        query: `SELECT ?focus WHERE { ${countSubquery} FILTER(?__qc < ${Number(qMinLit.value)}) }`,
        hasValueBinding: false,
      });
    }
    if (qMaxLit) {
      pushCheck({
        sourceShape, path: pathIri, severity, message,
        sourceConstraintComponent: SH + 'QualifiedMaxCountConstraintComponent',
        query: `SELECT ?focus WHERE { ${countSubquery} FILTER(?__qc > ${Number(qMaxLit.value)}) }`,
        hasValueBinding: false,
      });
    }
  }

  compileValueConstraints(store, prop, distinctFocus, pathIri, sourceShape, severity, message, pushCheck);
}
