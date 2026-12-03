---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Normative resource profile

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

Definitions come from manufacturers and arrive inside project files, so evaluators run
untrusted input in browsers, servers and CI. "Total" and a cost bound over nested `repeat`
`max` values leave many paths unbounded: string concatenation in a DAG doubles per step,
list ops take an author-chosen `max`, tables and literal point lists have no size, a deeply
nested `if` can overflow a recursive parser, booleans cost O(n·m), and nested definitions can
fan out. AGENTS.md ("Bounding walks over file-supplied references") already requires a depth
cap, a visited set and a work budget for walks over file-supplied references.

## Considered Options

* A normative profile of fixed ceilings, each with a conformance case
* Implementation-defined limits
* Only the static `repeat` cost bound

## Decision Outcome

Chosen option: "normative profile". Every conforming evaluator enforces these ceilings and
reports the same error code when one is exceeded. Values are the v1 draft; M0 measures real
content and may change them before the profile is frozen.

| Limit | v1 draft | Checked |
|---|---|---|
| Definition document size | 4 MiB, checked before hashing | load |
| AST depth | 256 | load (iterative or depth-checked parser) |
| AST nodes per definition | 100,000 | load |
| Weighted cost: sum of per-op weights × enclosing iteration bounds | 10,000,000 units | load |
| List length (`range`, `map`, declared `max`) | 10,000 | load and evaluation |
| String length | 4,096 code points | evaluation |
| Table size | 10,000 rows, 1,000,000 cells | load |
| Literal geometry (points in one literal) | 100,000 | load |
| Import depth for nested definitions | 8; cycles rejected | resolution |
| Nested definitions per evaluation, combined cost included | 256 | resolution |
| Emitted procedural records per instance | 100,000 | evaluation |
| Baked output per instance | 1,000,000 vertices, 64 MiB | bake |

Per-op weights are published with the profile; a boolean weighs by operand count, a
`section` by the body it cuts. Exceeding a load-time limit is a load error; exceeding an
evaluation limit is an evaluation error. Either way the stored baked body is shown with a
diagnostic. Nested definition walks use a path-scoped visited set, the depth cap and the
weighted budget, as AGENTS.md prescribes for accumulating walks.

### Consequences

* Good, because a malicious or broken definition fails the same way everywhere.
* Good, because each limit is a test, not a promise.
* Bad, because some legitimate large content (a long curtain wall) may hit a limit and need
  splitting until the profile is revised.

## More Information

Sources: security finding 1 and language finding 8 in [hillclimb round 1](../hillclimb.md).
Related: [0004](0004-expression-language.md), [0012](0012-bounded-iteration-and-generated-identity.md),
[0019](0019-nested-definitions-and-slots.md), [0027](0027-definition-resolution-and-trust.md).
