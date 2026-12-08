/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluateSemanticRules, setCompiledSemanticWasmModule } from './rule-runner.js';

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(here, '../../wasm/pkg-semantic/ifc-lite-semantic_bg.wasm');
const hasWasm = existsSync(wasmPath);

if (hasWasm) {
  setCompiledSemanticWasmModule(new WebAssembly.Module(readFileSync(wasmPath)));
}

const SYNTHETIC_ONTOLOGY = `
@prefix ex: <https://example.invalid/zoning#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

ex:HeightCheck rdfs:subClassOf ex:ComplianceCheck .
ex:SetbackCheck rdfs:subClassOf ex:ComplianceCheck .
`;

const SYNTHETIC_DATA = `
@prefix ex: <https://example.invalid/zoning#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

ex:building-1 a ex:Building ;
  ex:requiresMainFacade true ;
  ex:parcelArea "420.50"^^xsd:decimal ;
  ex:measuredHeight "11.400"^^xsd:decimal ;
  ex:maxAllowedHeight "10.0"^^xsd:decimal ;
  ex:minRequiredSetback "5.00"^^xsd:decimal ;
  ex:measuredSetback "3.50"^^xsd:decimal ;
  ex:hasFacade ex:facade-south, ex:facade-north ;
  ex:hasElement ex:roof-1 .

ex:facade-south ex:isMainFacade true .
ex:facade-north ex:isMainFacade false .
ex:roof-1 a ex:Roof .

ex:building-2 a ex:Building ;
  ex:requiresMainFacade true ;
  ex:uncheckableReason "missing site boundary" ;
  ex:hasFacade ex:facade-east, ex:facade-west .

ex:facade-east ex:isMainFacade true .
ex:facade-west ex:isMainFacade true .
`;

const SYNTHETIC_SHAPES = `
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://example.invalid/zoning#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

ex:CompareShape a sh:NodeShape ;
  sh:targetClass ex:ComplianceCheck ;
  sh:property [
    sh:path ex:actual ;
    sh:lessThanOrEquals ex:maximum ;
    sh:message "exceeds maximum" ;
  ] ;
  sh:property [
    sh:path ex:minimum ;
    sh:lessThanOrEquals ex:actual ;
    sh:message "below minimum" ;
  ] .

ex:UncheckableShape a sh:NodeShape ;
  sh:targetSubjectsOf ex:uncheckableReason ;
  sh:property [
    sh:path ex:uncheckableReason ;
    sh:maxCount 0 ;
    sh:severity sh:Warning ;
    sh:message "not checkable" ;
  ] .

ex:ExactlyOneMainFacade a sh:NodeShape ;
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
    sh:message "must have exactly one main facade" ;
  ] .

ex:PrefixSet a sh:NodeShape ;
  sh:declare [
    sh:prefix "ex" ;
    sh:namespace "https://example.invalid/zoning#"^^xsd:anyURI ;
  ] .

ex:RoofPresence a sh:NodeShape ;
  sh:targetClass ex:Building ;
  sh:sparql [
    sh:prefixes ex:PrefixSet ;
    sh:select "SELECT $this WHERE { FILTER NOT EXISTS { $this ex:hasElement ?e . ?e a ex:Roof . } }" ;
    sh:message "missing roof element" ;
  ] .
`;

