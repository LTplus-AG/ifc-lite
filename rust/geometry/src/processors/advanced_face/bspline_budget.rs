// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deterministic count bounds for B-spline / NURBS curve and surface
//! evaluation (issue #4901, a follow-up to the #4884/#4888 hung-geometry-call
//! recovery).
//!
//! `IfcBSplineCurveWithKnots` / `IfcBSplineSurfaceWithKnots` carry `Degree`
//! and a `ControlPointsList` straight from the file with no schema-level
//! ceiling. The Cox-de Boor basis-function recursion is exponential in the
//! degree when it is not memoized (`T(p) = 2*T(p-1) + O(1)` ⇒ `O(2^p)` calls
//! per basis function per sample point): a file-supplied `Degree` of a few
//! hundred never finishes, and unlike the CSG kernel's exact-predicate work
//! (`kernel::budget`) this recursion was NOT memoized at all, so it is not
//! merely slow but genuinely non-terminating in practice.
//!
//! Two independent, deterministic (not wall-clock) bounds close this:
//!
//! - [`bspline::bspline_basis_table`] replaces the naive per-index recursive
//!   calls with a single bottom-up (memoized) table build per sample point:
//!   the SAME recurrence, each `(level, index)` cell computed once instead of
//!   exponentially many times. This is a pure performance fix — the value of
//!   every cell is a pure function of its inputs, so memoizing cannot change
//!   the result — and turns `O(2^p)` into `O(p * (n + p))`.
//! - [`MAX_BSPLINE_DEGREE`] then bounds `p` itself, so the now-polynomial cost
//!   stays polynomial in a small constant rather than in an attacker-chosen
//!   number. `bspline_basis_table` clamps internally (defense in depth: every
//!   caller is protected, not just the ones that check first), and the
//!   surface entry point ([`crate::processors::advanced_face::bspline_plan::lower_bspline`])
//!   additionally rejects a too-high degree explicitly, so the failure is
//!   reported (`GeometryRouter::record_unsupported_item`) instead of silently
//!   clamped to a different (wrong) surface.
//!
//! [`MAX_BSPLINE_SURFACE_SAMPLE_WORK`] bounds the OTHER unbounded input:
//! the dense upper bound `O(n_u * n_v)` per sample point. #5321 reuses
//! axis samples and skips exact zero basis entries without reordering the
//! remaining sum, but keeps this conservative admission bound unchanged.
//! The bound is `samples * n_u * n_v`, not `n_u * n_v` alone. A flat control-point-count ceiling was tried first and
//! calibrated against "a few hundred is already dense" — wrong: the in-tree
//! `tests/models/issues/472_2222.ifc` fixture (issue #472) carries a real
//! 207x180 (37,260-point) patch, well past any such guess, and a flat cap
//! rejected it, changing legitimate output (caught by
//! `geometry_correctness_harness`'s pinned snapshot). Sample count is already
//! capped by `scale_segments` (`lower_bspline`'s `u_segments` /
//! `v_segments`, ~25-97 per axis), so `MAX_BSPLINE_SURFACE_SAMPLE_WORK` bounds
//! the PRODUCT instead: `(u_segments+1) * (v_segments+1) * n_u * n_v`. The
//! #472 fixture's worst surface measures 625 * 37,260 ≈ 23.3M — this cap
//! gives it over 20x headroom while still bailing well before a genuinely
//! adversarial grid (millions of control points) could cost more than a
//! fraction of a second.
//!
//! Calibration: `MAX_BSPLINE_DEGREE = 64` is ~5x the "practical NURBS" degree
//! ceiling of ~12 already documented next to `MAX_KNOT_MULTIPLICITY` in
//! `bspline.rs`. `MAX_BSPLINE_SURFACE_SAMPLE_WORK`'s 500M simple float
//! multiply-adds run in well under a second; both bounds are counts, never
//! timers, so native and wasm reject the same file identically.

/// Hard ceiling on `IfcBSplineCurveWithKnots.Degree` /
/// `IfcBSplineSurfaceWithKnots.{U,V}Degree`. See the module doc for the
/// derivation; any real-world NURBS in the model corpus sits under ~12.
pub(super) const MAX_BSPLINE_DEGREE: usize = 64;

/// Hard ceiling on `(u_segments+1) * (v_segments+1) * n_u * n_v` — the total
/// conservative number of weighted-sum terms before zero-support pruning
/// across the whole surface. See the module doc for why this bounds the
/// actual cost driver where a flat control-point-count cap does not (and, in
/// an earlier version of this bound, actively regressed a real fixture).
pub(super) const MAX_BSPLINE_SURFACE_SAMPLE_WORK: u64 = 500_000_000;

