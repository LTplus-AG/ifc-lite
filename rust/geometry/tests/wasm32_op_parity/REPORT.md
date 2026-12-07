# wasm32 op parity (ifcx-param M0)

Which geometry ops the IFCX parametric evaluator needs run on wasm32, and
whether their output is bit-identical to native. This is the M0 risk reducer
W1.18 of `LTplus-AG/ifcx-param` (issue 3). It reports facts; the
degraded-boolean policy (W1.19) is decided in that repository.

## What runs

`rust/geometry/tests/wasm32_op_parity.rs` drives each op on fixed inputs
(`rust/geometry/tests/wasm32_op_parity/cases.rs`) and writes one line per case: the outcome,
vertex and triangle counts, FNV-1a hashes of the exact `f32` bits of positions
and normals and of the `u32` indices, and the failure flags
(`ClippingProcessor::take_failures()` reasons, `kernel::budget::tripped()`).
Every target asserts the same pinned file, `rust/geometry/tests/wasm32_op_parity.expected`,
so any wasm32 line that differs from native fails. The pin is absolute, not a
native-vs-wasm32 diff, because no single run sees both targets: each leg can
only compare itself with a recorded value, as `mesh_determinism` does.

Box inputs carry per-face outward normals, as an extrusion emits them.
`clip_mesh` recomputes each output triangle's normal (`add_triangle_to_mesh` in
`csg/mod.rs`). For the boolean cases here, changing the input normals from
zero to face normals left every kernel and subtract line unchanged; only the
`union_mesh` results that hand an input back moved.

Inputs are built without trig except where a case says so: boxes, rotations by
the exact 0.6/0.8 cosine/sine pair, and literal profile points.
`extrude_profile/circle32_sincos` computes its 32 profile points with
`f64::sin_cos` on the running target, and the revolve cases call `sin_cos` in
the production revolve, so those cases cover the libm trig gap described in
[mesh determinism](../../../../docs/architecture/mesh-determinism.md#known-gap-libm-trig-ulp-wasm32-vs-native).

The budget cases set the per-boolean escalation cap through
`kernel::budget::set_cap`. All other cases run at the default cap
(`DEFAULT_CAP`, the viewer profile).

The pin is the default build's output. Under the opt-in CSG accept gates
(`csg_manifold_gate`, `csg_topology_gate`) the near-coplanar host is
rejected, so the native test is compiled out in those builds.

| Leg | Command |
|---|---|
| native | `cargo test -p ifc-lite-geometry --test wasm32_op_parity` |
| wasm32-wasip1 | `CARGO_TARGET_WASM32_WASIP1_RUNNER=wasmtime cargo test -p ifc-lite-geometry --target wasm32-wasip1 --test wasm32_op_parity` |
| wasm32-unknown-unknown | `wasm-pack test --node rust/wasm-bindings --test wasm32_op_parity` |

The native leg runs in CI's workspace test run on x86_64 Linux (PRs that
touch Rust, except the `fast` lane). No CI job runs it on aarch64 Linux. The
wasm32-unknown-unknown leg is the shipping browser target; it reuses the case
module by path and runs weekly in `.github/workflows/determinism.yml` beside
`mesh_determinism`. The wasm32-wasip1 leg is a local check only.

## Where it was run

Pinned toolchain `nightly-2025-11-15` (rustc 1.93.0-nightly), Apple M-series
host, 2026-12-07.

