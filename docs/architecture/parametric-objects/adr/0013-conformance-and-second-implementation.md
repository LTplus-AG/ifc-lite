---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Conformance suite; Rust reference plus a second TypeScript evaluator

**Release:** v1.0. The suite grows one subset per release; second-evaluator parity over the
whole suite is planned for v1.3.


## Context and Problem Statement

GDL was declared open in 1999 but one closed interpreter remained the spec; JSONLogic
drifted because no shared suite existed ([02](../research/02-gdl-pythonparts.md),
[07](../research/07-ecosystem-runtime.md)). A second evaluator that covers only expressions
leaves geometry ops with one implementation.

## Considered Options

* Rust reference and a second TS evaluator covering evaluation down to records
* Rust reference and a second TS evaluator for expressions, units and tables only
* Rust reference and Python
* Reference only; recruit a third party

## Decision Outcome

Chosen option: "Rust and a second TS evaluator, down to records". Both evaluators are
planned; neither exists yet. The Rust evaluator will be the reference. The TypeScript
evaluator will be written from the spec by a different author and cover the whole
evaluation: expressions, units, tables, nested definitions, op graph, datums (v1.1) and
procedural records.

Both will run the same pinned reference math library
([0004](0004-numeric-determinism.md)). The library is a normative artifact, not the thing
under test. Because it shares that library, the second evaluator does not count as an
external implementation: a formal submission needs an external implementer to pass the
catalog suite. Modules and milestone sequencing are in the
[implementation plan](../implementation.md#modules).

The suite is data: definitions, inputs, expected outputs and expected errors, organised by
release. It will be published standalone with the reference evaluator, so an external
implementer can run it without ifc-lite's build.

* **Pass criteria per role** (as in the [proposal](../proposal.md#conformance)): a reader
  loads every suite file, recomputes stamps and document digests, displays stored meshes and
  applies the baked-only port contract; a writer's files pass the reader checks with
  digests, paths, stamps, row expansion and catalog fields as specified; an evaluator
  produces bit-identical canonical records and the specified error codes; an exporter meets
  the [export acceptance](0012-ifc4-export.md#export-acceptance) criterion.
* **Mesh comparison is separate.** Meshes are kernel-specific. Comparing volume, area,
  bounding box and Hausdorff distance within a tolerance is a local diagnostic; it decides
  no pass. From v1.1, voids are proposed to overshoot the host
  ([0004](0004-numeric-determinism.md)); the rule is not yet in the sketch.
* Digests are not conformance. A matching `outputDigest` shows byte consistency: the stored
  payload is the one the record names, not that it is right. Comparing output means
  re-evaluating locally; that result is never stored
  ([spec sketch](../spec-sketch.md#hashes)).
* A boolean the kernel rejects is an evaluation error with a diagnostic; the stored body is
  kept.
* Exceeding a deterministic limit in the [resource limits](0017-resource-limits.md) is a
  validation, load or evaluation error as the sketch's
  [Resource limits](../spec-sketch.md#resource-limits) says, with a specified error code, and
  gets a case in the milestone that introduces the limited feature. A per-file limit is none of
  these: it leaves instances pending and is tested at file level only
  ([Resource limits](../spec-sketch.md#resource-limits), [0017](0017-resource-limits.md)). An
  implementation watchdog (peak memory, kernel work, wall time) leaves
  the instance pending, or stops the evaluator when it is the per-file wall time, and is not
  conformance-tested.
* The proposed runner would test each table row, range boundary and published flex case.

By v1.0, the reference evaluator runs the catalog suite. No second mesh implementation is
required for v1.0.

### Consequences

* Spec ambiguities in geometry ops surface as record disagreements.
* The second evaluator is a large job and independence needs a second author.
* Mesh agreement rests on one kernel until a third party implements meshing.
