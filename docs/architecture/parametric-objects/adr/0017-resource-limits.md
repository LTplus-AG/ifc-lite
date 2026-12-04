---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Normative resource profile

**Release:** v1.0. Expression and structure limits are an M0 deliverable; kernel weights
and watchdog values follow in M1.

## Context and Problem Statement

Definitions come from manufacturers and arrive inside project files, so evaluators run
untrusted input in browsers, servers and CI. A cost bound over nested `repeat` `max`
values leaves many paths unbounded: string growth, author-chosen list `max`, large tables,
deep ASTs, booleans whose intermediate work dwarfs their result, nested definitions that
fan out, large strings and meshes read from files, and federated edits that stale many
bodies at once. The repository's agent guidelines (`AGENTS.md`, "Bounding walks over
file-supplied references") already require a depth cap, a visited set and a work budget
for walks over file-supplied references.

## Considered Options

* A normative profile of fixed ceilings, each with a conformance case
* Implementation-defined limits
* Only the static `repeat` cost bound

## Decision Outcome

Chosen option: "normative profile", in two kinds. The table is in the
[spec sketch](../spec-sketch.md#resource-limits).

* **Semantic counters** cover intake, resolution, load, evaluation and expansion. They are
  deterministic: every conforming evaluator counts them the same way and fails the same
  input with the same error code. Each has a conformance case.
* **Watchdogs** cover peak memory, kernel work and wall time. They are implementation
  limits: they leave the object pending, not failed, and are not conformance-tested.

All numbers are placeholders. Expression and structure limits will be calibrated on real
content and frozen in M0; kernel weights and watchdog values in M1.

Intake caps apply before parsing, canonical hashing, composition or upload. An over-limit
payload is not rendered, even as fallback. Exceeding a load limit is a load error and
exceeding an evaluation limit is an evaluation error; both show the stored baked body with
a diagnostic. A watchdog refuses work before it allocates; keeping one geometry job from
exhausting the process is an implementation target. Evaluation runs in a worker that can be isolated and cancelled.
Nested definition walks use a path-scoped visited set, the depth cap and an expansion
charge for every `use` occurrence. When a per-file budget runs out during federated
re-evaluation ([0006](0006-always-baked-geometry.md)), the remaining instances show
pending or failed status, never silent success. Per-op weights are published with the
profile.

A catalog that exceeds the table or embedded-document limits is split into several data
packages for the same definition, each under the limits. The splitting rule is in the
[spec sketch](../spec-sketch.md#tables-and-data-packages); its thresholds are placeholders
like the rest of the profile.

### Consequences

* Good, because a definition that exceeds a semantic counter fails with the same error code
  in every conforming evaluator.
* Good, because each semantic counter has a conformance case.
* Bad, because some legitimate large content, such as a long curtain wall or a large
  fitting class, may hit a limit and need splitting until the profile is revised.

### More Information

Related: [0003](0003-expression-language-units-and-geometric-types.md),
[0010](0010-composition-iteration-and-generated-identity.md),
[0011](0011-versioning-distribution-and-resolution.md),
[spec sketch](../spec-sketch.md#evaluation-and-errors).
