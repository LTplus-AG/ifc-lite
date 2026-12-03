---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bit-exact scalars, tolerant geometry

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
