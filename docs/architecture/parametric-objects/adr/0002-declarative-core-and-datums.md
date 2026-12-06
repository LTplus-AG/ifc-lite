---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Declarative core, no constraint solver, datums for authoring

**Release:** v1.0 for the declarative core. Datums v1.1; frame datums derived from expressions v1.3.


## Context and Problem Statement

What may a definition contain to compute its result? Research reports 03, 04 and 07 make the same
point: constraint solvers do not give the same answer across implementations (multiple valid roots,
initial-guess dependence), and STEP parametric exchange failed partly on this
([03](../research/03-bricscad-autocad.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)). Script-based systems (GDL, PythonParts, Grasshopper) are
expressive but tied to one interpreter and hard to specify or sandbox
([02](../research/02-gdl-pythonparts.md)). Most door, window and casework families are reference
planes locked by offsets, equal spacing and labelled dimensions; their authors are not programmers
and should not have to compute every coordinate by formula.

## Decision Drivers

* Two implementations written from the spec must produce the same result.
* Manufacturer content arrives inside project files and is untrusted.
* Generative assemblies (stairs, curtain walls) must still be expressible.
* Authors need a way to place geometry without writing coordinates.

## Considered Options

* Declarative core (expressions, op graph, tables) with named datums
* Declarative core plus Wasm in v1.0
* Sketch constraints solved at authoring time and baked to formulas
* Scripts (JS or Python) as the core

## Decision Outcome

Chosen option: "declarative core with datums". Definitions contain only the expression
language ([0003](0003-expression-language-units-and-geometric-types.md)), the geometry op
graph ([0005](0005-geometry-ops-emit-procedural-tier.md)) and tables
([0007](0007-types-instances-variant-tables-and-parameter-identity.md)). No solver runs at
evaluation time. An authoring tool may use any method internally, but what it publishes
contains no constraints to solve.

**Datums** (v1.1, [spec sketch](../spec-sketch.md#datums)):

* A datum is a plane normal to `x`, `y` or `z`, or an axis where two non-parallel planes
  meet, in a named frame: the object frame by default, or (v1.3) a frame datum named by `in`.
* Definitions: `plane` + `at`, `offset` of another datum `by` an expression, `midpoint` of
  two parallel datums (the EQ case), `mirror` of a datum about another.
* An `offset` whose `by` is a single input reference is a labelled dimension. The viewer
  draws it; a grip on it edits that input.
* In an expression a datum is its signed offset, a length. Ops place geometry between
  datums (`block` with `x: [left, right]`). A datum in the wrong axis slot or frame is a
  load error.
* Datums are sugar over the expression DAG; cycles are a load error. Nothing is solved.
* Scope: catalog products, openings and framed assemblies. Path-driven systems (v1.2) use
  path functions ([0003](0003-expression-language-units-and-geometric-types.md)).

That datums cover most door, window and casework products without a solver is a hypothesis.
M2 is planned to test it on a set of such products, not yet chosen, and report which needed a
workaround.

A sandboxed Wasm profile is not part of this decision. If M4 shows cases the core cannot
express, it is a possible future investigation, with its own threat model and no runtime
commitment.

### Consequences

* Evaluation can be specified and tested as a function of declared inputs,
  with cycles and cost-model violations rejected at load.
* No LGPL or GPL solver code enters the reference evaluator.
* Grips come from the data, not from a separate handle declaration.
* Datums are directional: `right` is `left + width`, not "the distance
  between them is width". Authors used to Revit flex constraints may reject this.
* Some generative objects may be awkward in the declarative core.
