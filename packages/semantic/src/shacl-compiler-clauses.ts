/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Value-level and nested conformance SPARQL emitters for `shacl-compiler.ts`.
 */

import type { Quad_Subject, Store } from 'n3';
import {
  RDF,
  RDFS,
  SH,
  isDeactivated,
  readRdfList,
  serializeSparqlTerm,
} from './shacl-compiler-ir.js';
import type { CompiledShaclCheck } from './shacl-compiler.js';

export const VALUE_RANGE_OPS: ReadonlyArray<[string, string, string]> = [
  ['minExclusive', '>', 'MinExclusiveConstraintComponent'],
  ['minInclusive', '>=', 'MinInclusiveConstraintComponent'],
  ['maxExclusive', '<', 'MaxExclusiveConstraintComponent'],
  ['maxInclusive', '<=', 'MaxInclusiveConstraintComponent'],
];

export function negatedNodeKindExpr(v: string, kindIri: string): string {
  switch (kindIri) {
    case SH + 'IRI': return `!isIRI(${v})`;
    case SH + 'Literal': return `!isLiteral(${v})`;
    case SH + 'BlankNode': return `!isBlank(${v})`;
    case SH + 'BlankNodeOrIRI': return `isLiteral(${v})`;
    case SH + 'BlankNodeOrLiteral': return `isIRI(${v})`;
    case SH + 'IRIOrLiteral': return `isBlank(${v})`;
    default: throw new Error(`Unsupported SHACL nodeKind: ${kindIri}`);
  }
}

export function compileValueConstraints(
  store: Store,
  shape: Quad_Subject,
  distinctFocus: string,
  pathIri: string | undefined,
  sourceShape: string,
  severity: 'Violation' | 'Warning' | 'Info',
  message: string | undefined,
  pushCheck: (c: CompiledShaclCheck) => void,
): void {
  const bindValue = pathIri ? `?focus <${pathIri}> ?value .` : 'BIND(?focus AS ?value)';
  const emit = (comp: string, filterClause: string) => pushCheck({
    sourceShape,
    ...(pathIri ? { path: pathIri } : {}),
    severity,
    message,
    sourceConstraintComponent: SH + comp,
    query: `SELECT DISTINCT ?focus ?value WHERE { ${distinctFocus} ${bindValue} ${filterClause} }`,
    hasValueBinding: true,
  });

  for (const dt of store.getObjects(shape, SH + 'datatype', null)) {
    emit('DatatypeConstraintComponent', `FILTER(!isLiteral(?value) || DATATYPE(?value) != ${serializeSparqlTerm(dt)})`);
  }
  for (const cls of store.getObjects(shape, SH + 'class', null)) {
    emit('ClassConstraintComponent', `FILTER(isLiteral(?value) || NOT EXISTS { ?value <${RDF}type>/<${RDFS}subClassOf>* ${serializeSparqlTerm(cls)} })`);
  }
  for (const nk of store.getObjects(shape, SH + 'nodeKind', null)) {
    emit('NodeKindConstraintComponent', `FILTER(${negatedNodeKindExpr('?value', nk.value)})`);
  }
  for (const [pred, op, comp] of VALUE_RANGE_OPS) {
    for (const bound of store.getObjects(shape, SH + pred, null)) {
      emit(comp, `BIND((?value ${op} ${serializeSparqlTerm(bound)}) AS ?__ok) FILTER(!BOUND(?__ok) || !?__ok)`);
    }
  }
  for (const minLen of store.getObjects(shape, SH + 'minLength', null)) {
    emit('MinLengthConstraintComponent', `FILTER(isBlank(?value) || STRLEN(STR(?value)) < ${Number(minLen.value)})`);
  }
  for (const maxLen of store.getObjects(shape, SH + 'maxLength', null)) {
    emit('MaxLengthConstraintComponent', `FILTER(isBlank(?value) || STRLEN(STR(?value)) > ${Number(maxLen.value)})`);
  }
  const pat = store.getObjects(shape, SH + 'pattern', null)[0];
  if (pat) {
    const flags = store.getObjects(shape, SH + 'flags', null)[0]?.value ?? '';
    emit('PatternConstraintComponent', `FILTER(isBlank(?value) || !REGEX(STR(?value), ${JSON.stringify(pat.value)}, ${JSON.stringify(flags)}))`);
  }
  for (const listRoot of store.getObjects(shape, SH + 'in', null)) {
    const items = readRdfList(store, listRoot, new Set()).map(serializeSparqlTerm);
    emit('InConstraintComponent', items.length === 0 ? 'FILTER(true)' : `FILTER(?value NOT IN (${items.join(', ')}))`);
  }
  for (const listRoot of store.getObjects(shape, SH + 'languageIn', null)) {
    const tags = readRdfList(store, listRoot, new Set()).map((t) => {
      if (t.termType !== 'Literal') throw new Error('SHACL languageIn requires string literals');
      return `LANGMATCHES(LANG(?value), ${JSON.stringify(t.value)})`;
    });
    const cond = tags.length === 0 ? 'true' : `!(${tags.join(' || ')})`;
    emit('LanguageInConstraintComponent', `FILTER(!isLiteral(?value) || LANG(?value) = "" || ${cond})`);
  }
}

