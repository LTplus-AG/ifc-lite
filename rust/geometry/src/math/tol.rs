// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tolerance catalogue (F2c, #7774, charter #7670): every named numeric
//! tolerance the geometry stack shares, with the unit it is measured in and
//! why it has that value.
//!
//! # Contract
//!
//! - **Values here are the values the code shipped with.** F2c is a refactor:
//!   each constant is the literal it replaced, bit for bit. Where two sites
//!   used different values for what looks like one concept, there are two
//!   constants (see "Open policy questions" below), not a silent unification.
//! - **Every constant states its unit.** The unit tags are:
//!   - *model units*: the IFC file's length unit (mm in a mm-authored file,
//!     m in a metre file). A constant in model units means a different
//!     physical distance per file. These are the scale-dependent tolerances
//!     C3 reviews.
//!   - *metres*: a physical distance, applied to data already scaled to
//!     metres.
//!   - *dimensionless*: a sine, cosine, ratio or parameter fraction.
//!   - *radians*, *relative* (a fraction of a magnitude), *ulps* (a multiple
//!     of f32 or f64 rounding error).
//!   - *length^n*: a power of model units (squared distance, determinant).
//! - **Thresholds are still arguments in [`super::v3`] and [`super::mat4`].**
//!   This module supplies the names callers pass.
//!
//! # Open policy questions (for C3, no behaviour change here)
//!
//! - [`POINT_COINCIDENT_EPS`] (1e-9) and [`CURVE_JUNCTION_EPS`] (1e-6) both
//!   answer "are these two profile or curve points the same point", in model
//!   units. A 1e-9 model-unit gap is 1 nm in a metre file and 1 pm in a mm
//!   file, a few ulps of f64 at 1 km coordinates (about 0.2 pm), so
//!   large-coordinate files can miss coincidences. C3 decides whether
//!   these become metres (scaled by `length_unit_scale`) or relative to the
//!   coordinate magnitude.
//! - [`PARAM_END_MARGIN`] is an absolute curve-parameter clamp, so a span
//!   narrower than 1e-6 collapses to its start. C3 decides whether it
//!   becomes relative to `t_max - t_min`.
//! - [`PARTIAL_VOID_EPS`] and [`MIN_PROFILE_DIMENSION`] are 1e-3 *model
//!   units* but are written (and were commented) as 1 mm: a micrometre in a
//!   mm file. C3 decides whether they take `length_unit_scale`.
//! - The `clash` crate keeps its own copies of [`F32_ULP_SCALE`] and
//!   [`MIN_SIN_THETA`] (D21: clash does not depend on geometry). A test in
//!   `tol_tests` reads clash's source and fails if either value moves.
//! - Deliberately not here: tolerances local to one algorithm that are already
//!   named and documented where they apply (`plane_eps`, `near_band`, the
//!   boolean kernel's exact-arithmetic thresholds). Moving them would
//!   separate a value from the proof that justifies it.

// ---------------------------------------------------------------------
// Linear algebra
// ---------------------------------------------------------------------

/// A 3x3 affine determinant below this is singular. Unit: dimensionless
/// (placement chains carry the unit scale in the translation only, so the
/// linear block is a rotation times an `IfcCartesianTransformationOperator`
/// scale). 1e-18 is a uniform operator scale of 1e-6 per axis; the corpus
/// minimum is 1e-3 (det 1e-9). D22: one value for glTF, the demesher and
/// every `affine_inverse`.
pub const SINGULAR_DET_EPS: f64 = 1e-18;

/// `normalize(v, min_len)` with this threshold refuses only an exactly zero
/// (or non-finite) vector. Unit: the input vector's own units. Used where the
/// caller has already established the vector is a difference of distinct
/// points and wants every non-zero direction.
pub const NORMALIZE_NONZERO: f64 = 0.0;

/// Smallest vector treated as a direction. Unit: the input's units (a unit
/// direction, a point difference in model units, or a cross product of two
/// unit axes). 1e-12 sits about four orders above the f64 rounding error of
/// a unit-scale cross product, so a refused vector really is degenerate.
pub const DIRECTION_MIN_LEN: f64 = 1e-12;

/// Smallest placement axis (`IfcAxis2Placement` Axis/RefDirection after
/// projection) accepted as a direction. Unit: dimensionless (axes are unit
/// vectors, possibly authored with a few decimals). Coarser than
/// [`DIRECTION_MIN_LEN`] because authored axes carry authoring noise.
pub const AXIS_MIN_LEN: f64 = 1e-9;

