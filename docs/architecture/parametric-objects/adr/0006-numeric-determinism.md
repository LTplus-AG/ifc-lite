---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bit-exact scalars, tolerant geometry

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

`sourceHash` and conformance need reproducible numbers. JavaScript `Math.sin` and
friends may differ between engines by spec ([07](../research/07-ecosystem-runtime.md)).
ifc-lite already pins mesh output bit-identical across x86_64, arm64 and wasm32 for
positions, but not normals on curved profiles ([06](../research/06-ifclite-seams.md)).

## Considered Options

* float64 with a mandated reference libm: scalars bit-exact; geometry within tolerance
* ULP-bounded platform libm throughout

## Decision Outcome

Chosen option: "bit-exact scalars, tolerant geometry".

* Expressions use IEEE 754 binary64, round-to-nearest-even, and a fixed evaluation order
  defined by the AST. Each AST node rounds to binary64: no FMA contraction, no
  `relaxed-simd`, no x87 extended precision.
* Elementary functions are correctly rounded functions of their binary64 arguments, from a
  reference implementation pinned with the spec. Trig takes radians. No evaluator may call
  platform `sin`/`cos`/`pow`. Candidate: CORE-MATH (MIT); LGPL libraries such as crlibm
  are excluded. v1 keeps the set small: sqrt, sin, cos, tan, atan2, floor, ceil, round,
  min, max, abs.
* `round` ties to even. Every expression result normalises `-0` to `+0`. NaN never occurs:
  non-finite is an error ([0004](0004-expression-language.md)). One conformance case per
  tie and per signed-zero input.
* **Records are bit-exact.** Procedural records are scalar data, so two evaluators must
  produce identical records ([0016](0016-conformance-and-second-implementation.md)).
* **Meshes are kernel-specific.** They are compared by volume, area, bounding box and
  Hausdorff distance within a tolerance the verifier chooses. The `tolerance` stored in a
  derived record is informational. Curves tessellate with fixed segment-count rules
  published with the spec (an integer function of sweep angle, clamped).
* **Three claims, kept apart** ([spec sketch](../spec-sketch.md#hashes)): byte
  consistency (digests match payloads), input match (stamps match current inputs) and local
  output comparison (this reader re-evaluated and matched within its own tolerance). The
  third is never stored. No hash says how geometry was made, who made it, that it is
  current or that it may be reused.
* **Booleans.** Voids overshoot the host by at least 1 mm per face that would otherwise be
  coplanar with a host face. The overshoot is checked against the host's declared
  thickness; arbitrary host shapes are not covered. A boolean failure is an evaluation
  error with a diagnostic; the stored body is kept. Whether the kernel's degraded fallbacks
  (`rust/geometry` diagnostics such as the polygonal half-space fallback) count as failure
  is settled with the M0 wasm32 determinism check of the public geometry API
  ([0007](0007-geometry-ops-emit-procedural-tier.md)).

### Consequences

* Good, because scalar and record conformance cases compare exact bits.
* Bad, because both evaluators must carry the reference libm.
* Bad, because exact angles such as `sin(180 deg) == 0` are not promised.

## Amendments

Round 1 (R1-14, R1-21): no FMA contraction; edge rules; record-level bit-exactness;
mesh tolerance metrics; segment-count rules; boolean overshoot and failure rule.

Round 2 (R2-3): trig takes radians; the degree-native form is dropped. `-0` is normalised
to `+0` for every result, replacing the `min`/`max` signed-zero order. Mesh tolerance is the
verifier's choice; the stored value is informational; "verified" is never stored. The
overshoot rule is limited to faces checkable against declared host values.

Round 3 (R3-2, R3-6): the three claims replace "consistency, not correctness"; the
M0.5 spike is replaced by an M0 wasm32 determinism check of the public geometry API.
