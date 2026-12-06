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
  XSD,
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

const NESTED_SHAPE_SH_PREDICATES = new Set([
  'datatype', 'class', 'nodeKind', 'minExclusive', 'minInclusive', 'maxExclusive', 'maxInclusive',
  'minLength', 'maxLength', 'pattern', 'flags', 'in', 'languageIn', 'hasValue', 'property',
  'severity', 'message', 'name', 'description', 'deactivated', 'order', 'group',
]);

const NESTED_PROP_SH_PREDICATES = new Set([
  'path', 'hasValue', 'minCount', 'maxCount', 'datatype', 'class', 'nodeKind',
  'minExclusive', 'minInclusive', 'maxExclusive', 'maxInclusive',
  'minLength', 'maxLength', 'pattern', 'flags', 'in', 'languageIn',
  'severity', 'message', 'name', 'description', 'deactivated', 'order', 'group',
]);

export function assertSupportedShapePredicates(
  store: Store,
  subject: Quad_Subject,
  allowed: ReadonlySet<string>,
  contextLabel: string,
): void {
  for (const quad of store.getQuads(subject, null, null, null)) {
    if (!quad.predicate.value.startsWith(SH)) continue;
    const local = quad.predicate.value.slice(SH.length);
    if (!allowed.has(local)) {
      throw new Error(`Unsupported SHACL constraint ${quad.predicate.value} in ${contextLabel}`);
    }
  }
}

const DIRECT_CASTABLE_XSD = new Set([
  XSD + 'double', XSD + 'float', XSD + 'boolean', XSD + 'dateTime', XSD + 'date',
]);

const LEXICAL_REGEX_XSD: Record<string, string> = {
  [XSD + 'integer']: '^[+-]?[0-9]+$',
  [XSD + 'decimal']: '^[+-]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)$',
  [XSD + 'nonNegativeInteger']: '^(\\+?[0-9]+|-0+)$',
  [XSD + 'positiveInteger']: '^\\+?0*[1-9][0-9]*$',
  [XSD + 'nonPositiveInteger']: '^(-[0-9]+|\\+?0+)$',
  [XSD + 'negativeInteger']: '^-0*[1-9][0-9]*$',
};

const SIGNED_I64_SUBTYPE_BOUNDS: Record<string, [string, string]> = {
  [XSD + 'byte']: ['-128', '127'],
  [XSD + 'short']: ['-32768', '32767'],
  [XSD + 'int']: ['-2147483648', '2147483647'],
  [XSD + 'long']: ['-9223372036854775808', '9223372036854775807'],
  [XSD + 'unsignedByte']: ['0', '255'],
  [XSD + 'unsignedShort']: ['0', '65535'],
  [XSD + 'unsignedInt']: ['0', '4294967295'],
};

function datatypeValidExpr(v: string, dtIri: string, dtTerm: string): string {
  const base = `isLiteral(${v}) && DATATYPE(${v}) = ${dtTerm}`;
  const regex = LEXICAL_REGEX_XSD[dtIri];
  if (regex) {
    return `${base} && REGEX(STR(${v}), ${JSON.stringify(regex)})`;
  }
  if (dtIri === XSD + 'unsignedLong') {
    const dec = `<${XSD}decimal>(STR(${v}))`;
    return `${base} && REGEX(STR(${v}), "^(\\\\+?[0-9]+|-0+)$") && COALESCE(${dec} >= 0.0 && ${dec} <= 18446744073709551615.0, false)`;
  }
  const intBounds = SIGNED_I64_SUBTYPE_BOUNDS[dtIri];
  if (intBounds) {
    const cast = `<${XSD}integer>(STR(${v}))`;
    return `${base} && REGEX(STR(${v}), "^[+-]?[0-9]+$") && COALESCE(${cast} >= ${intBounds[0]} && ${cast} <= ${intBounds[1]}, false)`;
  }
  if (DIRECT_CASTABLE_XSD.has(dtIri)) {
    return `${base} && COALESCE(ISLITERAL(<${dtIri}>(STR(${v}))), false)`;
  }
  return base;
}

