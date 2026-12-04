---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Resource profile

**Release:** v1.0. Expression and structure limits are an M0 deliverable; kernel weights
and watchdog values follow in M1a.

## Context and Problem Statement

Definitions come from manufacturers and arrive inside project files, so evaluators run
untrusted input in browsers, servers and CI. A cost bound over nested `repeat` `max`
values leaves many paths unbounded: string growth, author-chosen list `max`, large tables,
deep ASTs, booleans whose intermediate work dwarfs their result, nested definitions that
fan out, large strings and meshes read from files, and federated edits that stale many
bodies at once. References inside a file can form cycles or fan out exponentially, so any
walk over them needs a depth cap, a visited set and a work budget to terminate on hostile
input.

## Considered Options

* A normative profile of fixed ceilings, each with a conformance case
* Implementation-defined limits
* Only the static `repeat` cost bound

## Decision Outcome

Chosen option: "normative profile", in two kinds. The table is in the
[spec sketch](../spec-sketch.md#resource-limits). The draft proposes shared counters and
error codes; the limit values and test vectors remain open.

* **Semantic counters** cover intake, resolution, load, evaluation and expansion. They are
  meant to be deterministic: every conforming evaluator would count them the same way.
  The table's On exceed column gives each limit's kind of error; an evaluation error leaves
  the instance **failed**, and each error gets a specified error code. A limit of N is
  exceeded at N + 1. A load error never depends on a node's values, so the static cost bound
  charges a slot `use` at zero; the slot candidate is charged per instance in
  [step 4](../spec-sketch.md#steps), where exceeding a limit is an evaluation error. When a
  *per-file limit* is exceeded, the remaining instances, the one being evaluated included,
  are **pending**; when one charge exceeds both an instance limit and a per-file limit, the
  per-file limit applies. The draft
  proposes a conformance case for each semantic counter. Which instances are pending after a
  per-file limit depends on evaluation order, which is not fixed, so those limits are tested
  at file level only ([Annex C](../spec-sketch.md#annex-c-open-items) item 64).
* **Watchdogs** cover peak memory, kernel work and wall time. They are implementation
  limits and are not conformance-tested: a per-instance watchdog that fires leaves the instance
  **pending**, never failed. The per-file wall time stops evaluation like a per-file limit.

All numbers are placeholders. Expression and structure limits will be calibrated on real
content and frozen in M0; kernel weights and watchdog values in M1a.

Intake caps apply before parsing, canonical hashing, composition or upload. An over-limit
payload is not rendered, even as fallback. A load or evaluation error shows the stored baked
body with a diagnostic. Two mechanisms are distinct: **preflight ceilings** reject input from
its declared sizes before work starts (a semantic counter, with the outcome given above);
**watchdog cancellation** stops work already running (pending). Implementations would need
cancellable meshing and tested memory and time controls; none exists yet.
Nested definition walks use a path-scoped visited set, the depth cap and an expansion
charge for every `use` occurrence. When a per-file limit is
exceeded during federated re-evaluation ([0006](0006-always-baked-geometry.md)), the remaining
instances are pending as above, never silently current. Per-op weights are published with the
profile.

The other limits are in the sketch's [resource limits table](../spec-sketch.md#resource-limits);
mesh validity is not a limit and is stated under [Hashes](../spec-sketch.md#hashes).

A catalog larger than the table limits is split into several data
packages for the same definition, each under the limits. The splitting rule is in the
[spec sketch](../spec-sketch.md#tables-and-data-packages); its thresholds are placeholders
like the rest of the profile.

### Consequences

* A definition that exceeds a semantic counter would fail with the same error code in
  every conforming evaluator, once the counters and cases are specified.
* A watchdog result depends on the machine, so it never decides conformance.
* Some legitimate large content, such as a long curtain wall or a large
  fitting class, may hit a limit and need splitting until the profile is revised.

### More Information

Related: [0003](0003-expression-language-units-and-geometric-types.md),
[0010](0010-composition-iteration-and-generated-identity.md),
[0011](0011-versioning-distribution-and-resolution.md),
[spec sketch](../spec-sketch.md#evaluation-and-errors).
