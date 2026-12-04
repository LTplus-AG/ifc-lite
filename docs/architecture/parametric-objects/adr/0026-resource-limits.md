---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Normative resource profile

Decided in hillclimb rounds 1 and 2; awaiting owner review.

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

Chosen option: "normative profile". Every conforming evaluator enforces these ceilings and
reports the same error code when one is exceeded. **All numbers are placeholders,
calibrated on real content in M0.5 and M1 before the profile is frozen.**

| Phase | Limit | Placeholder |
|---|---|---|
| Intake | Embedded definition string, decoded, before allocation | 4 MiB each, 64 MiB per file |
| Intake | Baked mesh read from a file | 1,000,000 vertices, 64 MiB per node |
| Resolution | Import depth; cycles rejected | 8 |
| Resolution | Expanded `use` occurrences, each charged, repeated and shared slots included | 4,096 |
| Load | AST depth (iterative or depth-checked parser) / nodes per definition | 256 / 100,000 |
| Load | Weighted cost: per-op weights × enclosing iteration bounds × `use` expansion | 10,000,000 units |
| Load | Table size / points in one literal | 10,000 rows, 1,000,000 cells / 100,000 |
| Evaluation | List length (`range`, `map`, declared `max`) | 10,000 |
| Evaluation | `lookup` rows scanned, metered before the scan | 10,000,000 per instance |
| Evaluation | String length; `format` and text shaping metered before allocation | 4,096 code points |
| Evaluation | Aggregate list bytes, metered before allocation | 16 MiB per instance |
| Kernel | Intermediate primitives and kernel steps, cancellable | 10,000,000 steps per instance |
| Bake | Emitted records / baked output per instance | 100,000 / 1,000,000 vertices, 64 MiB |
| Per file | Instances evaluated, vertices baked, wall time | 100,000 / 50,000,000 / 120 s |

Exceeding a load-time limit is a load error; exceeding an evaluation or kernel limit is an
evaluation error. Either way the stored baked body is shown with a diagnostic. Evaluation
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
