---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Datums: reference planes without a solver

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

[0003](0003-declarative-core-no-solver.md) rules out a solver. Revit and GDL content
teams are not programmers; computing every coordinate by formula is a barrier. Most door,
window and casework families are reference planes locked by offsets, equal spacing and
labelled dimensions (finding P4).

## Considered Options

* Named datums defined by offset, midpoint or mirror of other datums
* Sketch constraints solved at authoring time, baked to formulas
* Formulas only

## Decision Outcome

Chosen option: "named datums".

* A datum is a plane normal to `x`, `y` or `z` in the object frame, or an axis where two
  non-parallel planes meet.
* Definitions: `plane` + `at` (literal), `offset` of another datum `by` an expression,
  `midpoint` of two parallel datums (the EQ case), `mirror` of a datum about another.
* An `offset` whose `by` is a single input reference is a labelled dimension. The viewer
  draws it; a grip on it edits that input.
* In an expression a datum is its signed offset, a length. Ops place geometry between
  datums (`block` with `x: [left, right]`). A datum used in the wrong axis slot is a load
  error.
* Datums are sugar over the expression DAG. Each datum depends only on datums named in its
  definition; cycles are a load error. Nothing is solved.

### Consequences

* Good, because authors think in planes and dimensions, as in Revit, and the result is
  still a plain DAG.
* Good, because grips come from the data, not from a separate handle declaration.
* Bad, because dimensions are directional: `right` is `left + width`, not "the distance
  between them is width". Authors pick the direction; the editor can flip it.
