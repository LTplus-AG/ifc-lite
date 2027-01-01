// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Vectors, matrices, directions and `f32` rounding.

// Linear algebra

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

/// `|a - b|` below this in every element means "same matrix entry" when testing a placement for
/// identity. Unit: dimensionless for rotation entries, model units for the translation column.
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

/// Two unit axes are treated as orthogonal when `|dot|` is at most this, and as the same axis
/// when `dot > 1 - this`. Unit: dimensionless (a cosine, 1e-4 is about 0.6 degrees).
pub const ORTHO_EPS: f64 = 1.0e-4;

/// Two edge vectors with `sin(theta)` below this are collinear, so their
/// cross product defines no plane. Unit: dimensionless (a sine, 1e-3 is
/// about 0.06 degrees). Scale-free, unlike an absolute cross-product floor.
pub const MIN_SIN_THETA: f64 = 1.0e-3;

// f32 rounding

/// Half a unit in the last place of an f32, relative: `2^-24`. Unit:
/// relative (ulps). The worst-case error of rounding one coordinate to f32.
pub const F32_HALF_ULP_REL: f64 = 1.0 / 16_777_216.0;

/// One f32 ULP at magnitude 1, relative: `2^-23` (`f32::EPSILON`). Unit: relative (ulps).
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

// Corners of a finished element that are one corner stored twice (#14824)

/// Two corners this close may be one that two faces rounded differently. Unit: metres.
/// The largest gap measured was 0.7 um.
pub(crate) const ROUNDED_APART_M: f64 = 1e-6;

/// The same where a face was laid flat through corners on the kernel's grid: half a step
/// of it, 7.6 um, along each axis is 13.2 um. Two corners of that grid are at least a
/// whole step apart. Unit: metres.
pub(crate) const GRID_APART_M: f64 = 1.4e-5;

/// How far joining may move a corner, wherever the element lies. Unit: metres (0.1 mm).
pub(crate) const JOINED_MOVE_M: f64 = 1e-4;

/// How far joining may change the volume of an element, however it is worked out. Unit:
/// cubic metres (1 cm3).
pub(crate) const SAME_VOLUME_M3: f64 = 1e-6;

/// The same as a share of that volume; the smaller of the two counts. Unit: relative.
pub(crate) const SAME_VOLUME_REL: f64 = 1e-4;

/// How far from the origin the distance two copies of a corner may have stops growing with
/// the steps of an `f32`. Unit: metres. It is 0.12 mm there: coarse coordinates must not
/// turn real holes into gaps.
pub(crate) const APART_GROWS_UNTIL_M: f64 = 512.0;

/// How many times that distance a corner may move: one that lies between two others can
/// join either. Unit: relative.
pub(crate) const JOINED_MOVE_REACHES: f64 = 2.0;

/// Width of a cell in the search for close corners, in widest distances two copies may
/// have: few corners have to look into the next cell. Unit: relative.
pub(crate) const CELL_REACHES: f64 = 32.0;

/// How close to the border of its cell a corner has to look into the next one: a little
/// more than one such distance. Unit: cells.
pub(crate) const CELL_BORDER: f64 = 0.032;

/// A little more than the square of that distance, so that rounding loses no pair: the
/// exact distance decides later. Unit: relative.
pub(crate) const SQUARED_REACH_MARGIN: f64 = 1.001;

/// By how much a turned or mirrored copy may seem longer than its template, squared. Only
/// rounding makes it so. Unit: relative.
pub(crate) const SAME_SCALE_REL: f64 = 1e-9;
