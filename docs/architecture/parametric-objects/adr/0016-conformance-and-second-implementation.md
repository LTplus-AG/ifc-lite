---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Conformance suite; Rust reference plus independent TypeScript evaluator

Decided in hillclimb rounds 1 and 2; awaiting owner review.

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
the spec by a different author than `rust/param` (plan Q4) and covers the whole evaluation:
expressions, units, tables, nested definitions, op graph, datums and procedural records.

Sequencing: milestone exits up to M3 need `rust/param` plus the suite only. `param-ts`
grows alongside; record-level parity over the whole suite is an M4 exit
([plan](../plan.md#milestones)). That keeps an open staffing question off the critical
path while the suite, written from the spec, still pins the Rust output.

The suite is data: definitions, inputs, expected outputs and expected errors.

* Records are scalar data, so record-level conformance is bit-exact.
* Meshing is kernel-specific. Meshes are compared by volume, area, bounding box and
  Hausdorff distance within a tolerance the verifier chooses, with fixed segment-count
  rules for curves. Voids must overshoot the host
  ([0006](0006-numeric-determinism.md)).
* Digests are not conformance. A matching `outputDigest` shows the stored payload is the
  one the record names, not that it is right; "verified" is a local result of
  re-evaluating and comparing, never stored ([spec sketch](../spec-sketch.md#hashes)).
* A boolean failure is an evaluation error with a diagnostic; the stale baked body is kept.
* Every resource limit in [0026](0026-resource-limits.md) has a case, added in the
  milestone that introduces the limited feature.
* The conformance tool flexes every table row and every range bound by default, plus the
  flex cases in published definitions.

A second implementation at mesh level is deferred; record-level conformance is the v1
answer.

### Consequences

* Good, because spec ambiguities in geometry ops surface as record disagreements.
* Bad, because param-ts is a larger job and independence needs a second author.
* Bad, because mesh agreement rests on one kernel until a third party implements meshing.

## Amendments

Round 1 ([hillclimb](../hillclimb.md), R1-21): param-ts scope extended to records
(R1-GEO-12, R1-STD-10); tolerance metric, segment rules, overshoot and boolean-failure rule
(R1-GEO-11); default flexing of rows and bounds (R1-PRAC-13). The bSI route (R1-STD-10,
second half) is owner question Q1 in the plan.

Round 2 (R2-3, R2-10): `param-ts` parity moved to an M4 exit; earlier exits need Rust plus
the suite (R2-DEL-10); tolerance chosen by the verifier and digests separated from
verification (R2-SEC-2, R2-CON-7); limit cases placed per milestone (R2-CON-23).
