---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bit-exact scalars, tolerant geometry

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

## Context and Problem Statement

`sourceHash` and conformance need reproducible numbers. JavaScript `Math.sin` and
friends may differ between engines by spec ([07](../research/07-ecosystem-runtime.md)).
ifc-lite already pins mesh output bit-identical across x86_64, arm64 and wasm32 for
positions, but not normals on curved profiles ([06](../research/06-ifclite-seams.md)).

## Considered Options

* float64 with a mandated reference libm: scalars bit-exact; geometry within tolerance
* ULP-bounded platform libm throughout

## Decision Outcome

Chosen option: "bit-exact scalars, tolerant geometry". Expressions use IEEE 754 binary64,
round-to-nearest-even, a fixed evaluation order defined by the AST, and a small set of
elementary functions specified by a reference implementation shipped with the spec. No
evaluator may call platform `sin`/`cos`/`pow`. Baked geometry is compared within the
`tolerance` stored on it.

### Consequences

* Good, because scalar conformance cases can compare exact bits.
* Bad, because both evaluators must carry the reference libm. v1 keeps the function set
  small (sqrt, sin, cos, tan, atan2, floor, ceil, round, min, max, abs).

## Amendments

Round 1 (findings L5, A16, G11, G12, T10):

* **Degree-native trig.** `sin`, `cos`, `tan` take angles and are correctly rounded
  functions of the exact value `x · π / 180`, so `sin(180 deg)` is 0 and `sin(30 deg)` is
  0.5. `atan2` returns degrees. Candidate implementation: CORE-MATH (MIT) with exact
  degree reduction. LGPL libraries such as crlibm are excluded. Feasibility of a correctly
  rounded degree form is unproven until M0.
* **No FMA contraction**, no `relaxed-simd`, no x87 extended precision. Each AST node
  rounds to binary64.
* **Edge rules.** `round` ties to even. `min`/`max` order `-0 < +0`. NaN never reaches
  them (non-finite is an error, [0004](0004-expression-language.md)). One conformance case
  per ±0 and per tie.
* **Record-level conformance is bit-exact.** Procedural records are scalar data, so two
  evaluators must produce identical records ([0016](0016-conformance-and-second-implementation.md)).
* **Meshing is kernel-specific.** Meshes are compared within tolerance by volume, area,
  bounding box and Hausdorff distance. Curves tessellate with fixed segment-count rules
  published with the spec (an integer function of sweep angle, clamped), not with chord
  tolerance on platform trig.
* **Booleans.** Voids overshoot the host by at least 1 mm per touching face, so no face is
  coplanar. A boolean failure is an evaluation error with a diagnostic; the stale baked
  body is kept. Whether the kernel's degraded fallbacks (`rust/geometry` diagnostics such
  as the polygonal half-space fallback) count as failure is settled in the M0.5 spike.
