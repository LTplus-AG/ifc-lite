---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Declarative core, no constraint solver, datums for authoring, Wasm reserved for v2

**Release:** v1.0 for the declarative core. Datums v1.1; frame datums derived from expressions v1.3. The Wasm decision is made in M4.

**Awaiting owner ratification:** datums (reference planes without a solver) are the authoring answer, and they arrive in v1.1 rather than v1.0.

## Context and Problem Statement

What may a definition contain to compute its result? Research reports 03, 04 and 07 make
the same point: constraint solvers do not give the same answer across implementations
(multiple valid roots, initial-guess dependence), and STEP parametric exchange failed
partly on this ([03](../research/03-bricscad-autocad.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)). Script-based systems (GDL, PythonParts,
Grasshopper) are expressive but tied to one interpreter and hard to specify or sandbox
([02](../research/02-gdl-pythonparts.md)). Most door, window and casework families are
reference planes locked by offsets, equal spacing and labelled dimensions; their authors are
not programmers and should not have to compute every coordinate by formula.

## Decision Drivers

* Two independent implementations must produce the same result from the spec alone.
* Untrusted manufacturer content runs in browsers.
* Generative assemblies (stairs, curtain walls) must still be expressible.
* Authors need a way to place geometry without writing coordinates.

## Considered Options

* Declarative core (expressions, op graph, tables) with named datums; signed, metered Wasm profile in v2
* Declarative core plus Wasm in v1
* Sketch constraints solved at authoring time and baked to formulas
* Scripts (JS or Python) as the core

## Decision Outcome

Chosen option: "declarative core with datums, Wasm reserved for v2". Definitions contain
only the expression language ([0003](0003-expression-language-units-and-geometric-types.md)),
the geometry op graph ([0005](0005-geometry-ops-emit-procedural-tier.md)) and tables
([0007](0007-types-instances-variant-tables-and-parameter-identity.md)). No solver runs at
evaluation time or in authoring tools.

**Datums** ([spec sketch](../spec-sketch.md#datums)):

* A datum is a plane normal to `x`, `y` or `z`, or an axis where two non-parallel planes
  meet, in a named frame: the object frame by default, or a frame datum named by `in`.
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

That datums cover most door, window and casework families without a solver is a hypothesis.
M2 will test it by porting a named set of such families and reporting which needed a
workaround.

The v2 Wasm profile (core module, no imports, deterministic subset, own math library,
memory and fuel limits, signed) will be designed during M4 and shipped only if M4 shows
cases the core cannot express. A written threat model is an M4 exit criterion.

### Consequences

* Good, because evaluation is a pure, total function that can be specified and tested.
* Good, because no LGPL or GPL solver code enters the reference evaluator.
* Good, because grips come from the data, not from a separate handle declaration.
* Bad, because datums are directional: `right` is `left + width`, not "the distance
  between them is width". Authors used to Revit flex constraints may reject this.
* Bad, because some generative objects may be awkward until v2.
