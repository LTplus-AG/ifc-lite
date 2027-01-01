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
//!   - *model units*: the IFC length unit (e.g. mm or m). C3 reviews these
//!     tolerances because the physical distance varies with the file.
//!   - *metres*: a physical distance after scaling to metres.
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
//! - [`PARTIAL_VOID_EPS`] is 1e-3 *model units* but is written as 1 mm: a
//!   micrometre in a mm file. C3 decides whether it takes `length_unit_scale`.
//! - The `clash` crate keeps its own copies of [`F32_ULP_SCALE`] and
//!   [`MIN_SIN_THETA`] (D21: clash does not depend on geometry). A test in
//!   `tol_tests` reads clash's source and fails if either value moves.
//! - Deliberately not here: tolerances local to one algorithm that are already
//!   named and documented where they apply (`plane_eps`, `near_band`, the
//!   boolean kernel's exact-arithmetic thresholds). Moving them would
//!   separate a value from the proof that justifies it.

mod curves;
mod linear;
mod retained;
mod voids;

// Listed by name, so the compiler refuses a re-export wider than its constant.
pub use curves::{
    ANGLE_EPS, ARC_COINCIDENT_REL, ARC_SWEEP_MIN, BASIS_EPS, BSPLINE_INVERT_SINGULAR_REL,
    BSPLINE_INVERT_STEP_CONVERGED, BSPLINE_TRIM_COINCIDENT_REL, BSPLINE_TRIM_DOMAIN_AREA_SLACK,
    BSPLINE_TRIM_DOMAIN_EDGE, BSPLINE_TRIM_EDGE_CLEARANCE, BSPLINE_TRIM_EXTENT_REL,
    BSPLINE_TRIM_OFF_SURFACE_REL, BSPLINE_TRIM_ON_SURFACE_REL, BSPLINE_TRIM_RING_AREA_EPS,
    BSPLINE_TRIM_RING_POINT_EPS, BSPLINE_TRIM_TRUST_PREVIOUS_REL, BSPLINE_TRIM_ZIP_TIE,
    CHORD_TOL_M, CURVE_JUNCTION_EPS, EDGE_SEGMENT_ANGLE, EXTRUSION_FACE_COINCIDENT_REL,
    EXTRUSION_FACE_MAX_WORK, EXTRUSION_FACE_OFF_SURFACE_REL, LENGTH_ZERO_EPS, PARAM_END_MARGIN,
    PARAM_EPS, POINT_COINCIDENT_EPS, SAMPLE_COINCIDENT_SQ, SAMPLE_END_COINCIDENT_SQ, SEAM_EPS,
    TRIM_SPAN_MIN,
};
pub(crate) use curves::{
    ANALYTIC_RIM_REL, CYLINDER_AXIS_REL, FACE_MAX_LOOP_POINTS, FULL_TURN_REL,
    PLANE_ANGLE_SCALE_REL, PLANE_CORNER_REL, SURFACE_ANGLE_LIMIT_EPS, SURFACE_BOUNDARY_JOIN_EPS,
    SURFACE_CREASE_EPS, SURFACE_RECTANGLE_REL, SWEPT_CROWD_TIE_EPS, TRIM_SEARCH_REL,
};
pub use linear::{
    AXIS_MIN_LEN, COARSE_DIRECTION_MIN_LEN, DIRECTION_MIN_LEN, EDGE_CROSS_MIN_LEN,
    F32_HALF_ULP_REL, F32_ULP_8, F32_ULP_REL, F32_ULP_SCALE, IDENTITY_EPS, IDENTITY_EPS_STRICT,
    MIN_SIN_THETA, NORMALIZE_NONZERO, ORTHO_EPS, PARALLEL_EPS, PLACEMENT_2D_EPS, SINGULAR_DET_EPS,
};
pub(crate) use linear::{
    APART_GROWS_UNTIL_M, CELL_BORDER, CELL_REACHES, GRID_APART_M, JOINED_MOVE_M, JOINED_MOVE_REACHES,
    ROUNDED_APART_M, SAME_VOLUME_M3, SAME_VOLUME_REL, SQUARED_REACH_MARGIN,
};
pub use retained::{
    RETAINED_ARC_INTERVAL_EPS_RAD, RETAINED_BOUNDARY_JOIN_EPS_M, RETAINED_CIRCLE_BASIS_EPS,
    RETAINED_MIN_LENGTH_M, RETAINED_RECTANGLE_EDGE_EPS_M, RETAINED_RIGID_DOT_EPS,
    RETAINED_ROW_PLANE_RADIANS, RETAINED_SLIVER_AREA_PER_LENGTH, RETAINED_TWICE_AREA_EPS_M2,
    RETAINED_TWICE_AREA_REL,
};
#[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
#[cfg_attr(not(test), allow(unused_imports))]
pub(crate) use retained::RETAINED_DEPENDENCY_RIGID_EPS;
// `MIN_PROFILE_DIMENSION` stays public until the next major version.
#[allow(deprecated)]
pub use voids::{
    EXTRUSION_AXIS_COMPONENT_EPS, MIN_PROFILE_DIMENSION, PARTIAL_VOID_EPS,
    SPATIAL_PROBE_FACE_OFFSET_M,
};
pub(crate) use voids::{
    OPENING_JOIN_EPS_M, PHYSICAL_WELD_M, SEAM_PLANE_TOL, SPACE_VOLUME_BARYCENTRIC_EPS,
    SPACE_VOLUME_RAY_PARALLEL_SIN, SPATIAL_PROBE_JAMB_MARGIN_M, SPATIAL_PROBE_SURFACE_EPS_M,
    WALL_OPENING_AXIS_EPS, WALL_OPENING_MAX_ROUNDOFF_M,
};
