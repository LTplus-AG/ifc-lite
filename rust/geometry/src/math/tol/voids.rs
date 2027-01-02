// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings, extrusion ends, coplanar consolidation and the probes that find
//! rooms beside a doorway.

// Openings

/// Opening halves (metres). One µm covers world-centre rounding before RTC
/// subtraction, well below the cellular cut's 15 µm snap grid.
pub(crate) const OPENING_JOIN_EPS_M: f64 = 1e-6;

/// Maximum component error when comparing two composed wall and opening
/// frames to a signed axis permutation. Unit: dimensionless.
pub(crate) const WALL_OPENING_AXIS_EPS: f64 = 1.0e-10;

/// Largest placement roundoff for deciding that an aligned recess misses a
/// wall body's interior. Above this uncertainty the ordinary cut decides.
/// Unit: metres, after unit scaling.
pub(crate) const WALL_OPENING_MAX_ROUNDOFF_M: f64 = 1e-9;

// Spatial probes

/// A probe point or segment this close to a triangle touches it: 0.1 µm. Unit:
/// metres. World positions rebuilt from `f32` vertices and a mesh origin carry
/// rounding, so an exact zero test would miss real contact.
pub(crate) const SPATIAL_PROBE_SURFACE_EPS_M: f64 = 1e-7;

/// How far past a doorway face the room probes start: 5 cm. Unit: metres. Far
/// enough to leave the wall's own surface, near enough to stay in the room the
/// door opens into.
pub const SPATIAL_PROBE_FACE_OFFSET_M: f64 = 0.05;

/// Host faces within this of an opening's side count as its jamb: 2 cm. Unit:
/// metres. Wider than authoring gaps between a door and its cut, narrow enough
/// to leave out other faces inside the opening's width.
pub(crate) const SPATIAL_PROBE_JAMB_MARGIN_M: f64 = 0.02;

/// A ray hit whose smallest barycentric coordinate is within this of zero grazes
/// the triangle's edge. Unit: dimensionless. Neighbouring triangles could both
/// count such a hit or both miss it, so the ray is discarded and another cast.
pub(crate) const SPACE_VOLUME_BARYCENTRIC_EPS: f64 = 1e-9;

/// A ray whose angle to a triangle's plane has a sine at or below this is
/// parallel to it and is skipped. Unit: dimensionless (a sine). The hit
/// parameters divide by that sine, so below this they are only rounding noise.
pub(crate) const SPACE_VOLUME_RAY_PARALLEL_SIN: f64 = 1e-12;

// Extrusions

/// A void extending to within this of an extrusion's start or end face is a
/// through-void. Unit: model units, written as 1 mm (see the open policy
/// questions).
pub const PARTIAL_VOID_EPS: f64 = 0.001;

/// Formerly the profile width or height below which the aspect-ratio limit on
/// end caps did not apply. That limit is gone (#15210). Unit: model units.
#[deprecated(note = "no longer used: every extrusion gets its end caps, whatever its proportions")]
pub const MIN_PROFILE_DIMENSION: f64 = 0.001;

/// An extrusion direction component below this is zero (the extrusion is
/// along local Z). Unit: dimensionless.
pub const EXTRUSION_AXIS_COMPONENT_EPS: f64 = 0.001;

/// How much the opposite sides of a rectangle, and its diagonals, may differ for a
/// sectioned solid to be drawn up to the end of its line (#16102): 1 µm. Unit: metres,
/// after unit scaling. It covers the last written decimal of a file in metres; those
/// of the twelve beams that the rule is for do not differ at all.
pub(crate) const LINE_END_RECTANGLE_M: f64 = 1e-6;

/// How far a corner of such a solid may be from where it belongs once the solid is
/// placed: 0.1 mm. Unit: metres. Above the steps of f32 within 128 m, far below the
/// 10 mm that the solid has at least. For a turned site the native engine rounds once
/// more after the check, as for every element.
pub(crate) const LINE_END_CORNER_M: f64 = 1e-4;

// Coplanar consolidation (`csg::consolidate`)

/// How far off a face plane a neighbour's seam corner may lie and still split that face's edge. Unit: model units.
pub(crate) const SEAM_PLANE_TOL: f64 = 1.0e-5;

/// Corners this close are one when a cleaned result is scored, as in the winding pass. Unit: metres (`f32` positions).
pub(crate) const PHYSICAL_WELD_M: f32 = 1.0e-5;
