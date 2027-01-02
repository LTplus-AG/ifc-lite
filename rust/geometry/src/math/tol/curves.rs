// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Curves, profiles, arcs and the faces trimmed by them. Model units unless a
//! constant says otherwise.

/// Two consecutive profile or curve points closer than this (per axis, or in
/// norm) are the same point and the second is dropped. Unit: model units.
pub const POINT_COINCIDENT_EPS: f64 = 1e-9;

/// A radius, segment or span at or below this is zero length. Unit: model units.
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

/// A parameter this close to a polyline vertex of a swept surface's curve is at the vertex, so
/// an edge ending there does not cross it. Unit: polyline parameter (one per segment).
pub(crate) const SURFACE_CREASE_EPS: f64 = 1e-9;

/// Assign boundary samples to a rim within this fraction of the cylinder height
/// or the separation between revolved profile ends. This absorbs projection error.
/// Unit: relative.
pub(crate) const ANALYTIC_RIM_REL: f64 = 1e-6;
/// How far rounding moves a corner of a plane face, as a part of its largest
/// coordinate: eight steps, for a placement and a point on a curve.
/// Unit: relative.
pub(crate) const PLANE_CORNER_REL: f64 = 8.0 * f64::EPSILON;

/// Below this fraction of the cylinder radius, an axial point has no reliable angle.
/// Unit: relative.
pub(crate) const CYLINDER_AXIS_REL: f64 = 1e-12;

/// A round face takes the points of its edges only if each is this near its cylinder.
/// The curves of the handles in #14983 are up to 0.0233 mm beside theirs, and a face may
/// go no further with one. Unit: metres.
pub(crate) const EDGE_OFF_CYLINDER_M: f64 = 2.5e-5;

/// A round face with the points of its edges may be this much further off its cylinder
/// than it was before, as it is stored, and no more than those points are off it
/// themselves and one step of the stored numbers. That is most in the files of #14983.
/// Unit: metres.
pub(crate) const CYLINDER_GROWTH_M: f64 = 2.4e-5;

/// Of two faces, one of them drawn anew by a repair, a corner keeps this far off the other
/// face, and a side off a side, but for what they share. It holds in the solid's own size:
/// a mapped item that shrinks the solid shrinks the distance too. In full size two points
/// come at most 0.215 mm nearer where the solid is stored again, in steps of 0.061 mm up to
/// 1,024 m from zero. Only for a mapped item on a turned site it can be 0.364 mm. Unit:
/// metres.
pub(crate) const FACES_APART_M: f64 = 2.5e-4;

/// Two sides have to be this much further apart than [`FACES_APART_M`], as a part of it.
/// For sides of 30 m that run nearly along each other, the distance can come out 0.00001 mm
/// too long, which is less than half of it. Unit: relative.
pub(crate) const SIDES_APART_REL: f64 = 1e-4;

/// A solid is built once more only this near the zero of its own numbers, where their
/// steps are under 0.001 mm. In the files of #14983 it is at most 4.7 m. Unit: metres.
pub(crate) const REPAIR_FROM_ZERO_M: f64 = 10.0;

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

/// Historical trim cutoff in parameter units. Any positive span can contain a bend.
pub const TRIM_SPAN_MIN: f64 = 1e-12;

/// Stop point inversion when its whole control box is this fraction of the curve size.
pub(crate) const TRIM_SEARCH_REL: f64 = 1e-9;

/// Surface end margin in parameter units, scaled by domains shorter than one.
pub const PARAM_END_MARGIN: f64 = 1e-6;

/// A B-spline surface basis value or weight sum below this is zero. No unit.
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

/// Recognize rounded degree and gon factors such as 1.745E-2. Unit: relative.
pub(crate) const PLANE_ANGLE_SCALE_REL: f64 = 1e-3;

/// Allow six significant digits in an authored angle. Unit: fraction of a turn.
pub(crate) const FULL_TURN_REL: f64 = 1e-6;

/// Trim limits at a full turn or just beyond a pole use the same budget in radians.
pub(crate) const SURFACE_ANGLE_LIMIT_EPS: f64 = std::f64::consts::TAU * FULL_TURN_REL;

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

/// Tie margin comparing swept-disk miter-crowding ratios before and after
/// dropping a station. Unit: dimensionless ratio (avoids FP tie churn).
pub(crate) const SWEPT_CROWD_TIE_EPS: f64 = 1.0e-9;
