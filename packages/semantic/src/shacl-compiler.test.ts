/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { compileShaclShapes } from './shacl-compiler.js';

const PREFIXES = `
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.invalid/code#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
`;

describe('compileShaclShapes — supported bounded subset', () => {
  it('compiles property comparisons, cardinality, ranges, qualified shapes, and sh:sparql', () => {
    const shapes = `${PREFIXES}
      ex:HeightCheck a sh:NodeShape ;
        sh:targetClass ex:Check ;
        sh:property [
          sh:path ex:actual ;
          sh:lessThanOrEquals ex:maximum ;
          sh:message "actual exceeds maximum" ;
        ] ;
        sh:property [
          sh:path ex:minimum ;
          sh:lessThanOrEquals ex:actual ;
          sh:message "actual below minimum" ;
        ] .

      ex:UncheckableWarning a sh:NodeShape ;
        sh:targetSubjectsOf ex:uncheckableReason ;
        sh:property [
          sh:path ex:uncheckableReason ;
          sh:maxCount 0 ;
          sh:severity sh:Warning ;
          sh:message "element cannot be checked" ;
        ] .

      ex:MainFacadeCount a sh:NodeShape ;
        sh:targetSubjectsOf ex:requiresMainFacade ;
        sh:property [
          sh:path ex:hasFacade ;
          sh:qualifiedValueShape [
            sh:property [
              sh:path ex:isMainFacade ;
              sh:hasValue true ;
            ]
          ] ;
          sh:qualifiedMinCount 1 ;
          sh:qualifiedMaxCount 1 ;
          sh:message "building must have exactly one main facade" ;
        ] .

      ex:PrefixDecl a sh:NodeShape ;
        sh:declare [
          sh:prefix "ex" ;
          sh:namespace "https://example.invalid/code#"^^xsd:anyURI ;
        ] .

      ex:RoofRequired a sh:NodeShape ;
        sh:targetClass ex:Building ;
        sh:sparql [
          sh:prefixes ex:PrefixDecl ;
          sh:select "SELECT $this WHERE { FILTER NOT EXISTS { $this ex:hasElement ?e . ?e a ex:Roof . } }" ;
          sh:message "building has no roof element" ;
        ] .

      ex:UntargetedDataQuality a sh:NodeShape ;
        sh:property [
          sh:path ex:parcelArea ;
          sh:minCount 1 ;
          sh:minExclusive 0 ;
        ] .
    `;

    const program = compileShaclShapes(shapes);
    expect(program.targetedShapes).toBe(4);
    expect(program.checks.length).toBe(6);
    expect(program.checks.some((c) => c.sourceConstraintComponent.endsWith('LessThanOrEqualsConstraintComponent'))).toBe(true);
    expect(program.checks.some((c) => c.sourceConstraintComponent.endsWith('QualifiedMinCountConstraintComponent'))).toBe(true);
    expect(program.checks.some((c) => c.sourceConstraintComponent.endsWith('QualifiedMaxCountConstraintComponent'))).toBe(true);
    expect(program.checks.some((c) => c.severity === 'Warning' && !c.hasValueBinding)).toBe(true);
    const sparqlCheck = program.checks.find((c) => c.isSparqlConstraint);
    expect(sparqlCheck?.query).toContain('PREFIX ex: <https://example.invalid/code#>');
    expect(sparqlCheck?.query).toContain('FILTER NOT EXISTS { ?this ex:hasElement ?e . ?e a ex:Roof . }');
    expect(sparqlCheck?.query).not.toContain('$this');
  });

  it('skips deactivated shapes and properties', () => {
    const shapes = `${PREFIXES}
      ex:Disabled a sh:NodeShape ;
        sh:targetClass ex:Wall ;
        sh:deactivated true ;
        sh:property [ sh:path ex:height ; sh:minCount 1 ] .
    `;
    const program = compileShaclShapes(shapes);
    expect(program.checks).toEqual([]);
  });
});

