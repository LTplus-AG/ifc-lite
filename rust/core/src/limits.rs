// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounds on walks over file-supplied entity references, plus the
//! large-coordinate threshold every crate gates the RTC re-base on
//! ([`LARGE_COORD_THRESHOLD_METERS`]).
//!
//! A cap bounds one path's LENGTH only. A walk that can revisit also needs a
//! cycle guard, and one that fans out over a DAG also needs a work budget; the
//! three are not interchangeable and choosing wrongly fails silently in both
//! directions. The rule for picking, and the scope rule for the visited set,
//! are in AGENTS.md under "Bounding walks over file-supplied references" —
//! there rather than here, because whoever needs it is adding a NEW walk
//! somewhere else and will not open this file.

/// Maximum bytes in one STEP entity record accepted by the full tokenizers.
///
/// Scanners may still walk a larger record without allocating per token, but
/// Rust/native, Rust/WASM and the TypeScript on-demand decoder all refuse it
/// before copying or decoding the record. Large tessellated geometry has
/// dedicated bounded byte readers; ordinary schema records are far smaller.
pub(crate) const MAX_STEP_RECORD_BYTES: usize = 32 * 1024 * 1024;

/// Maximum positional attributes in one STEP entity record.
///
/// IFC schema arities are far below this value. Keeping this separate from
/// aggregate width rejects a comma-only product record before its attacker-
/// controlled attributes are materialized.
pub(crate) const MAX_STEP_TOP_LEVEL_TOKENS: usize = 256;

/// Maximum members in any one STEP aggregate or typed-value argument list.
pub(crate) const MAX_STEP_LIST_ITEMS: usize = 262_144;

/// Maximum total tokens, including aggregate and typed-value wrappers, in one
/// record. This bounds many individually-valid lists in the same record.
pub(crate) const MAX_STEP_RECORD_TOKENS: usize = 1_048_576;

/// Maximum retained token-vector or decoded-attribute allocation for one STEP
/// record. The two representations are checked independently while the record
/// byte and token caps bound their combined peak.
pub(crate) const MAX_STEP_RETAINED_BYTES: usize = 64 * 1024 * 1024;

/// Maximum `IfcMappedItem` → `IfcRepresentationMap` → `MappedRepresentation.Items`
/// nesting any walk in this workspace will follow.
///
/// Shared by geometry's `representation::RepresentationWalk` callers (product
/// admission, profile extraction and mapped RTC voting), the `program` mapping
/// controller and `representation::unwrap` probes, processing's element-colour
/// and opening-style walks, and the WASM styling colour resolver. The generic
/// representation walk accepts a caller-selected depth; these geometry callers
/// pass this bound and also bound branching expansion work where applicable.
///
/// Disagreement fails SILENTLY, which is why it is worth making structural. A
/// mid-review revision of #2864 held 16 against the router's 32: an element
/// whose chain was 17 to 32 links long would have rendered its geometry and
/// quietly lost its authored colour. That was caught before merge and never
/// shipped — the point is that nothing except a reviewer's attention was
/// stopping it.
///
/// `ifc_lite_processing::symbolic::item_walk::MAX_ITEM_DEPTH` also walks this
/// chain and asserts equality with this constant, but deliberately keeps its
/// own name: it charges `depth + 1` for `IfcGeometricSet` elements and
/// `IfcCompositeCurve` segments as well, so an equal number does not mean equal
/// reach. It is never more permissive than this one.
///
/// A walk over this chain also needs a cycle guard; the cap alone is not
/// sufficient (see the module docs above for which kind).
pub const MAX_MAPPED_ITEM_DEPTH: u32 = 32;