function sameTermMembershipExpr(v: string, items: string[], negated: boolean): string {
  if (items.length === 0) return negated ? 'true' : 'false';
  const disj = `(${items.map((item) => `sameTerm(${v}, ${item})`).join(' || ')})`;
  return negated ? `!${disj}` : disj;
}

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

  if (!pathIri) {
    for (const reqVal of store.getObjects(shape, SH + 'hasValue', null)) {
      emit('HasValueConstraintComponent', `FILTER(!sameTerm(?value, ${serializeSparqlTerm(reqVal)}))`);
    }
  }
  for (const dt of store.getObjects(shape, SH + 'datatype', null)) {
    emit('DatatypeConstraintComponent', `FILTER(!(${datatypeValidExpr('?value', dt.value, serializeSparqlTerm(dt))}))`);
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
    emit('InConstraintComponent', `FILTER(${sameTermMembershipExpr('?value', items, true)})`);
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
  assertSupportedShapePredicates(store, shape, NESTED_SHAPE_SH_PREDICATES, 'sh:qualifiedValueShape');
  const parts: string[] = [];

  for (const dt of store.getObjects(shape, SH + 'datatype', null)) {
    parts.push(`FILTER(${datatypeValidExpr(nodeVar, dt.value, serializeSparqlTerm(dt))})`);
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
  for (const minLen of store.getObjects(shape, SH + 'minLength', null)) {
    parts.push(`FILTER(!isBlank(${nodeVar}) && STRLEN(STR(${nodeVar})) >= ${Number(minLen.value)})`);
  }
  for (const maxLen of store.getObjects(shape, SH + 'maxLength', null)) {
    parts.push(`FILTER(!isBlank(${nodeVar}) && STRLEN(STR(${nodeVar})) <= ${Number(maxLen.value)})`);
  }
  for (const listRoot of store.getObjects(shape, SH + 'in', null)) {
    const items = readRdfList(store, listRoot, new Set()).map(serializeSparqlTerm);
    parts.push(`FILTER(${sameTermMembershipExpr(nodeVar, items, false)})`);
  }
  for (const listRoot of store.getObjects(shape, SH + 'languageIn', null)) {
    const tags = readRdfList(store, listRoot, new Set()).map((t) => {
      if (t.termType !== 'Literal') throw new Error('SHACL languageIn requires string literals');
      return `LANGMATCHES(LANG(${nodeVar}), ${JSON.stringify(t.value)})`;
    });
    const cond = tags.length === 0 ? 'false' : `(${tags.join(' || ')})`;
    parts.push(`FILTER(isLiteral(${nodeVar}) && LANG(${nodeVar}) != "" && ${cond})`);
  }
  const pat = store.getObjects(shape, SH + 'pattern', null)[0];
  if (pat) {
    const flags = store.getObjects(shape, SH + 'flags', null)[0]?.value ?? '';
    parts.push(`FILTER(!isBlank(${nodeVar}) && REGEX(STR(${nodeVar}), ${JSON.stringify(pat.value)}, ${JSON.stringify(flags)}))`);
  }
  for (const hasVal of store.getObjects(shape, SH + 'hasValue', null)) {
    parts.push(`FILTER(sameTerm(${nodeVar}, ${serializeSparqlTerm(hasVal)}))`);
  }

  for (const propObj of store.getObjects(shape, SH + 'property', null)) {
    if (propObj.termType !== 'NamedNode' && propObj.termType !== 'BlankNode') continue;
    if (isDeactivated(store, propObj)) continue;
    assertSupportedShapePredicates(store, propObj, NESTED_PROP_SH_PREDICATES, 'nested sh:property inside sh:qualifiedValueShape');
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
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(!(${datatypeValidExpr(vVar, dt.value, serializeSparqlTerm(dt))})) }`);
    }
    for (const cls of store.getObjects(propObj, SH + 'class', null)) {
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(isLiteral(${vVar}) || NOT EXISTS { ${vVar} <${RDF}type>/<${RDFS}subClassOf>* ${serializeSparqlTerm(cls)} }) }`);
    }
    for (const nk of store.getObjects(propObj, SH + 'nodeKind', null)) {
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(${negatedNodeKindExpr(vVar, nk.value)}) }`);
    }
    for (const [pred, op] of VALUE_RANGE_OPS) {
      for (const bound of store.getObjects(propObj, SH + pred, null)) {
        const okVar = nextVar('qok');
        parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . BIND((${vVar} ${op} ${serializeSparqlTerm(bound)}) AS ${okVar}) FILTER(!BOUND(${okVar}) || !${okVar}) }`);
      }
    }
    for (const minLen of store.getObjects(propObj, SH + 'minLength', null)) {
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(isBlank(${vVar}) || STRLEN(STR(${vVar})) < ${Number(minLen.value)}) }`);
    }
    for (const maxLen of store.getObjects(propObj, SH + 'maxLength', null)) {
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(isBlank(${vVar}) || STRLEN(STR(${vVar})) > ${Number(maxLen.value)}) }`);
    }
    const propPat = store.getObjects(propObj, SH + 'pattern', null)[0];
    if (propPat) {
      const propFlags = store.getObjects(propObj, SH + 'flags', null)[0]?.value ?? '';
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(isBlank(${vVar}) || !REGEX(STR(${vVar}), ${JSON.stringify(propPat.value)}, ${JSON.stringify(propFlags)})) }`);
    }
    for (const listRoot of store.getObjects(propObj, SH + 'in', null)) {
      const items = readRdfList(store, listRoot, new Set()).map(serializeSparqlTerm);
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(${sameTermMembershipExpr(vVar, items, true)}) }`);
    }
    for (const listRoot of store.getObjects(propObj, SH + 'languageIn', null)) {
      const tags = readRdfList(store, listRoot, new Set()).map((t) => {
        if (t.termType !== 'Literal') throw new Error('SHACL languageIn requires string literals');
        return `LANGMATCHES(LANG(${vVar}), ${JSON.stringify(t.value)})`;
      });
      const cond = tags.length === 0 ? 'true' : `!(${tags.join(' || ')})`;
      parts.push(`FILTER NOT EXISTS { ${nodeVar} ${pTerm} ${vVar} . FILTER(!isLiteral(${vVar}) || LANG(${vVar}) = "" || ${cond}) }`);
    }
  }
  return parts.join(' ');
}