describe.skipIf(!hasWasm)('evaluateSemanticRules (metered Oxigraph Wasm)', () => {
  it('runs chained CONSTRUCT operations, compiled SHACL checks, and verdict SELECT queries', async () => {
    const result = await evaluateSemanticRules({
      inputs: [
        { content: SYNTHETIC_ONTOLOGY, format: 'turtle', skolemPrefix: 'onto1' },
        { content: SYNTHETIC_DATA, format: 'turtle' },
      ],
      canonicalizeNumbers: true,
      operations: [
        {
          id: 'derive-height-check',
          skolemPrefix: 'op1',
          returnTriples: 'added',
          query: `
            PREFIX ex: <https://example.invalid/zoning#>
            CONSTRUCT {
              _:chk a ex:HeightCheck ;
                ex:subject ?b ;
                ex:actual ?h ;
                ex:maximum ?max .
            } WHERE {
              ?b a ex:Building ; ex:measuredHeight ?h ; ex:maxAllowedHeight ?max .
            }
          `,
        },
        {
          id: 'derive-setback-check',
          skolemPrefix: 'op2',
          query: `
            PREFIX ex: <https://example.invalid/zoning#>
            CONSTRUCT {
              _:chk a ex:SetbackCheck ;
                ex:subject ?b ;
                ex:actual ?s ;
                ex:minimum ?min .
            } WHERE {
              ?b a ex:Building ; ex:measuredSetback ?s ; ex:minRequiredSetback ?min .
            }
          `,
        },
      ],
      shapes: SYNTHETIC_SHAPES,
      queries: [
        {
          id: 'checks',
          query: `
            PREFIX ex: <https://example.invalid/zoning#>
            PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
            SELECT ?check ?subject ?actual WHERE {
              ?check a/rdfs:subClassOf* ex:ComplianceCheck ;
                ex:subject ?subject ;
                ex:actual ?actual .
            } ORDER BY ?check
          `,
        },
      ],
    });

    expect(result.operations).toHaveLength(2);
    expect(result.operations[0].constructed).toBe(4);
    expect(result.operations[0].added).toBe(4);
    expect(result.operations[0].triples).toContain('<urn:skolem:op1:b0>');
    expect(result.operations[0].triples).toContain('"11.4"^^<http://www.w3.org/2001/XMLSchema#decimal>');
    expect(result.operations[1].triples).toBeUndefined();

    // Expected 5 SHACL findings:
    // 1. Height violation on op1:b0 (actual 11.4 > maximum 10)
    // 2. Setback violation on op2:b0 (minimum 5 > actual 3.5)
    // 3. Warning on building-2 (uncheckableReason maxCount 0)
    // 4. QualifiedMaxCount violation on building-2 (2 main facades > 1)
    // 5. sh:sparql violation on building-2 (missing roof element)
    expect(result.findings).toHaveLength(5);
    expect(result.findings.find((f) => f.focusNode === 'urn:skolem:op1:b0')).toMatchObject({
      path: 'https://example.invalid/zoning#actual',
      value: '11.4',
      severity: 'Violation',
    });
    expect(result.findings.find((f) => f.focusNode === 'urn:skolem:op2:b0')).toMatchObject({
      path: 'https://example.invalid/zoning#minimum',
      value: '5',
      severity: 'Violation',
    });
    expect(result.findings.find((f) => f.severity === 'Warning')).toMatchObject({
      focusNode: 'https://example.invalid/zoning#building-2',
      path: 'https://example.invalid/zoning#uncheckableReason',
    });
    expect(result.findings.find((f) => f.sourceConstraintComponent?.endsWith('QualifiedMaxCountConstraintComponent'))).toMatchObject({
      focusNode: 'https://example.invalid/zoning#building-2',
      path: 'https://example.invalid/zoning#hasFacade',
      severity: 'Violation',
    });
    expect(result.findings.find((f) => f.sourceConstraintComponent?.endsWith('SPARQLConstraintComponent'))).toMatchObject({
      focusNode: 'https://example.invalid/zoning#building-2',
      message: 'missing roof element',
      severity: 'Violation',
    });

    expect(result.queries).toHaveLength(1);
    expect(result.queries[0].rows).toHaveLength(2);
    expect(result.metrics.remainingFuel).toBeGreaterThan(0);
    expect(result.metrics.remainingFuel).toBeLessThan(1_000_000_000);
    expect(result.metrics.wasmMemoryBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
  });

  it('enforces output triple cap, finding cap, graph triple cap, and fuel cap with clean recovery', async () => {
    await expect(evaluateSemanticRules({
      inputs: [{ content: SYNTHETIC_DATA, format: 'turtle' }],
      operations: [{
        id: 'overflow-triples',
        query: 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
      }],
      limits: { maxOutputTriples: 2 },
    })).rejects.toThrow(/graph triple limit/);

    await expect(evaluateSemanticRules({
      inputs: [{ content: SYNTHETIC_DATA, format: 'turtle' }],
      limits: { maxGraphTriples: 3 },
    })).rejects.toThrow(/private graph triple limit/);

    await expect(evaluateSemanticRules({
      inputs: [{ content: SYNTHETIC_DATA, format: 'turtle' }],
      shapes: SYNTHETIC_SHAPES,
      limits: { maxFindings: 1 },
    })).rejects.toThrow(/SHACL report finding limit/);

    await expect(evaluateSemanticRules({
      inputs: [{ content: SYNTHETIC_DATA, format: 'turtle' }],
      limits: { fuelLimit: 10 },
    })).rejects.toThrow(/WebAssembly fuel limit/);

    // Subsequent invocation after fuel trap succeeds cleanly on a fresh instance.
    const recovered = await evaluateSemanticRules({
      inputs: [{ content: '<urn:a> <urn:p> "ok" .', format: 'ntriples' }],
      queries: [{ id: 'q', query: 'SELECT ?o WHERE { <urn:a> <urn:p> ?o }' }],
    });
    expect(recovered.queries[0].rows).toEqual([{ o: { type: 'literal', value: 'ok' } }]);
  });

  it('refuses non-CONSTRUCT operations, non-SELECT queries, and SERVICE/UPDATE queries', async () => {
    await expect(evaluateSemanticRules({
      inputs: [{ content: '<urn:a> <urn:p> "ok" .', format: 'ntriples' }],
      operations: [{ id: 'bad', query: 'SELECT ?s WHERE { ?s ?p ?o }' }],
    })).rejects.toThrow(/CONSTRUCT/);

    await expect(evaluateSemanticRules({
      inputs: [{ content: '<urn:a> <urn:p> "ok" .', format: 'ntriples' }],
      queries: [{ id: 'bad', query: 'SELECT ?s WHERE { SERVICE <https://evil.invalid/> { ?s ?p ?o } }' }],
    })).rejects.toThrow(/SERVICE/);
  });

  it('keeps distinct forbidden predicates on sh:closed shapes and permits exact maxFindings when later checks pass', async () => {
    const closedData = `
      @prefix ex: <https://example.invalid/ex#> .
      ex:a a ex:Item ;
        ex:allowed "ok" ;
        ex:p "x" ;
        ex:q "x" .
    `;
    const closedShapes = `
      @prefix sh: <http://www.w3.org/ns/shacl#> .
      @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
      @prefix ex: <https://example.invalid/ex#> .
      ex:ClosedShape a sh:NodeShape ;
        sh:targetClass ex:Item ;
        sh:closed true ;
        sh:ignoredProperties ( rdf:type ) ;
        sh:property [ sh:path ex:allowed ] .
    `;
    const closedResult = await evaluateSemanticRules({
      inputs: [{ content: closedData, format: 'turtle' }],
      shapes: closedShapes,
    });
    expect(closedResult.findings).toHaveLength(2);
    expect(closedResult.findings.map((f) => f.path).sort()).toEqual([
      'https://example.invalid/ex#p',
      'https://example.invalid/ex#q',
    ]);

    const boundaryShapes = `
      @prefix sh: <http://www.w3.org/ns/shacl#> .
      @prefix ex: <https://example.invalid/ex#> .
      ex:CheckA a sh:NodeShape ;
        sh:targetNode ex:a ;
        sh:property [ sh:path ex:missing ; sh:minCount 1 ] .
      ex:CheckB a sh:NodeShape ;
        sh:targetNode ex:a ;
        sh:property [ sh:path ex:allowed ; sh:minCount 1 ] .
    `;
    const boundaryResult = await evaluateSemanticRules({
      inputs: [{ content: closedData, format: 'turtle' }],
      shapes: boundaryShapes,
      limits: { maxFindings: 1 },
    });
    expect(boundaryResult.findings).toHaveLength(1);
    expect(boundaryResult.findings[0].path).toBe('https://example.invalid/ex#missing');

    // Targeted sh:PropertyShape + sh:minLength inside sh:qualifiedValueShape + accumulate:false/returnTriples:'added'
    const propAndQvsResult = await evaluateSemanticRules({
      inputs: [{
        content: `
          @prefix ex: <https://example.invalid/ex#> .
          ex:a a ex:Item ;
            ex:part ex:p1 .
          ex:p1 ex:code "ab" .
        `,
        format: 'turtle',
      }],
      operations: [{
        id: 'ephemeral',
        query: 'CONSTRUCT { <https://example.invalid/ex#a> <https://example.invalid/ex#tmp> "1" } WHERE { <https://example.invalid/ex#a> a ?t }',
        accumulate: false,
        returnTriples: 'added',
      }],
      shapes: `
        @prefix sh: <http://www.w3.org/ns/shacl#> .
        @prefix ex: <https://example.invalid/ex#> .
        ex:TargetedProp a sh:PropertyShape ;
          sh:targetNode ex:a ;
          sh:path ex:missing ;
          sh:minCount 1 .
        ex:QvsMinLen a sh:NodeShape ;
          sh:targetNode ex:a ;
          sh:property [
            sh:path ex:part ;
            sh:qualifiedValueShape [
              sh:property [
                sh:path ex:code ;
                sh:minLength 4 ;
              ] ;
            ] ;
            sh:qualifiedMinCount 1 ;
          ] .
      `,
    });
    expect(propAndQvsResult.operations[0].constructed).toBe(1);
    expect(propAndQvsResult.operations[0].added).toBe(0);
    expect(propAndQvsResult.operations[0].triples).toBe('');
    expect(propAndQvsResult.findings).toHaveLength(2);
    expect(propAndQvsResult.findings.map((f) => f.path).sort()).toEqual([
      'https://example.invalid/ex#missing',
      'https://example.invalid/ex#part',
    ]);
  });

  it('enforces RDF term identity on sh:hasValue/sh:in, lexical sh:datatype validity, duplicate skolemPrefix, and cumulative SELECT cap', async () => {
    const data = `
      @prefix ex: <https://example.invalid/ex#> .
      @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
      ex:n1 ex:num "1"^^xsd:integer ;
        ex:badInt "abc"^^xsd:integer ;
        ex:nbspInt "1\u00A0"^^xsd:integer ;
        ex:goodInt "42"^^xsd:integer ;
        ex:bigInt "9223372036854775808"^^xsd:integer ;
        ex:maxU64 "18446744073709551615"^^xsd:unsignedLong ;
        ex:overU64 "18446744073709551616"^^xsd:unsignedLong .
    `;
    const shapes = `
      @prefix sh: <http://www.w3.org/ns/shacl#> .
      @prefix ex: <https://example.invalid/ex#> .
      @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
      ex:NodeHasDecimalOne a sh:NodeShape ;
        sh:targetObjectsOf ex:num ;
        sh:hasValue "1"^^xsd:decimal .
      ex:InDecimalOne a sh:NodeShape ;
        sh:targetNode ex:n1 ;
        sh:property [ sh:path ex:num ; sh:in ( "1"^^xsd:decimal ) ] ;
        sh:property [ sh:path ex:badInt ; sh:datatype xsd:integer ] ;
        sh:property [ sh:path ex:nbspInt ; sh:datatype xsd:integer ] ;
        sh:property [ sh:path ex:goodInt ; sh:datatype xsd:integer ] ;
        sh:property [ sh:path ex:bigInt ; sh:datatype xsd:integer ] ;
        sh:property [ sh:path ex:maxU64 ; sh:datatype xsd:unsignedLong ] ;
        sh:property [ sh:path ex:overU64 ; sh:datatype xsd:unsignedLong ] .
    `;
    const res = await evaluateSemanticRules({
      inputs: [{ content: data, format: 'turtle' }],
      canonicalizeNumbers: true,
      shapes,
    });
    // Expect 5 findings: NodeHasDecimalOne (int 1 != decimal 1), InDecimalOne (int 1 not in [decimal 1]),
    // badInt ("abc" invalid xsd:integer), nbspInt ("1\u00A0" must stay invalid under canonicalizeNumbers),
    // overU64 (> u64::MAX).
    // goodInt ("42"), bigInt (> i64::MAX), and maxU64 (u64::MAX) must conform.
    expect(res.findings).toHaveLength(5);
    expect(res.findings.some((f) => f.path === 'https://example.invalid/ex#goodInt')).toBe(false);
    expect(res.findings.some((f) => f.path === 'https://example.invalid/ex#bigInt')).toBe(false);
    expect(res.findings.some((f) => f.path === 'https://example.invalid/ex#maxU64')).toBe(false);
    expect(res.findings.some((f) => f.path === 'https://example.invalid/ex#badInt')).toBe(true);
    expect(res.findings.some((f) => f.path === 'https://example.invalid/ex#nbspInt')).toBe(true);
    expect(res.findings.some((f) => f.path === 'https://example.invalid/ex#overU64')).toBe(true);
    expect(res.findings.some((f) => f.sourceConstraintComponent?.endsWith('HasValueConstraintComponent'))).toBe(true);
    expect(res.findings.some((f) => f.sourceConstraintComponent?.endsWith('InConstraintComponent'))).toBe(true);

    // Duplicate skolemPrefix across operations is refused before execution.
    await expect(evaluateSemanticRules({
      inputs: [{ content: '<urn:a> <urn:p> "1" .', format: 'ntriples' }],
      operations: [
        { id: 'op1', skolemPrefix: 'dup', query: 'CONSTRUCT { _:b <urn:x> "1" } WHERE { <urn:a> <urn:p> ?v }' },
        { id: 'op2', skolemPrefix: 'dup', query: 'CONSTRUCT { _:b <urn:y> "2" } WHERE { <urn:a> <urn:p> ?v }' },
      ],
    })).rejects.toThrow(/Duplicate skolemPrefix/);

    // Cumulative SELECT output byte cap rejects before returning oversized aggregate results.
    const bigLiteral = 'x'.repeat(25_000);
    const bigInput = Array.from({ length: 16 }, (_, i) => `<urn:s${i}> <urn:big> "${bigLiteral}" .`).join('\n');
    const manyQueries = Array.from({ length: 6 }, (_, i) => ({
      id: `q${i}`,
      query: 'SELECT ?s ?o WHERE { ?s <urn:big> ?o }',
    }));
    await expect(evaluateSemanticRules({
      inputs: [{ content: bigInput, format: 'ntriples' }],
      queries: manyQueries,
      limits: { maxOutputBytes: 512 * 1024 },
    })).rejects.toThrow(/cumulative SELECT output byte limit/);
  });

  it('evaluates $PATH substitution after escaped apostrophe in prefixed name and nested bound-$this scopes against real triples', async () => {
    const data = `
      <urn:a> <urn:flag'x> "1" ; <urn:q> "1" .
      <urn:b> <urn:flag'x> "1" ; <urn:p> "2" .
      <urn:c> <urn:tag> "1" .
      <urn:d> <urn:tag> "1" ; <urn:hasRoof> "yes" .
    `;
    const shapes = `
      @prefix sh: <http://www.w3.org/ns/shacl#> .
      @prefix p: <urn:> .
      <urn:PathAfterEscapedQuote> a sh:PropertyShape ;
        sh:targetNode <urn:a>, <urn:b> ;
        sh:path <urn:p> ;
        sh:sparql [
          sh:select """PREFIX p: <urn:>
SELECT $this WHERE { $this p:flag\\\\'x ?n . $this $PATH ?v }""" ;
          sh:message "forbidden p predicate" ;
        ] .
      <urn:NestedBoundThis> a sh:NodeShape ;
        sh:targetNode <urn:c>, <urn:d> ;
        sh:sparql [
          sh:select "SELECT $this WHERE { { $this <urn:tag> ?t . FILTER NOT EXISTS { $this <urn:hasRoof> ?r } } }" ;
          sh:message "missing roof" ;
        ] .
    `;
    const res = await evaluateSemanticRules({
      inputs: [{ content: data, format: 'turtle' }],
      shapes,
    });
    // <urn:a> only has <urn:q>, not <urn:p>, so it must NOT be reported (proves $PATH was substituted, not left unbound).
    // <urn:b> has <urn:flag'x> and <urn:p>, so it MUST be reported.
    // <urn:c> has <urn:tag> and no <urn:hasRoof>, so it MUST be reported even though <urn:d> has <urn:hasRoof>.
    expect(res.findings.map((f) => `${f.sourceShape}:${f.focusNode}`).sort()).toEqual([
      'urn:NestedBoundThis:urn:c',
      'urn:PathAfterEscapedQuote:urn:b',
    ]);
  });
});
