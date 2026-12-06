---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bit-identical scalars from one pinned math library, tolerant geometry

**Release:** v1.0.


## Context and Problem Statement

`sourceHash` and conformance need reproducible numbers. JavaScript `Math.sin` and its
relatives may differ between engines by spec ([07](../research/07-ecosystem-runtime.md)).
Leaving the choice of elementary functions to each implementer would make every one of them
find or prove a suitable library.

## Considered Options

* float64 with one pinned reference math library that every implementation runs; scalars bit-exact,
  geometry within tolerance
* Correctly rounded elementary functions from any conforming library
* ULP-bounded platform libm throughout

## Decision Outcome

Chosen option: "one pinned reference math library, bit-identical scalars, tolerant geometry".

* Expressions use IEEE 754 binary64, round-to-nearest-even, and the evaluation order of the
  AST. Each node rounds to binary64: no FMA contraction, no `relaxed-simd`, no x87
  extended precision.
* **Reference math library.** The standard specifies one algorithm for `sin`, `cos`, `tan`
  and `atan2` in prose with test vectors. Rust source and a small wasm module are a reference
  implementation of that text, not the norm. `sqrt` is the IEEE operation. Every evaluator
  runs that algorithm; none may call platform trig. The chosen algorithm will be recorded
  here at M0; the candidates are in the
  [implementation plan](../implementation.md#m0-specification-deliverables).
* `round` ties to even. NaN never occurs: non-finite is an error. One conformance case per
  tie and per signed-zero input.
* **Records.** Conformance would require bit-identical canonical records
  ([0013](0013-conformance-and-second-implementation.md)). Shared trig alone does not fix
  conversions, accumulation or record encoding; those rules and the record vectors are
  pending.
* **Meshes are kernel-specific.** They are compared by volume, area, bounding box and
  Hausdorff distance within a tolerance the verifier chooses. The meaning of the stored
  `tolerance` is open ([Annex C](../spec-sketch.md#annex-c-open-items)). Curves tessellate
  under the [segment-count rule](../spec-sketch.md#tessellation); until M0 fixes it, a `Body`
  `outputDigest` verifies the stored mesh and is not a cross-implementation conformance value.
* **Three claims, kept apart** ([hashes](../spec-sketch.md#hashes)): byte consistency
  (digests match payloads), input match (stamps match current inputs) and local output
  comparison (this reader re-evaluated and matched within its own tolerance). The third is
  never stored. No hash says how geometry was made, who made it, that it is current or that
  it may be reused.
* **Booleans.** From v1.1, voids are proposed to overshoot the host by at least 1 mm per face that
  would otherwise be coplanar with a host face, checked against the host's declared thickness. The
  rule and its consequence are not yet in the sketch's
  [Hosts and cutting](../spec-sketch.md#hosts-and-cutting). A boolean failure is
  an evaluation error with a diagnostic. Whether the kernel's degraded fallbacks count as failure
  will be settled in M0 by the wasm32 determinism check of the public geometry API
  ([0005](0005-geometry-ops-emit-procedural-tier.md)).

### Consequences

* Scalar and record conformance cases can compare exact bits once the vectors exist.
* An implementer adopts the reference code or implements the text, instead of proving a
  library.
* A defect in the specified algorithm is a defect in the standard until a new language
  version fixes it.
* Exact angles such as `sin(180 deg) == 0` are not promised.
