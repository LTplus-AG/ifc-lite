// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Retained numerical edge: values already scaled to metres, not raw IFC units.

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

/// Retained face-set warp gate: m11-n `normalPlanarRadians`. Unit: radians.
pub const RETAINED_ROW_PLANE_RADIANS: f64 = 1e-9;

/// That gate's `is_sliver`: doubled area <= this x longest edge. Unit: metres.
pub const RETAINED_SLIVER_AREA_PER_LENGTH: f64 = 1e-12;