/// Smallest vector accepted as a facet or edge normal: the cross product of
/// two polygon edges, or a 2D edge or radial vector in profile units. Unit:
/// model units (length^2 for the edge cross product).
pub const EDGE_CROSS_MIN_LEN: f64 = 1e-10;

/// Smallest accumulated direction accepted as a unit vector: an axis left
/// after projecting it onto a plane, or a vertex normal summed from adjacent
/// face normals. Unit: dimensionless (sums of unit vectors). Coarse on
/// purpose: a near-cancelling sum has a direction that is mostly rounding
/// noise.
pub const COARSE_DIRECTION_MIN_LEN: f64 = 1e-6;

/// `|a - b|` below this in every element means "same matrix entry" when
/// testing a placement for identity. Unit: dimensionless for rotation
/// entries, model units for the translation column.
pub const IDENTITY_EPS: f64 = 1e-9;

/// The strict variant used for representation-map origins, where an
/// identity result drops the transform entirely. Unit: as [`IDENTITY_EPS`].
pub const IDENTITY_EPS_STRICT: f64 = 1e-12;

/// An `IfcAxis2Placement2D` profile placement whose location components and
/// direction deviate from the identity by less than this is skipped, and a
/// direction-ratio vector shorter than this falls back to +X. Unit: model
/// units for the location, dimensionless for the direction.
pub const PLACEMENT_2D_EPS: f64 = 1e-10;

/// Two directions whose cross product is shorter than this are parallel.
/// Unit: dimensionless for the unit directions of `structural_edge` (the sine
/// of the angle); length^2 for the unnormalised 2D edge vectors of
/// `geom2d::line_intersection`, whose determinant is compared directly.
pub const PARALLEL_EPS: f64 = 1e-9;

/// Maximum component error when comparing two composed wall and opening
/// frames to a signed axis permutation. Unit: dimensionless.
pub(crate) const WALL_OPENING_AXIS_EPS: f64 = 1.0e-10;

/// Largest placement roundoff for deciding that an aligned recess misses a
/// wall body's interior. Above this uncertainty the ordinary cut decides.
/// Unit: metres, after unit scaling.
pub(crate) const WALL_OPENING_MAX_ROUNDOFF_M: f64 = 1e-9;

/// Two unit axes are treated as orthogonal when `|dot|` is at most this, and
/// as the same axis when `dot > 1 - this`. Unit: dimensionless (a cosine,
/// 1e-4 is about 0.6 degrees).
pub const ORTHO_EPS: f64 = 1.0e-4;

/// Two edge vectors with `sin(theta)` below this are collinear, so their
/// cross product defines no plane. Unit: dimensionless (a sine, 1e-3 is
/// about 0.06 degrees). Scale-free, unlike an absolute cross-product floor.
pub const MIN_SIN_THETA: f64 = 1.0e-3;

// ---------------------------------------------------------------------
// f32 rounding
// ---------------------------------------------------------------------

/// Half a unit in the last place of an f32, relative: `2^-24`. Unit:
/// relative (ulps). The worst-case error of rounding one coordinate to f32.
pub const F32_HALF_ULP_REL: f64 = 1.0 / 16_777_216.0;

/// One f32 ULP at magnitude 1, relative: `2^-23` (`f32::EPSILON`). Unit:
/// relative (ulps).
pub const F32_ULP_REL: f64 = 1.0 / 8_388_608.0;

/// The worst-case f32 ULP for a coordinate of magnitude 2 or more: `2^-22`
/// (the true ULP in `[2, 4)`, growing for larger magnitudes). Unit: relative
/// (ulps). The multiplier of an `extent` or `|v|` that gives an absolute
/// noise tolerance in the same units as that magnitude, for quantities
/// derived from f32-stored vertices.
pub const F32_ULP_SCALE: f64 = 1.0 / 4_194_304.0;

/// Eight f32 ULPs, relative: `2^-20`. Unit: relative (ulps). The budget for
/// a world-space position recomposed through a handful of float ops
/// (`instancing::verify`), where drift beyond the stored precision is a few
/// ULPs.
pub const F32_ULP_8: f64 = F32_ULP_REL * 8.0;

// ---------------------------------------------------------------------
// Curves and profiles (all in model units unless stated)
// ---------------------------------------------------------------------

