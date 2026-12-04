---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bit-exact scalars from one pinned math library, tolerant geometry

**Release:** v1.0.

**Awaiting owner ratification:** determinism comes from every implementation running one pinned reference math library, replacing the earlier requirement that elementary functions be correctly rounded.

## Context and Problem Statement

`sourceHash` and conformance need reproducible numbers. JavaScript `Math.sin` and its
relatives may differ between engines by spec ([07](../research/07-ecosystem-runtime.md)).
ifc-lite already pins mesh positions bit-identical across x86_64, arm64 and wasm32, but not
normals on curved profiles ([06](../research/06-ifclite-seams.md)). Requiring correctly
rounded functions would make every implementer find or prove such a library; none of the
candidates is small and permissively licensed.

## Considered Options

* float64 with one pinned reference math library that every implementation runs; scalars bit-exact, geometry within tolerance
* Correctly rounded elementary functions from any conforming library
* ULP-bounded platform libm throughout

## Decision Outcome

Chosen option: "one pinned reference math library, bit-exact scalars, tolerant geometry".

* Expressions use IEEE 754 binary64, round-to-nearest-even, and the evaluation order of the
  AST. Each node rounds to binary64: no FMA contraction, no `relaxed-simd`, no x87
  extended precision.
* **Reference math library.** The standard will ship one implementation of `sin`, `cos`,
  `tan` and `atan2` as Rust source and as a small wasm module. `sqrt` is the IEEE
  operation. Every evaluator runs that algorithm; none may call platform trig. The
  independent TypeScript evaluator will load the wasm module, so the library is a
  normative artifact, not the thing under test. The first M0 task chooses between a pinned
  pure-Rust crate (pxfm, non-FMA path, audited) and a hand port, by experiment, and records
  the result here.
* `round` ties to even. NaN never occurs: non-finite is an error. One conformance case per
  tie and per signed-zero input.
* **Records are bit-exact.** Procedural records are scalar data, so two evaluators must
  produce identical records ([0013](0013-conformance-and-second-implementation.md)).
* **Meshes are kernel-specific.** They are compared by volume, area, bounding box and
  Hausdorff distance within a tolerance the verifier chooses. The stored `tolerance` is
  informational. Curves tessellate with segment-count rules published with the spec.
* **Three claims, kept apart** ([hashes](../spec-sketch.md#hashes)): byte consistency
  (digests match payloads), input match (stamps match current inputs) and local output
  comparison (this reader re-evaluated and matched within its own tolerance). The third is
  never stored. No hash says how geometry was made, who made it, that it is current or that
  it may be reused.
* **Booleans.** Voids overshoot the host by at least 1 mm per face that would otherwise be
  coplanar with a host face, checked against the host's declared thickness. A boolean
  failure is an evaluation error with a diagnostic. Whether the kernel's degraded
  fallbacks count as failure will be settled in M0 by the wasm32 determinism check of the
  public geometry API ([0005](0005-geometry-ops-emit-procedural-tier.md)).

### Consequences

* Good, because scalar and record conformance cases compare exact bits.
* Good, because an implementer adopts the library instead of proving one.
* Bad, because every evaluator carries the reference library, and a bug in it is a bug in
  the standard until a new language version fixes it.
* Bad, because exact angles such as `sin(180 deg) == 0` are not promised.
