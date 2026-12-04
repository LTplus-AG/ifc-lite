---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Normative resource profile

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

Definitions come from manufacturers and arrive inside project files, so evaluators run
untrusted input in browsers, servers and CI. A cost bound over nested `repeat` `max` values
leaves many paths unbounded: string growth, author-chosen list `max`, large tables, deep
ASTs, booleans whose intermediate work dwarfs their result, nested definitions that fan
out, escaped strings and meshes read from files, and federated edits that stale many
bodies at once. AGENTS.md ("Bounding walks over file-supplied references") already requires
a depth cap, a visited set and a work budget for walks over file-supplied references.

## Considered Options

* A normative profile of fixed ceilings, each with a conformance case
* Implementation-defined limits
* Only the static `repeat` cost bound

## Decision Outcome

Chosen option: "normative profile", in two kinds. **Semantic counters** (intake, load,
evaluation and expansion limits) are deterministic: every conforming evaluator counts them
the same way and fails the same input with the same error code, and each has a conformance
case. **Watchdogs** (peak memory, kernel work, wall time) are implementation limits; they
leave the object pending, not failed, and are not conformance-tested. **All numbers are
placeholders, calibrated on real content in M0.5 and M1 before the profile is frozen.**

| Phase | Limit | Placeholder |
|---|---|---|
| Intake | File bytes, before parsing materialises anything | 512 MiB |
| Intake | Embedded definition string, decoded, before allocation | 4 MiB each, 64 MiB per file |
| Intake | Baked mesh or curve read from a file / all in one file | 1,000,000 vertices per node / 50,000,000 elements |
| Intake | Nodes, attributes and nesting depth of the IFCX structure | 1,000,000 / 10,000,000 / 64 |
| Resolution | Import depth; cycles rejected | 8 |
| Resolution | Expanded `use` occurrences, each charged, repeated and shared slots included | 4,096 |
| Load | AST depth (iterative or depth-checked parser) / nodes per definition | 256 / 100,000 |
| Load | Weighted cost: per-op weights × enclosing iteration bounds × `use` expansion | 10,000,000 units |
| Load | Table size / points in one literal | 10,000 rows, 1,000,000 cells / 100,000 |
| Evaluation | List length (`range`, `map`, declared `max`) | 10,000 |
| Evaluation | `lookup` key cells checked and string comparison work, metered before the scan | 10,000,000 units per instance |
| Evaluation | String length; `format` and text shaping metered before allocation | 4,096 code points |
| Evaluation | Aggregate list bytes, metered before allocation | 16 MiB per instance |
| Kernel (watchdog) | Peak memory of the geometry job, intermediates and scratch included; refused before allocation | 1 GiB |
| Kernel (watchdog) | Kernel steps, cancellable | 10,000,000 steps per instance |
| Bake | Emitted records / baked output per instance | 100,000 / 1,000,000 vertices, 64 MiB |
| Per file | Instances evaluated, vertices baked / wall time (watchdog) | 100,000 / 50,000,000 / 120 s |

Intake caps apply before parsing, canonical hashing, composition or upload; an over-limit
payload is not rendered, even as fallback. Exceeding a load-time limit is a load error;
exceeding an evaluation limit is an evaluation error; both show the stored baked body with a
diagnostic. A watchdog refuses work before it allocates, so one geometry job cannot exhaust
the process. Evaluation
runs in an isolatable worker that can be cancelled. Nested definition walks use a
path-scoped visited set, the depth cap and the expansion charge. When a per-file budget
runs out during federated re-evaluation
([0008](0008-always-baked-geometry.md)), the remaining instances show pending or failed
status, never silent success. Per-op weights are published with the profile.

### Consequences

* Good, because a malicious or broken definition fails the same way everywhere.
* Good, because each limit is a test, not a promise.
* Bad, because some legitimate large content (a long curtain wall) may hit a limit and need
  splitting until the profile is revised.

## More Information

Related: [0004](0004-expression-language.md), [0012](0012-bounded-iteration-and-generated-identity.md),
[0019](0019-nested-definitions-and-slots.md), [0027](0027-definition-resolution-and-trust.md),
[spec sketch](../spec-sketch.md#evaluation-and-errors).

## Amendments

Round 2 (R2-5): every expanded `use` charged; lookup scans, text and list bytes metered
before allocation; kernel work metered and cancellable in an isolatable worker; intake caps
on embedded strings and baked meshes; per-file budgets; one placeholder note.

Round 3 (R3-5): semantic counters separated from watchdogs; aggregate intake caps before
parsing; hard peak memory refused before allocation; lookup charged by key cells and string
work.