/// Maximum `IfcLocalPlacement.PlacementRelTo` chain the export ParentContext
/// walks follow. It no longer bounds placement resolution: since F3b (D27)
/// `ifc_lite_geometry::placement::resolve_chain` walks the chain iteratively
/// with a visited set and **no cap**, so a chain of any length resolves in full
/// and a cycle is refused and counted. A cap there would make a memoised
/// answer depend on which product warmed an ancestor first (#3012).
///
/// The text below records why the cap was 100 when it bounded the recursive
/// walks (the mesh path and the 2D drawing path, which disagreed, 32 against
/// 100, and drew an element on a 33-to-101-link chain in two places, #2873).
/// L-export renames the remaining bound and deletes this constant.
///
/// ## Why 100 and not 32
///
/// The 32 carried the rationale "keep low for WASM — each frame uses ~2KB+ of
/// stack". The wasm bundles are linked with `-zstack-size=8388608`
/// (`.cargo/config.toml` and both extra bundles in `scripts/build-wasm.sh`), so
/// the budget is 8 MiB and the cap's own worst case is ~0.1% of it; native
/// hosts give the geometry pool 256 MiB (`rust/ffi`, `rust/python`). Measured
/// rather than assumed: see the frame figures in #2873. `PlacementRelTo` is a
/// single reference, so this walk has fan-out 1 and costs O(depth) — the
/// breadth blow-up that makes a depth cap the wrong instrument elsewhere (see
/// AGENTS.md) does not apply here.
///
/// The two candidates are not symmetric. Equalising UP lets the mesh path
/// compose chains it currently flattens; equalising DOWN would make the 2D path
/// start flattening chains it composes correctly today, silently. Across the
/// 111 fixtures in `tests/models` that contain placements the deepest chain is
/// 7 links, so neither value binds on any file in the corpus and the choice is
/// decided entirely by which failure is worse on a file that does exceed it.
///
/// This bounds one path's LENGTH only. A walk over a chain that can revisit
/// also needs a cycle guard; see the module docs above.
///
/// Consumers migrated in the F3b lane (D27) walk `PlacementRelTo` through
/// `ifc_lite_geometry::placement`, iteratively with a visited set, without this
/// depth bound. The recursive symbolic placement walk in
/// `rust/processing/src/symbolic/transform.rs` remains deferred to P2.
/// The constant is kept for the L-export retirement.
pub const MAX_PLACEMENT_DEPTH: usize = 100;

/// Maximum `ParentContext` chain (`IfcGeometricRepresentationSubContext` ->
/// parent -> ...) the export writers follow when they validate or look up a
/// representation context (#7791). These walks follow a different attribute
/// of a different entity from the `PlacementRelTo` walks bounded by
/// [`MAX_PLACEMENT_DEPTH`], so they carry their own bound: borrowing the
/// placement one tied two unrelated limits together. Real files nest a
/// context two or three deep; every walk also keeps a visited set, so this
/// only bounds the work on a malformed file.
pub const MAX_CONTEXT_DEPTH: usize = 100;

/// The large-coordinate threshold (metres): a world coordinate whose magnitude
/// exceeds this needs RTC re-basing before it is cast to f32, or the model
/// renders with vertex jitter.
///
/// Shared because every crate that decides "is this model far from the
/// origin" must draw the line in the same place: a copy that drifts fails
/// silently (one side re-bases, the other does not, and the two frames differ
/// by the whole offset). It lives in `ifc_lite_core` because core's own
/// placement-bounds scan needs it and cannot import from above;
/// `ifc_lite_geometry` re-exports it under the same name.
///
/// Prefer [`coord_is_large`] to comparing against this directly, so the
/// comparison (strictly greater, any axis, absolute value) also has one home.
///
/// ## Why 1 km and not 10 km (#4934)
///
/// The line is precision-derived, not distance-derived: it is the point past
/// which the f32 store the mesh path casts into loses more than a BIM
/// tolerance. f32 has a 24-bit mantissa, so its ULP near `x` is
/// `2^(exponent(x) - 23)`; at 1 km that is ~0.061 mm, and at the old 10 km
/// line it is ~0.5-1 mm — comparable to the flush-face tolerances authoring
/// tools actually hit, so two faces meant to be coincident round to
/// *different* f32 lattice nodes and z-fight (#4934's report: 6.3 km survey
/// coordinates, ~0.26 mm ULP, visible speckle over every join). 1 km keeps
/// worst-case quantization at a fraction of a millimetre while matching the
/// existing `NEAR_ORIGIN` band in `rust/geometry/src/router/rtc_offset.rs`,
/// so a model just inside the line and the detector's own "already near the
/// origin" judgment agree.
pub const LARGE_COORD_THRESHOLD_METERS: f64 = 1000.0;

