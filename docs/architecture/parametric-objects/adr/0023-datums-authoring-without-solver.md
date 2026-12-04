---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Datums: reference planes without a solver

**Release:** v1.1. Frame datums derived from expressions are v1.3.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

[0003](0003-declarative-core-no-solver.md) rules out a solver. Revit and GDL content
teams are not programmers; computing every coordinate by formula is a barrier. Most door,
window and casework families are reference planes locked by offsets, equal spacing and
labelled dimensions.

## Considered Options

* Named datums defined by offset, midpoint or mirror of other datums
* Sketch constraints solved at authoring time, baked to formulas
* Formulas only

## Decision Outcome

Chosen option: "named datums". Detail is in the [spec sketch](../spec-sketch.md#datums).

* A datum is a plane normal to `x`, `y` or `z`, or an axis where two non-parallel planes
  meet, in a named frame: the object frame by default, or a frame datum named by `in`. A
  frame datum (`{"frame": <frame>}`) may be derived from expressions, such as a stair's
  pitch frame.
* Definitions: `plane` + `at`, `offset` of another datum `by` an expression, `midpoint` of
  two parallel datums (the EQ case), `mirror` of a datum about another.
* An `offset` whose `by` is a single input reference is a labelled dimension. The viewer
  draws it; a grip on it edits that input.
* In an expression a datum is its signed offset, a length. Ops place geometry between
  datums (`block` with `x: [left, right]`). A datum may be used only where coordinates are
  in its frame; a datum in the wrong axis slot or frame is a load error.
* Datums are sugar over the expression DAG; cycles are a load error. Nothing is solved.
* Scope: datums target catalog products, openings and framed assemblies. Path-driven
  systems (walls, railings, pipes) use path functions
  ([0025](0025-geometric-types-and-transforms.md)).

### Consequences

* Good, because authors think in planes and dimensions, as in Revit, and the result is
  still a plain DAG.
* Good, because grips come from the data, not from a separate handle declaration.
* Bad, because dimensions are directional: `right` is `left + width`, not "the distance
  between them is width". Authors pick the direction; the editor can flip it.

## Amendments

Round 2 (R2-8): datums live in named frames, which may be derived; frame use rule; scope
limited to catalog products, openings and framed assemblies.

Round 3 (R3-1): release marked. No change of substance.