/// Two consecutive profile or curve points closer than this (per axis, or in
/// norm) are the same point and the second is dropped. Unit: model units.
pub const POINT_COINCIDENT_EPS: f64 = 1e-9;

/// A radius, segment or span at or below this is zero length. Unit: model
/// units.
pub const LENGTH_ZERO_EPS: f64 = 1e-9;

/// First and last point of a swept curve closer than this per axis close the
/// loop. Unit: model units. Coarser than [`POINT_COINCIDENT_EPS`] because the
/// two ends come from independently evaluated parametrisations.
pub const CURVE_JUNCTION_EPS: f64 = 1e-6;

/// Endpoints this close meet at a bounded surface's loop or segment joint.
/// Unit: model length for a bounded plane, basis parameter coordinates for a p-curve.
pub(crate) const SURFACE_BOUNDARY_JOIN_EPS: f64 = 1e-7;

/// A bounded patch's loop point this close to a side of the loop's parameter
/// rectangle, as a fraction of that rectangle's extent along the side's
/// normal axis, lies on the side. Unit: relative.
pub(crate) const SURFACE_RECTANGLE_REL: f64 = 1e-6;

/// A parameter this close to a polyline vertex of a swept surface's curve is
/// at the vertex, so an edge ending there does not cross it. Unit: polyline
/// parameter (one per segment).
pub(crate) const SURFACE_CREASE_EPS: f64 = 1e-9;

/// Two consecutive composite-curve segment end points closer than this (per
/// axis) are the same joint and the repeat is dropped. Unit: model units.
pub const SEAM_EPS: f64 = 1e-9;

/// A curve parameter within this of a span end is at that end. Unit:
/// dimensionless (a fraction of the span, or radians on a circle).
pub const PARAM_EPS: f64 = 1e-9;

/// Squared distance below which two sampled curve points coincide
/// (1e-6 model units). Unit: length^2.
pub const SAMPLE_COINCIDENT_SQ: f64 = 1e-12;

/// Squared distance below which a sampled curve's last point already is its
/// end (1e-9 model units). Unit: length^2.
pub const SAMPLE_END_COINCIDENT_SQ: f64 = 1e-18;

/// A trim span of at most this is empty and falls back to the full domain.
/// Unit: curve parameter units.
pub const TRIM_SPAN_MIN: f64 = 1e-12;

/// The last sampled parameter stays this far inside the span end so the
/// evaluator never reads on the closing knot. Unit: absolute curve parameter
/// units (not relative to the span; see the open policy questions).
pub const PARAM_END_MARGIN: f64 = 1e-6;

/// A B-spline basis value or knot-span denominator below this is zero. Unit:
/// dimensionless.
pub const BASIS_EPS: f64 = 1e-10;

/// A loop point farther than this fraction of its loops' size from a curved
/// B-spline surface is not on it, and the face is not trimmed. Unit:
/// relative. Exporters place edges on the surface to their own modelling
/// tolerance, far inside 1%.
pub const BSPLINE_TRIM_OFF_SURFACE_REL: f64 = 1e-2;

/// Two points of a B-spline surface within this fraction of its size are one
/// point (a seam, a pole). Unit: relative.
pub const BSPLINE_TRIM_COINCIDENT_REL: f64 = 1e-6;

/// A point inverted from the previous loop point's parameters within this
/// fraction of the surface's size is kept without a fresh grid seed, even
/// held at a seam. Unit: relative.
pub const BSPLINE_TRIM_TRUST_PREVIOUS_REL: f64 = 1e-9;

/// A trim-loop point within this fraction of the parameter domain of the
/// domain's edge is on that edge. Unit: dimensionless (domain fraction).
pub const BSPLINE_TRIM_DOMAIN_EDGE: f64 = 1e-6;

/// A trim loop on the domain's edge enclosing all but this fraction of the
/// domain encloses all of it. Unit: dimensionless (domain area fraction).
pub const BSPLINE_TRIM_DOMAIN_AREA_SLACK: f64 = 1e-5;

/// A trim region whose extent along one parameter axis is below this
/// fraction of that axis' domain is degenerate. Each axis is measured
/// against its own domain, so scaling one axis' knots changes nothing. Unit:
/// dimensionless (domain fraction).
pub const BSPLINE_TRIM_EXTENT_REL: f64 = 1e-12;

/// A trim ring enclosing less than this is degenerate. Unit: grid cells
/// squared of the trim triangulation (dimensionless, per-axis normalised).
pub const BSPLINE_TRIM_RING_AREA_EPS: f64 = 1e-12;