| Leg | Build | Result |
|---|---|---|
| aarch64-apple-darwin | debug, release | matches pin (source of the pin) |
| wasm32-wasip1, wasmtime 47.0.3 | debug, release | matches pin, 35 of 35 lines |
| wasm32-unknown-unknown, wasm-pack 0.14 in Node 22 | debug, release | matches pin, 35 of 35 lines; a corrupted pin line makes it fail |
| aarch64-unknown-linux-gnu, glibc 2.36 (Docker, `rust:1-bookworm`) | debug | one-off local run, not repeated in CI: matches pin |
| x86_64-unknown-linux-gnu, glibc 2.36 (Docker under Rosetta) | debug | matches pin. Rosetta reports no FMA/AVX2 to glibc, so glibc's FMA variants of `sin`/`cos` were not exercised; CI's x86_64 hardware runs them. |
| x86_64-apple-darwin under Rosetta | debug | not run: the test process hung uninterruptibly at start. |
| x86_64 Linux, GitHub-hosted runner, `ubuntu-26.04` image (`Rust tests` in `test.yml`) | CI test profile (nextest) | matches pin: [run 47758557157](https://github.com/LTplus-AG/ifc-lite/actions/runs/47758557157/job/146428983681) on 1bebf09, `PASS ifc-lite-geometry::wasm32_op_parity`. The first PR run (e49c834) skipped the test because `scripts/ci-pr-lane.mjs` put the PR on the fast lane; the `ci:full` label forced the full lane. The log does not name the CPU, so glibc's FMA path is likely but not shown. |

## Per-op table

"Served on wasm32" means the op compiles for wasm32 and returns a result
through the Rust crate API. None of these calls is exported through
`rust/wasm-bindings`; a JS caller cannot reach them today.

| Op | Entry | Served on wasm32 | Bit-identical to native | Cases |
|---|---|---|---|---|
| extrude | `extrude_profile` | yes | yes | 5 |
| subtract | `ClippingProcessor::subtract_operand` | yes | yes | 7 |
| clip | `ClippingProcessor::clip_mesh` | yes | yes | 5 |
| union (kernel) | `kernel::mesh_bridge::union` | yes | yes | 8 |
| union (processor) | `ClippingProcessor::union_mesh` | yes | yes | 7 |
| revolve | production `IfcRevolvedAreaSolid` processor, through `GeometryRouter::process_representation_item` | yes | yes | 3 |

No test-only revolve prototype was written: the production revolve
(`processors/swept/revolved.rs`) is reachable from an inline IFC
`IfcRevolvedAreaSolid`. It needs a STEP entity and a decoder; there is no
public revolve that takes a `Profile2D`.

Identity covers the trig cases too: `circle32_sincos`, `revolve/rect_full`,
`revolve/rect_quarter` and `revolve/circle_full` matched native on every wasm32
leg that ran and on both Linux glibc legs. These inputs did not hit the near-zero normal component behind
the mesh-determinism trig gap; that gap remains documented for its own fixture.

## Degraded behaviour observed

### `kernel::mesh_bridge::union`

- Budget trip (`near_coplanar_cap1`: 24 near-coplanar overlapping boxes ∪ one
  box, cap 1): returns an empty mesh (`v=0 t=0`), and `budget::tripped()` reads
  `true` right after the call. Same on every target.
- The same pair at an unbounded cap escalates (`escalations > 0`), does not
  trip, and returns 332 triangles.
- Disjoint operands: returns both operands as one mesh (72 vertices, 24
  triangles, unwelded).
- An empty operand returns the other operand's triangles (36 unwelded
  vertices); two empty operands return an empty mesh without a trip. No flag
  distinguishes these from a real union.

### `ClippingProcessor::union_mesh`

- Budget trip (same pair, cap 1): returns `Ok` with the plain merge of both
  operands (300 triangles, equal bit for bit to `Mesh::merge` of the inputs;
  the overlap is not removed) and records one `BoolFailure` with reason
  `KernelOutputInvalid`. It records no `OperandTooLarge`, so the failure list
  does not say the budget caused it. Same on every target.
- Unbounded cap on the same pair: returns the kernel result and records a
  `KernelError("open topology: ... informational, non-gating")` failure from
  the #3440 closure audit. The mesh is returned regardless.
- Empty operand: returns the other operand unchanged, no failure.
- Disjoint, face-touching, overlapping and rotated pairs: no failure.

### Other degraded paths reached

- `subtract_operand` budget trip: `Rejected(BudgetTripped)` with
  `OperandTooLarge { polys_a: 288, polys_b: 12 }`, `tripped() = true`.
- `subtract_operand` disjoint: `Rejected(NoOverlap)` with `NoBoundsOverlap`;
  empty operand: `Rejected(NoOverlap)` with `EmptyOperand`.
- `subtract_operand` unbounded on the near-coplanar host: `Cut`, plus the same
  informational open-topology `KernelError` as the union.
- `extrude_profile` with a negative depth returns
  `Err(Invalid extrusion parameters: Depth must be positive)`. A collinear
  three-point profile returns `Ok` with 6 side-wall triangles and no caps,
  without an error.
- `clip_mesh` has no failure channel. A plane with the whole mesh behind it
  returns an empty mesh; a plane on a face keeps the whole box.

## Observations that bear on the degraded-boolean policy

1. Both union entries degrade identically on native and wasm32 for the cases
   run here, including where the budget trips. A policy that keys on the
   degraded result would see the same result on both.
2. The kernel entry signals a trip only through `budget::tripped()` and an
   empty mesh. Two empty operands also give an empty mesh, with
   `tripped() = false` (`kernel_union/both_empty`). Degenerate or zero-volume
   operands were not tested, so the empty mesh alone does not identify a
   trip.
3. The processor entry returns `Ok` with a merge that still contains the
   overlap. Only `take_failures()` shows it degraded, and the reason is
   `KernelOutputInvalid`, not a budget reason.
4. The processor entry also records informational `KernelError` failures on
   meshes it accepts. A policy of "any failure recorded means failure" would
   reject results the processor deliberately keeps. The kernel entry returns
   a bare `Mesh` and has no failure channel: on the same input it reports
   nothing beyond `tripped() = false`.
5. `subtract_operand` reports a trip as a rejection with `OperandTooLarge`, a
   different shape from either union entry. The doc comment on
   `BoolFailureReason::OperandTooLarge` (`diagnostics.rs`) calls it historical
   and no longer emitted by the boolean ops; this case shows it is emitted.
6. Message text is not pinned: the test records `KernelError(..)` and `Err`
   without their messages, because the text is a diagnostic.

## Re-pinning

An intended geometry change that moves a line re-pins
`rust/geometry/tests/wasm32_op_parity.expected` from the native run's printed lines, then
re-runs both wasm32 legs. If a wasm32 leg differs by design, split the pin
into a native and a wasm32 file, as `mesh_determinism` does, and say why in
this document.