/// True when any component of `point` (metres) lies strictly beyond
/// [`LARGE_COORD_THRESHOLD_METERS`] from the origin.
#[inline]
pub fn coord_is_large(point: (f64, f64, f64)) -> bool {
    point.0.abs() > LARGE_COORD_THRESHOLD_METERS
        || point.1.abs() > LARGE_COORD_THRESHOLD_METERS
        || point.2.abs() > LARGE_COORD_THRESHOLD_METERS
}

/// What an RTC detector concluded about a model's coordinates. The anchor and
/// the decision travel together because the decision is not a property of the
/// anchor: the placement-bounds scan decides on the bbox CORNERS and answers
/// with the bbox CENTRE, which can be inside the threshold (8.5 km centre, 15 km
/// corner) or even the origin, while the coordinates still need re-basing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum RtcVerdict {
    /// Every coordinate judged is inside the threshold: nothing to subtract.
    Small,
    /// Some coordinate is past the threshold: subtract `anchor` before the f32
    /// cast, whatever the anchor's own magnitude.
    Large { anchor: (f64, f64, f64) },
}

impl RtcVerdict {
    /// For a detector whose anchor IS its evidence (the job sampler's median).
    #[inline]
    pub fn of_anchor(anchor: (f64, f64, f64)) -> Self {
        if coord_is_large(anchor) {
            Self::Large { anchor }
        } else {
            Self::Small
        }
    }

    /// The translation to subtract: the anchor when large, zero when small.
    #[inline]
    pub fn offset(self) -> (f64, f64, f64) {
        match self {
            Self::Small => (0.0, 0.0, 0.0),
            Self::Large { anchor } => anchor,
        }
    }
}

// The `IfcComplexProperty` walk policy (#7675) lives in its own file for the
// module-size rule; its items are this module's, so every path stays
// `ifc_lite_core::limits::*`.
mod complex_property;
pub use complex_property::*;

#[cfg(test)]
mod tests {
    use super::*;

    /// #4611, lowered by #4934. The documented contract: 1 km, strictly
    /// greater, any axis, sign ignored. Pinned here because every former copy
    /// compared the same way and a predicate that flipped to `>=` or dropped
    /// an axis would move the needs-shift decision for every consumer at
    /// once.
    #[test]
    fn large_coord_threshold_is_the_documented_1_km() {
        assert_eq!(LARGE_COORD_THRESHOLD_METERS, 1_000.0);
        assert!(!coord_is_large((1_000.0, 0.0, 0.0)));
        assert!(!coord_is_large((-1_000.0, -1_000.0, -1_000.0)));
        assert!(coord_is_large((1_000.5, 0.0, 0.0)));
        assert!(coord_is_large((0.0, -1_000.5, 0.0)));
        assert!(coord_is_large((0.0, 0.0, 1_000.5)));
    }

    /// The documented contract. This pins the VALUE; the constant being shared
    /// is what pins agreement between the three walks, and that is now
    /// structural rather than asserted.
    #[test]
    fn mapped_item_depth_is_the_documented_32() {
        assert_eq!(MAX_MAPPED_ITEM_DEPTH, 32);
    }

    /// The documented contract, pinned separately from the two sites that
    /// import it — those assert they ARE this constant, which cannot also pin
    /// its value.
    #[test]
    fn placement_depth_is_the_documented_100() {
        assert_eq!(MAX_PLACEMENT_DEPTH, 100);
    }

    /// Pinned separately from the export walks that import it (#7791).
    #[test]
    fn context_depth_is_the_documented_100() {
        assert_eq!(MAX_CONTEXT_DEPTH, 100);
    }
}