/// A point-inversion normal matrix whose determinant is below this fraction
/// of the product of its diagonal is singular (a pole or a fold). Unit:
/// relative, invariant under scaling either parameter.
pub const BSPLINE_INVERT_SINGULAR_REL: f64 = 1e-12;

/// A loop point within this fraction of its loops' size of a curved
/// B-spline surface is on it: a descent from the previous loop point that
/// lands this close is kept, and two sheets both this close are ambiguous.
/// Unit: relative. Above exporter modelling tolerance (CATIA writes edges
/// about 1e-5 m off their surface), far below the off-surface reach.
pub const BSPLINE_TRIM_ON_SURFACE_REL: f64 = 1e-4;

/// Two positions round a trim box's perimeter this close are tied (unit: box
/// sides, the perimeter runs 0 to 4), and so are two diagonal lengths this
/// fraction apart (relative). A tie is broken one fixed way, so a loop
/// rebased or rescaled by rounding meshes the same.
pub const BSPLINE_TRIM_ZIP_TIE: f64 = 1e-9;

/// An interior grid point closer than this to a trim-loop edge is left out,
/// so no sliver separates it from the edge. Unit: grid cells of the trim
/// triangulation (dimensionless).
pub const BSPLINE_TRIM_EDGE_CLEARANCE: f64 = 0.25;

/// Two trim-ring points closer than this are one point. Unit: grid cells of
/// the trim triangulation (dimensionless).
pub const BSPLINE_TRIM_RING_POINT_EPS: f64 = 1e-9;

/// A point-inversion step below this has converged. Unit: dimensionless
/// (fraction of the parameter span).
pub const BSPLINE_INVERT_STEP_CONVERGED: f64 = 1e-13;

/// Angles closer than this are the same angle when deduplicating arc
/// breakpoints, and a span within this of 0 or tau is degenerate or full.
/// Unit: radians.
pub const ANGLE_EPS: f64 = 1e-6;

/// A trim angle within this of a full turn is a full turn, and a latitude
/// within this past a pole is the pole: about a millionth of a turn, the
/// rounding of an angle written to six significant digits or converted by an
/// eight-digit degree factor (360 x 0.017453293 is 1.7e-7 past a turn).
/// Unit: radians.
pub(crate) const SURFACE_ANGLE_LIMIT_EPS: f64 = std::f64::consts::TAU * 1e-6;

/// Arc end points closer than this fraction of `max(radius, 1)` are
/// coincident, so the arc is a full circle. Unit: relative.
pub const ARC_COINCIDENT_REL: f64 = 1e-6;

/// A counter-clockwise arc sweep below this is zero (and promoted to a full
/// circle when the end points coincide). Unit: radians.
pub const ARC_SWEEP_MIN: f64 = 1e-9;

/// Turning angle of one segment of an advanced-face edge curve at `Medium`:
/// 12 degrees, 30 segments per full circle (divided by the quality's density
/// factor). Circle and ellipse edges are walked at this step; a B-spline edge
/// span turning by less is fine enough even when its chord misses
/// [`CHORD_TOL_M`]. Unit: radians.
pub const EDGE_SEGMENT_ANGLE: f64 = std::f64::consts::TAU / 30.0;

/// Absolute chord deviation budget when tessellating an arc: 0.5 mm. Unit:
/// metres. It is a physical budget, so it is only correct on data already
/// in metres.
pub const CHORD_TOL_M: f64 = 5.0e-4;

/// A void extending to within this of an extrusion's start or end face is a
/// through-void. Unit: model units, written as 1 mm (see the open policy
/// questions).
pub const PARTIAL_VOID_EPS: f64 = 0.001;

/// Smallest profile width or height that extrudes. Unit: model units,
/// commented as 1 mm (see the open policy questions).
pub const MIN_PROFILE_DIMENSION: f64 = 0.001;

/// An extrusion direction component below this is zero (the extrusion is
/// along local Z). Unit: dimensionless.
pub const EXTRUSION_AXIS_COMPONENT_EPS: f64 = 0.001;

// Retained numerical edge (already scaled to metres; not raw IFC units)
// ---------------------------------------------------------------------

/// Smallest admitted retained line length, circle radius or sweep thickness
/// normal to the profile. Unit: metres. Floor of the retained request domain.
pub const RETAINED_MIN_LENGTH_M: f64 = 1e-12;

