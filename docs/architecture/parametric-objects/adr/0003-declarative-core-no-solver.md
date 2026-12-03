---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Declarative core, no constraint solver, Wasm reserved for v2

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

What may a definition contain to compute its result? All seven research reports agree on
one point: constraint solvers do not give the same answer across implementations
(multiple valid roots, initial-guess dependence), and STEP parametric exchange failed
partly on this ([03](../research/03-bricscad-autocad.md), [04](../research/04-catia-mcad-codecad.md)).
Script-based systems (GDL, PythonParts, Grasshopper) are expressive but tied to one
interpreter and hard to specify or sandbox ([02](../research/02-gdl-pythonparts.md)).
Content authors used to Revit reference planes are not programmers and should not have to
compute every coordinate by formula.

## Decision Drivers

* Two independent implementations must produce the same result from the spec alone.
* Untrusted manufacturer content runs in browsers.
* Generative assemblies (stairs, curtain walls) must still be expressible.
* Authors need a way to place geometry without writing coordinates.

## Considered Options

* Declarative core (expressions, op graph, tables); signed, metered Wasm profile in v2
* Declarative core plus Wasm in v1
* Declarative only, permanently
* Scripts (JS or Python) as the core

## Decision Outcome

Chosen option: "declarative core, Wasm reserved for v2". v1 definitions contain only the
expression language ([0004](0004-expression-language.md)), the geometry op graph
([0007](0007-geometry-ops-emit-procedural-tier.md)) and variant tables
([0009](0009-types-instances-and-variant-tables.md)). No solver runs at evaluation time or in
v1 authoring tools. Authors place geometry with datums: named reference planes and axes
defined as an offset, midpoint or mirror of other datums, with labelled dimensions bound to
inputs ([0023](0023-datums-authoring-without-solver.md)). Datums are sugar over the expression
DAG.

The v2 Wasm profile (core module, no imports, deterministic subset, own libm, memory and
fuel limits, signed) is designed during M4 and shipped only if M4 shows cases the core
cannot express. A written threat model is an M4 exit criterion.

### Consequences

* Good, because evaluation is a pure, total function that can be specified and tested.
* Good, because no LGPL or GPL solver code enters the reference evaluator.
* Good, because datums cover most door, window and casework families without a solver.
* Bad, because datums are directional: an author cannot state a constraint and let the
  tool solve it.
* Bad, because some generative objects may be awkward until v2.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): "none ships in v1 authoring tools either" now comes
with datums as the authoring answer (practitioner finding 4); the Wasm threat model is an M4
exit criterion (security finding 8).
