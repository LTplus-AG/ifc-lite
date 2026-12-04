---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Conformance suite; Rust reference plus independent TypeScript evaluator

**Release:** v1.0. The suite grows one subset per release; `param-ts` parity over the
whole suite is an M4 (v1.3) exit.

Decided in review rounds 1 to 3; awaiting owner review.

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
path while the suite, written from the spec, still pins the Rust output. `param-ts` does
not count as an external implementation: the buildingSMART proposal needs one implementer
outside ifc-lite to pass the catalog suite.

The suite is data: definitions, inputs, expected outputs and expected errors, organised by
release. It is published standalone with the reference evaluator (crate, npm package,
wheel), so an external implementer can run it without ifc-lite's build.

* Records are scalar data, so record-level conformance is bit-exact.
* Meshing is kernel-specific. Meshes are compared by volume, area, bounding box and
  Hausdorff distance within a tolerance the verifier chooses, with fixed segment-count
  rules for curves. Voids must overshoot the host
  ([0006](0006-numeric-determinism.md)).
* Digests are not conformance. A matching `outputDigest` shows byte consistency only: the
  stored payload is the one the record names, not that it is right. Comparing output means
  re-evaluating locally within the verifier's tolerance; that result is never stored
  ([spec sketch](../spec-sketch.md#hashes)).
* A boolean failure is an evaluation error with a diagnostic; the stored baked body is kept.
* Deterministic semantic counters in [0026](0026-resource-limits.md) have cases, added in
  the milestone that introduces the limited feature. Implementation watchdogs (peak memory,
  kernel work, wall time) are not conformance-tested.
* The conformance tool flexes every table row and every range bound by default, plus the
  flex cases in published definitions.

A second implementation at mesh level is deferred; record-level conformance is the v1
answer.

### Consequences

* Good, because spec ambiguities in geometry ops surface as record disagreements.
* Bad, because param-ts is a larger job and independence needs a second author.
* Bad, because mesh agreement rests on one kernel until a third party implements meshing.

## Amendments

Round 1 (R1-21): param-ts covers records; tolerance metric, segment rules, overshoot and
boolean-failure rule; default flexing.

Round 2 (R2-3, R2-10): `param-ts` parity at M4; verifier-chosen tolerance; digests
separated from verification; limit cases per milestone.

Round 3 (R3-1, R3-2, R3-5, R3-7): suite by release and published standalone (R3-STR-14);
`param-ts` is not the external implementer (R3-STR-8); only semantic counters are
conformance-tested (R3-CON-20); byte consistency named as such.
