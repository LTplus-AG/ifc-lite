---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Conformance suite; Rust reference plus independent TypeScript evaluator

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

GDL was declared open in 1999 but one closed interpreter remained the spec; JSONLogic
drifted because no shared suite existed ([02](../research/02-gdl-pythonparts.md),
[07](../research/07-ecosystem-runtime.md)). A second evaluator that covers only expressions
leaves geometry ops with one implementation.

## Considered Options

* Rust reference + independent TS evaluator covering the whole evaluation to records
* Rust reference + independent TS evaluator for expressions, units and tables only
* Rust reference + Python
* Reference only; recruit a third party

## Decision Outcome

Chosen option: "Rust + independent TS, down to records". `packages/param-ts` is written from
the spec by a different author than `rust/param` (plan Q3) and covers the whole evaluation:
expressions, units, tables, nested definitions, op graph, datums and procedural records.

The suite is data: definitions, inputs, expected outputs and expected errors.

* Records are scalar data, so record-level conformance is bit-exact.
* Meshing is kernel-specific. Meshes are compared within tolerance by volume, area,
  bounding box and Hausdorff distance, with fixed segment-count rules for curves. Voids
  must overshoot the host.
* A boolean failure is an evaluation error with a diagnostic; the stale baked body is kept.
* Every resource limit in [0026](0026-resource-limits.md) has a case.
* The conformance tool flexes every table row and every range bound by default, plus the
  flex cases in published definitions.

A second implementation at mesh level is deferred; record-level conformance is the v1
answer.

### Consequences

* Good, because spec ambiguities in geometry ops surface as record disagreements.
* Bad, because param-ts is a larger job and independence needs a second author.
* Bad, because mesh agreement rests on one kernel until a third party implements meshing.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): param-ts scope extended to records (geometry 12,
standards 10); tolerance metric, segment rules, overshoot and boolean-failure rule (geometry
11); default flexing of rows and bounds (practitioner 13). The bSI route (standards 10,
second half) is owner question Q1 in the plan.