describe('compileShaclShapes — fail-closed rejections', () => {
  it('rejects unsupported SHACL constraints and shape types', () => {
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:NodeShape ;
        sh:targetClass ex:Wall ;
        sh:js [ ] .
    `)).toThrow(/Unsupported SHACL constraint/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:NodeShape ;
        sh:targetClass ex:Wall ;
        sh:or ( [ sh:datatype xsd:string ] ) .
    `)).toThrow(/Unsupported SHACL constraint/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:JSFunction .
    `)).toThrow(/Unsupported SHACL shape declaration/);
  });

  it('rejects complex non-IRI property paths, implicit class shapes, and cyclic shapes', () => {
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:NodeShape ;
        sh:targetClass ex:Wall ;
        sh:property [ sh:path [ sh:inversePath ex:partOf ] ; sh:minCount 1 ] .
    `)).toThrow(/Unsupported SHACL constraint|Only direct IRI property paths/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Wall a rdfs:Class, sh:NodeShape ;
        sh:property [ sh:path ex:name ; sh:minCount 1 ] .
    `)).toThrow(/Implicit class shapes/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:A a sh:NodeShape ;
        sh:targetClass ex:Wall ;
        sh:property ex:B .
      ex:B sh:path ex:next ;
        sh:qualifiedValueShape ex:A ;
        sh:qualifiedMinCount 1 .
    `)).toThrow(/Cyclic SHACL shape/);
  });

  it('rejects malformed or cyclic RDF lists and unsafe sh:sparql queries', () => {
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:NodeShape ;
        sh:targetClass ex:Wall ;
        sh:property [ sh:path ex:tag ; sh:in _:l1 ] .
      _:l1 <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> "a" ;
           <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> _:l1 .
    `)).toThrow(/Cyclic or oversized SHACL RDF list/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:NodeShape ;
        sh:targetClass ex:Building ;
        sh:sparql [
          sh:select "SELECT $this WHERE { SERVICE <https://evil.invalid/sparql> { $this ?p ?o } }"
        ] .
    `)).toThrow(/SERVICE/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:Bad a sh:NodeShape ;
        sh:targetClass ex:Building ;
        sh:sparql [
          sh:select "DELETE WHERE { ?s ?p ?o }"
        ] .
    `)).toThrow(/SELECT and CONSTRUCT/);
  });

  it('compiles targeted sh:PropertyShape and fails closed on unhandled constraints in any context', () => {
    const targetedProp = compileShaclShapes(`${PREFIXES}
      ex:MustHaveName a sh:PropertyShape ;
        sh:targetNode ex:w1 ;
        sh:path ex:name ;
        sh:minCount 1 .
    `);
    expect(targetedProp.checks).toHaveLength(1);
    expect(targetedProp.checks[0].path).toBe('https://example.invalid/code#name');

    // Named property shapes under a NodeShape report their own sourceShape ID, not the parent's.
    const namedProps = compileShaclShapes(`${PREFIXES}
      ex:Parent a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:property ex:ReqA, ex:ReqB .
      ex:ReqA sh:path ex:a ; sh:minCount 1 .
      ex:ReqB sh:path ex:b ; sh:minCount 1 .
    `);
    expect(namedProps.checks.map((c) => c.sourceShape).sort()).toEqual([
      'https://example.invalid/code#ReqA',
      'https://example.invalid/code#ReqB',
    ]);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:BadNodeShape a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:minCount 1 .
    `)).toThrow(/Unsupported SHACL constraint/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:BadNested a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:property [
          sh:path ex:part ;
          sh:qualifiedValueShape [
            sh:closed true ;
          ] ;
          sh:qualifiedMinCount 1 ;
        ] .
    `)).toThrow(/Unsupported SHACL constraint/);

    // Reject missing $this projection, global LIMIT, non-resource sh:sparql, and invalid $PATH
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:NoThis a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "SELECT ?v WHERE { BIND(1 AS ?v) }" ] .
    `)).toThrow(/project \$this/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:WithLimit a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "SELECT $this WHERE { $this <urn:p> ?v } LIMIT 1" ] .
    `)).toThrow(/LIMIT\/OFFSET/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:BadSparqlObj a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql "not a constraint node" .
    `)).toThrow(/sh:sparql constraint must reference a resource/);

    // Leading comment containing WHERE { must not capture target-pattern injection
    const commentWhere = compileShaclShapes(`${PREFIXES}
      ex:CommentWhere a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select """# comment WHERE {
SELECT $this WHERE { $this <urn:p> ?v }""" ] .
    `);
    expect(commentWhere.checks[0].query).toMatch(/SELECT \?this WHERE \{ \{ SELECT DISTINCT \?this/);

    // $PATH resolved on targeted sh:PropertyShape (even after comparison `<` operator) and rejected on sh:NodeShape
    const propPathSparql = compileShaclShapes(`${PREFIXES}
      ex:PropSparql a sh:PropertyShape ;
        sh:targetNode ex:w1 ;
        sh:path ex:height ;
        sh:sparql [ sh:select "SELECT $this (?a < ?b AS ?cmp) WHERE { $this <urn:flag> ?n . FILTER(?n < 5) $this $PATH ?v . FILTER(?v > 15) }" ] .
    `);
    expect(propPathSparql.checks[0].query).toContain('<https://example.invalid/code#height>');
    expect(propPathSparql.checks[0].query).not.toContain('$PATH');
    expect(propPathSparql.checks[0].query).toMatch(/WHERE \{ \{ SELECT DISTINCT \?this/);

    // Relative IRIs containing `$this` (e.g., `<items$this>`) must be preserved unchanged.
    const relIriSparql = compileShaclShapes(`${PREFIXES}
      ex:RelIri a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "BASE <https://example.invalid/> SELECT $this WHERE { $this <items$this> ?v }" ] .
    `);
    expect(relIriSparql.checks[0].query).toContain('<items$this>');
    expect(relIriSparql.checks[0].query).not.toContain('<items?this>');

    // Adjacent variables (`$this$PATH ?v`) are distinct SPARQL tokens and both must be substituted.
    const adjacentVarsSparql = compileShaclShapes(`${PREFIXES}
      ex:AdjVars a sh:PropertyShape ;
        sh:targetNode ex:w1 ;
        sh:path ex:height ;
        sh:sparql [ sh:select "SELECT $this WHERE { $this$PATH ?v }" ] .
    `);
    expect(adjacentVarsSparql.checks[0].query).toContain('?this<https://example.invalid/code#height>');
    expect(adjacentVarsSparql.checks[0].query).not.toContain('$PATH');

    // Escaped `#` and `'` in prefixed names must not start a comment or string; bare CR (\r) must end a comment;
    // Unicode VARNAME continuation (`?PATHé`) must not be truncated.
    const lexicalEdgeSparql = compileShaclShapes(`${PREFIXES}
      ex:LexEdge a sh:PropertyShape ;
        sh:targetNode ex:w1 ;
        sh:path ex:height ;
        sh:sparql [ sh:select """PREFIX p: <urn:>
SELECT $this WHERE { # cr-comment\r$this p:flag\\\\#x ?n . $this p:flag\\\\'x ?m . $this $PATH ?PATHé . FILTER(?PATHé > 1) }""" ] .
    `);
    expect(lexicalEdgeSparql.checks[0].query).toContain("?this p:flag\\'x ?m");
    expect(lexicalEdgeSparql.checks[0].query).toContain('?this <https://example.invalid/code#height> ?PATHé');
    expect(lexicalEdgeSparql.checks[0].query).toContain('FILTER(?PATHé > 1)');
    expect(lexicalEdgeSparql.checks[0].query).not.toContain('$PATH');

    // Aliased aggregate `(SAMPLE(?x) AS ?this)` must not pass as bare `$this` projection.
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:AliasThis a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "SELECT (SAMPLE(?x) AS ?this) WHERE { ?y <urn:p> ?x }" ] .
    `)).toThrow(/project \$this/);

    // Nested scopes that reference `$this` without binding it in a direct triple pattern must be rejected
    // (otherwise bottom-up SPARQL evaluation leaves `?this` unbound and can drop SHACL violations).
    for (const badNested of [
      'SELECT $this WHERE { { FILTER NOT EXISTS { $this <urn:p> ?v } } }',
      'SELECT $this WHERE { { $this <urn:a> ?x } UNION { FILTER NOT EXISTS { $this <urn:p> ?v } } }',
      'SELECT $this WHERE { OPTIONAL { FILTER NOT EXISTS { $this <urn:p> ?v } } }',
      'SELECT $this WHERE { { BIND(STR($this) AS ?s) } }',
      'SELECT $this WHERE { { SELECT ?x WHERE { $this <urn:p> ?x } } }',
    ]) {
      expect(() => compileShaclShapes(`${PREFIXES}
        ex:BadNested a sh:NodeShape ;
          sh:targetNode ex:w1 ;
          sh:sparql [ sh:select "${badNested}" ] .
      `)).toThrow(/nested scope|subqueries/);
    }

    // Nested group that binds `$this` via a direct triple pattern before FILTER NOT EXISTS is accepted.
    const boundNested = compileShaclShapes(`${PREFIXES}
      ex:BoundNested a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "SELECT $this WHERE { { $this <urn:a> ?x . FILTER NOT EXISTS { $this <urn:p> ?v } } }" ] .
    `);
    expect(boundNested.checks[0].query).toContain('{ ?this <urn:a> ?x . FILTER NOT EXISTS { ?this <urn:p> ?v } }');

    // Nested subquery LIMIT/OFFSET must be rejected before batching focus nodes.
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:NestedLimit a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "SELECT $this WHERE { { SELECT $this WHERE { $this <urn:p> ?v } ORDER BY $this LIMIT 1 } }" ] .
    `)).toThrow(/LIMIT\/OFFSET/);

    expect(() => compileShaclShapes(`${PREFIXES}
      ex:NodePathSparql a sh:NodeShape ;
        sh:targetNode ex:w1 ;
        sh:sparql [ sh:select "SELECT $this WHERE { $this $PATH ?v }" ] .
    `)).toThrow(/\$PATH/);

    // Generated query exceeding 64 KiB rejected during compilation
    const manyTargets = Array.from({ length: 1800 }, (_, i) => `<https://example.invalid/very-long-target-node-identifier/${i}>`).join(', ');
    expect(() => compileShaclShapes(`${PREFIXES}
      ex:HugeTargets a sh:NodeShape ;
        sh:targetNode ${manyTargets} ;
        sh:property [ sh:path ex:p ; sh:minCount 1 ] .
    `)).toThrow(/65536 byte limit/);
  });
});