/// Hard ceiling on an `IfcBSplineCurveWithKnots.ControlPointsList` length.
/// Curves are 1-D (no `n_u * n_v` blow-up), so this exists only to keep the
/// per-sample table build (`O(degree * (n + degree))`) from scaling with an
/// attacker-chosen point count; real edge/profile curves run to low hundreds.
pub(super) const MAX_BSPLINE_CURVE_CONTROL_POINTS: usize = 8192;

/// Most segments one sampled B-spline curve (an edge, a trimmed span of one,
/// or a surface profile) may take at `Medium`, scaled by the quality's
/// density factor. The sampler halves a span while its chord misses the
/// quality's chord tolerance (`TessellationQuality::chord_tolerance`) and it
/// turns more than `tol::EDGE_SEGMENT_ANGLE`, each span only as deep as its
/// share of this cap allows (`curve_breaks::span_depths`). 128 segments of
/// 12 degrees is about four full turns; the basin rim in the buildingSMART
/// Annex E sample takes 44.
pub(super) const MAX_BSPLINE_EDGE_SEGMENTS: usize = 128;

/// An upper bound on the curve evaluations one sampled curve takes at
/// `Medium`: its segments, their refinement tests, the probes round its
/// knots, and a profile's tests of each segment, all of them capped by the
/// segment count.
const CURVE_EVALUATIONS: u64 = 20 * MAX_BSPLINE_EDGE_SEGMENTS as u64;

/// Evaluations a profile's tests add per knot span, of which a curve has
/// fewer than control points: the knot and three points inside.
const CURVE_EVALUATIONS_PER_SPAN: u64 = 4;

/// Evaluation terms that count as one curve visit of a profile's traversal
/// budget. An arc written as a NURBS costs 3 visits, a cubic with 100 control
/// points 93.
const CURVE_TERMS_PER_VISIT: u64 = 16384;

/// What sampling a curve of `degree` over `points` control points charges to
/// a profile's traversal budget, in curve visits: an upper bound on its basis
/// tables and weighted sums, at least 1. A count, never a timer, so every
/// target refuses the same file.
pub(super) fn curve_visits(degree: usize, points: usize) -> u32 {
    let (p, n) = (degree.min(MAX_BSPLINE_DEGREE) as u64, points.min(MAX_BSPLINE_CURVE_CONTROL_POINTS) as u64);
    let terms = (CURVE_EVALUATIONS + CURVE_EVALUATIONS_PER_SPAN * n) * ((p + 1) * (n + p) + n);
    terms.div_ceil(CURVE_TERMS_PER_VISIT).max(1) as u32
}

// ───────────────────────── curve-cap diagnostic relay ─────────────────────
//
// The curve-sampling entry points (`curves.rs`, `polyline.rs`) return a plain
// `Vec<Point3<f64>>`, not a `Result` — they sit deep under `edge_loop.rs`,
// called from every advanced-face edge in a loop, and a face tolerates one
// bad edge by degrading (an EXISTING contract: a too-short knot vector, too
// few control points, etc. all already return the single start vertex with
// no error). Threading `Result` through that whole call graph to report ONE
// more malformed-curve case would touch far more than #4901's scope and risk
// changing how every OTHER already-tolerated malformed-curve case surfaces.
//
// Reusing `kernel::budget`'s shape instead: a thread-local flag, set at the
// point the degree/control-point bound trips, drained once per top-level
// representation item by the two callers that can report it — the router
// (`GeometryRouter::record_unsupported_item`, typed under
// `IfcType::IfcBSplineCurveWithKnots`) and the standalone surface-model
// processors that run without a router (a `diag_debug!` trace, the same
// floor already used there for the analogous capped-surface case, #4901
// review). Thread-local, not global: each rayon worker's element is
// independent, matching every other per-thread counter in this crate
// (`kernel::budget::COUNT`, `cdt::RECOVERY_EXHAUSTED`).
thread_local! {
    static CURVE_CAPPED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Record that a curve's degree or control-point count tripped its bound
/// (#4901) and was rejected rather than sampled. Call at the point of
/// rejection, before returning the degraded (single-vertex) result.
pub(super) fn note_curve_capped() {
    CURVE_CAPPED.with(|c| c.set(true));
}

/// Drain the flag: `true` if any curve capped since the last drain on this
/// thread. Callers drain once per top-level item so one capped edge among
/// many on the same face is reported once, not once per edge.
pub(crate) fn take_curve_capped() -> bool {
    CURVE_CAPPED.with(|c| c.replace(false))
}