/// Maximum component mismatch between opposite parameterized rectangle edges.
/// Unit: metres. Kept separate from minimum feature size: this checks closure
/// of the derived rectangle that selects the rectangle qualification.
pub const RETAINED_RECTANGLE_EDGE_EPS_M: f64 = 1e-12;

/// Absolute join distance for consecutive derived retained boundary endpoints.
/// Unit: metres. Independent trigonometric evaluation may introduce roundoff.
pub const RETAINED_BOUNDARY_JOIN_EPS_M: f64 = 1e-10;

/// Absolute floor in twice-area checks and their source/derived agreement
/// budget. Unit: metres squared (on twice signed area, not ordinary area).
pub const RETAINED_TWICE_AREA_EPS_M2: f64 = 1e-18;

/// Relative source/derived twice-area agreement budget. Unit: relative.
/// Added to the separate absolute twice-area floor.
pub const RETAINED_TWICE_AREA_REL: f64 = 1e-9;

/// Circular-interval endpoint margin at zero and one full turn. Unit: radians.
pub const RETAINED_ARC_INTERVAL_EPS_RAD: f64 = 1e-12;

/// Circular X-axis length deviation from unity. Unit: dimensionless.
pub const RETAINED_CIRCLE_BASIS_EPS: f64 = 1e-12;

/// Dot-product deviation of source placement axes from an orthonormal frame.
/// Unit: dimensionless. Retained requests accept rigid placements only.
pub const RETAINED_RIGID_DOT_EPS: f64 = 1e-10;

/// Orthonormal dot-product and right-handed cross-product deviation at the
/// retained dependency boundary. Unit: dimensionless. Matches the adapter's
/// existing proper-rigid admission at 1e-12; this is stricter than the authored
/// source-placement tolerance and does not change the native/browser policy.
#[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) const RETAINED_DEPENDENCY_RIGID_EPS: f64 = 1e-12;

/// How far a retained face set's published facet may turn from its authored row's plane
/// before the row counts as warped and the face set is refused: the normal gate's
/// `normalPlanarRadians` (tests/fixtures/cli-retained/tolerances.d/m11-n.json).
/// Unit: radians.
#[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
pub(crate) const RETAINED_ROW_PLANE_RADIANS: f64 = 1e-9;

/// A retained face-set triangle whose doubled area is at most this times its longest edge is a
/// sliver: its facet direction is noise, so it does not decide whether its row is planar. Same
/// rule as the normal gate's `is_sliver` (rust/retained-native/src/oracle/normals_check.rs).
/// Unit: metres (area per length).
#[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
pub(crate) const RETAINED_SLIVER_AREA_PER_LENGTH: f64 = 1e-12;

/// A loop point farther than this fraction of its loops' size from an
/// `IfcSurfaceOfLinearExtrusion` is not on it, and the face keeps its planar
/// boundary. Unit: relative. Same reasoning as `BSPLINE_TRIM_OFF_SURFACE_REL`.
pub const EXTRUSION_FACE_OFF_SURFACE_REL: f64 = 1e-2;

/// Two points of an extruded-surface face within this fraction of its loops'
/// size are one point (a closed swept curve's seam, a repeated loop point).
/// Unit: relative.
pub const EXTRUSION_FACE_COINCIDENT_REL: f64 = 1e-9;

/// Most work an `IfcSurfaceOfLinearExtrusion` face may cost before it keeps
/// its planar boundary: loop points times swept-curve spans (mapping each
/// loop point onto the curve), plus loop points times the interior points
/// and triangles tested against the loops. A count, never a timer, so every
/// build keeps the same faces. Unit: point-to-edge tests. The corpus's
/// largest face costs under 50k (472_2222.ifc). A 700-point polyline sweep
/// with a 1400-point loop costs 44M and meshes in 0.3 s; one of 8000 points
/// with a 16000-point loop is refused, where it took over 20 s.
pub const EXTRUSION_FACE_MAX_WORK: u64 = 50_000_000;

/// Most loop points, outer and inner together, one advanced or bounded face
/// may map, invert or triangulate (a curve-bounded plane, a trimmed B-spline
/// face, an extruded-surface face). Past this the face takes its coarser
/// fallback: a coarser boundary, the untrimmed grid, or its planar boundary.
/// Unit: points.
pub(crate) const FACE_MAX_LOOP_POINTS: usize = 16_384;