/** Build a positive SPARQL conformance pattern for a nested shape (used by `sh:qualifiedValueShape`). */
export function buildConformanceClause(
  store: Store,
  shape: Quad_Subject,
  nodeVar: string,
  nextVar: (p: string) => string,
): string {
  if (isDeactivated(store, shape)) return '';
  const parts: string[] = [];

  for (const dt of store.getObjects(shape, SH + 'datatype', null)) {
    parts.push(`FILTER(isLiteral(${nodeVar}) && DATATYPE(${nodeVar}) = ${serializeSparqlTerm(dt)})`);
  }
  for (const cls of store.getObjects(shape, SH + 'class', null)) {
    parts.push(`FILTER(!isLiteral(${nodeVar})) ${nodeVar} <${RDF}type>/<${RDFS}subClassOf>* ${serializeSparqlTerm(cls)} .`);
  }
  for (const nk of store.getObjects(shape, SH + 'nodeKind', null)) {
    parts.push(`FILTER(!(${negatedNodeKindExpr(nodeVar, nk.value)}))`);
  }
  for (const [pred, op] of VALUE_RANGE_OPS) {
    for (const bound of store.getObjects(shape, SH + pred, null)) {
      parts.push(`FILTER(${nodeVar} ${op} ${serializeSparqlTerm(bound)})`);
    }
  }
  for (const listRoot of store.getObjects(shape, SH + 'in', null)) {
    const items = readRdfList(store, listRoot, new Set()).map(serializeSparqlTerm);
    parts.push(items.length === 0 ? 'FILTER(false)' : `FILTER(${nodeVar} IN (${items.join(', ')}))`);
  }
  const pat = store.getObjects(shape, SH + 'pattern', null)[0];
  if (pat) {
    const flags = store.getObjects(shape, SH + 'flags', null)[0]?.value ?? '';
    parts.push(`FILTER(!isBlank(${nodeVar}) && REGEX(STR(${nodeVar}), ${JSON.stringify(pat.value)}, ${JSON.stringify(flags)}))`);
  }
  for (const hasVal of store.getObjects(shape, SH + 'hasValue', null)) {
    parts.push(`FILTER(${nodeVar} = ${serializeSparqlTerm(hasVal)})`);
  }

  for (const propObj of store.getObjects(shape, SH + 'property', null)) {
    if (propObj.termType !== 'NamedNode' && propObj.termType !== 'BlankNode') continue;
    if (isDeactivated(store, propObj)) continue;
    const pathNode = store.getObjects(propObj, SH + 'path', null)[0];
    if (!pathNode || pathNode.termType !== 'NamedNode') {
      throw new Error('Nested SHACL property shape requires a direct IRI sh:path');
    }
    const pTerm = `<${pathNode.value}>`;
    const vVar = nextVar('qv');
    for (const reqVal of store.getObjects(propObj, SH + 'hasValue', null)) {
      parts.push(`FILTER EXISTS { ${nodeVar} ${pTerm} ${serializeSparqlTerm(reqVal)} }`);
    }
    const minCount = store.getObjects(propObj, SH + 'minCount', null)[0];
    if (minCount) {
      const n = Number(minCount.value);
      if (n === 1) parts.push(`FILTER EXISTS { ${nodeVar} ${pTerm} ${vVar} }`);
      else if (n > 1) throw new Error('Nested qualifiedValueShape minCount > 1 is not supported');
    }
    const maxCount = store.getObjects(propObj, SH + 'maxCount', null)[0];
    if (maxCount) {
      const n = Number(maxCount.value);
      if (n === 0) parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} }`);
      else throw new Error('Nested qualifiedValueShape maxCount > 0 is not supported');
    }
    for (const dt of store.getObjects(propObj, SH + 'datatype', null)) {
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(!isLiteral(${vVar}) || DATATYPE(${vVar}) != ${serializeSparqlTerm(dt)}) }`);
    }
    for (const cls of store.getObjects(propObj, SH + 'class', null)) {
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(isLiteral(${vVar}) || NOT EXISTS { ${vVar} <${RDF}type>/<${RDFS}subClassOf>* ${serializeSparqlTerm(cls)} }) }`);
    }
    for (const [pred, op] of VALUE_RANGE_OPS) {
      for (const bound of store.getObjects(propObj, SH + pred, null)) {
        const okVar = nextVar('qok');
        parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . BIND((${vVar} ${op} ${serializeSparqlTerm(bound)}) AS ${okVar}) FILTER(!BOUND(${okVar}) || !${okVar}) }`);
      }
    }
    for (const listRoot of store.getObjects(propObj, SH + 'in', null)) {
      const items = readRdfList(store, listRoot, new Set()).map(serializeSparqlTerm);
      const cond = items.length === 0 ? 'true' : `${vVar} NOT IN (${items.join(', ')})`;
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(${cond}) }`);
    }
  }
  return parts.join(' ');
}
