---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Conformance suite; Rust reference plus independent TypeScript evaluator

**Release:** v1.0. The suite grows one subset per release; `param-ts` parity over the
whole suite is an M4 (v1.3) exit.

**Awaiting owner ratification:** review moved `param-ts` parity to M4 and made both evaluators
load the same pinned math library.

## Context and Problem Statement

GDL was declared open in 1999 but one closed interpreter remained the spec; JSONLogic
drifted because no shared suite existed ([02](../research/02-gdl-pythonparts.md),
[07](../research/07-ecosystem-runtime.md)). A second evaluator that covers only expressions
leaves geometry ops with one implementation.

## Considered Options

* Rust reference and an independent TS evaluator covering evaluation down to records
* Rust reference and an independent TS evaluator for expressions, units and tables only
* Rust reference and Python
* Reference only; recruit a third party

## Decision Outcome

Chosen option: "Rust and independent TS, down to records". Both evaluators are planned;
neither exists yet. `rust/param` will be the reference. `packages/param-ts` will be written
from the spec by a different author and cover the whole evaluation: expressions, units,
tables, nested definitions, op graph, datums and procedural records.

Both will run the same pinned reference math library
([0004](0004-numeric-determinism.md)): the Rust crate links it as source, `param-ts` loads
it as a wasm module. The library is a normative artifact, not the thing under test.

Sequencing: milestone exits up to M3 need `rust/param` and the suite. `param-ts` grows
alongside; record-level parity over the whole suite is an M4 exit. `param-ts` does not
count as an external implementation: the buildingSMART proposal needs one implementer
outside ifc-lite to pass the catalog suite.

The suite is data: definitions, inputs, expected outputs and expected errors, organised by
release. It will be published standalone with the reference evaluator, so an external
implementer can run it without ifc-lite's build.

* Records are scalar data, so record-level conformance is bit-exact.
* Meshing is kernel-specific. Meshes are compared by volume, area, bounding box and
  Hausdorff distance within a tolerance the verifier chooses, with fixed segment-count
  rules for curves. Voids must overshoot the host.
* Digests are not conformance. A matching `outputDigest` shows byte consistency: the stored
  payload is the one the record names, not that it is right. Comparing output means
  re-evaluating locally; that result is never stored
  ([spec sketch](../spec-sketch.md#hashes)).
* A boolean failure is an evaluation error with a diagnostic; the stored baked body is kept.
* Deterministic semantic counters in the [resource limits](0017-resource-limits.md) get
  cases in the milestone that introduces the limited feature. Implementation watchdogs
  (peak memory, kernel work, wall time) are not conformance-tested.
* The conformance tool flexes every table row and range bound by default, plus the flex
  cases in published definitions, compared bit-exact.

A second implementation at mesh level is deferred; record-level conformance is the v1
answer.

### Consequences

* Good, because spec ambiguities in geometry ops surface as record disagreements.
* Bad, because `param-ts` is a large job and independence needs a second author.
* Bad, because mesh agreement rests on one kernel until a third party implements meshing.
