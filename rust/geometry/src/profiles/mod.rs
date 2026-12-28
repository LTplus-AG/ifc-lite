// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Dynamic profile processing for parametric, arbitrary, and composite profiles.

use crate::profile::Profile2D;
use crate::tessellation::TessellationQuality;
use crate::{Error, Point2, Point3, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType, ProfileCategory};
use std::cell::Cell;

pub(crate) mod asymmetric_i;
mod curve_walk;
mod curves_2d;
pub(crate) use curves_2d::indexed_segment;
mod curves_3d;
pub(crate) mod directrix;
pub(crate) mod indexed_3d;
mod outline;
mod placement;
mod regions;
pub(crate) use regions::{check_sweep_vertices, is_walk_refusal, region_points, sweeps_new_rings};
mod shapes;
mod simplify;
mod steel_shapes;
#[cfg(test)]
mod tests;

use simplify::{mirror_profile_about_y_axis, simplify_smooth_curve_polyline};

/// Prevents stack overflow from deeply nested CompositeCurve → TrimmedCurve → CompositeCurve chains.
/// Longest nested-curve chain the profile samplers will follow.
///
/// This bounds ONE PATH's length and says nothing about the NUMBER of paths,
/// which is why it is not sufficient on its own. A composite curve with two
/// segments per level, each resolving successfully, doubles the work per level:
/// measured at 2^levels points (levels=20 gave 1,048,577 points in 473ms), so
/// at this cap alone a file reaches 2^50. Nothing errors on that input, so the
/// `?` propagation in the loops below never fires. [`MAX_CURVE_NODES`] is what
/// actually bounds the traversal.
pub(crate) const MAX_CURVE_DEPTH: u32 = 50;

/// Total nested curve visits allowed per entry call.
///
/// `MAX_CURVE_DEPTH` bounds depth; this bounds BREADTH, and a file-driven
/// traversal needs both. An acyclic composite-curve DAG -- every branch valid,
/// nothing cyclic, nothing failing -- costs `O(2^depth)` under a depth cap
/// alone, in time and in the `Vec<Point3>` it materialises.
///
/// 100k visits is far above any real profile (a detailed composite curve runs
/// to hundreds of segments) and far below the point where the work is
/// noticeable. Exhausting it is reported as an error rather than truncating
/// silently: a short polyline returned as if complete is a wrong profile, and
/// the router dropping the element is the honest outcome.
const MAX_CURVE_NODES: u32 = 100_000;

/// One bound of an `IfcTrimmingSelect` on a trimmed conic. A `Parameter` is an
/// angle in the project's PLANEANGLEUNIT; a `Cartesian` point is resolved to an
/// angle against the conic's own placement and radii once those are known.
#[derive(Debug, Clone, Copy)]
enum TrimSelect {
    Parameter(f64),
    Cartesian(Point2<f64>),
}

/// Maximum recursion depth for nested profile definitions (DerivedProfile → parent → parent...).
/// Prevents stack overflow in WASM from Revit exports with deep profile nesting.
const MAX_PROFILE_DEPTH: u32 = 16;

/// Profile processor - processes IFC profiles into 2D contours
pub struct ProfileProcessor {
    schema: IfcSchema,
    /// Tessellation detail for the in-flight `process`/`get_curve_points` call.
    /// Set at those entry points and read by the curve/arc tessellators below,
    /// avoiding a `quality` parameter on every internal curve method. Single
    /// router instance is single-threaded (the router holds `RefCell` caches),
    /// so a `Cell` is sufficient. Defaults to [`TessellationQuality::Medium`].
    active_quality: Cell<TessellationQuality>,
    /// Remaining curve visits for the in-flight entry call. Reset wherever
    /// `active_quality` is, and decremented on every nested curve. See
    /// [`MAX_CURVE_NODES`].
    curve_budget: Cell<u32>,
    /// Composite areas and their ring points left for the in-flight solid.
    /// See [`ProfileProcessor::arm_solid_budget`].
    region_budget: regions::WorkBudget,
    point_budget: regions::WorkBudget,
}

impl ProfileProcessor {
    /// Create new profile processor
    pub fn new(schema: IfcSchema) -> Self {
        Self {
            schema,
            active_quality: Cell::new(TessellationQuality::Medium),
            curve_budget: Cell::new(MAX_CURVE_NODES),
            region_budget: regions::WorkBudget::new(regions::MAX_PROFILE_REGIONS),
            point_budget: regions::WorkBudget::new(regions::MAX_PROFILE_POINTS),
        }
    }

    /// Tessellation detail selected for the current call.
    #[inline]
    fn quality(&self) -> TessellationQuality {
        self.active_quality.get()
    }

    /// Charge nested-curve visits against the entry call's budget: one per
    /// curve, and a B-spline's sampling work on top.
    ///
    /// `MAX_CURVE_DEPTH` bounds one path; this bounds the whole traversal. An
    /// acyclic composite-curve DAG fans out `2^depth` with nothing cyclic and
    /// nothing failing, so neither a cycle guard nor the `?` propagation in the
    /// segment loops can see it.
    fn spend_curve_nodes(&self, visits: u32) -> Result<()> {
        match self.curve_budget.get().checked_sub(visits) {
            Some(left) => {
                self.curve_budget.set(left);
                Ok(())
            }
            None => Err(Error::geometry(format!(
                "Curve traversal exceeded {MAX_CURVE_NODES} nested curves"
            ))),
        }
    }

    /// Set the tessellation detail for subsequent curve sampling.
    ///
    /// [`process`](Self::process) and [`get_curve_points`](Self::get_curve_points)
    /// set this themselves; call it explicitly before the lower-level samplers
    /// (`get_composite_curve_points_trimmed`, `get_polyline_points_trimmed`)
    /// that don't take a `quality` argument.
    #[inline]
    pub fn set_tessellation_quality(&self, quality: TessellationQuality) {
        self.active_quality.set(quality);
        self.curve_budget.set(MAX_CURVE_NODES);
    }

    /// Process any IFC profile definition at the given tessellation `quality`.
    ///
    /// Profile-plane tessellation (the 2D outline that becomes an extruded cap
    /// or an opening cutter) never gets *finer* above `Medium` — denser opening
    /// circles only multiply the earcut cap-bridge slivers that show up as scar
    /// lines on plates with bolt holes (issue #976). Below `Medium` they do get
    /// *coarser*: circular profiles via
    /// [`TessellationQuality::circle_profile_segments`], and profile arcs/fillets
    /// (rounded rectangles, steel-section root fillets, trimmed conics,
    /// indexed-polycurve arcs) via [`TessellationQuality::profile_arc_segments`].
    /// The quality knob drives the *curved 3D surfaces* instead — swept paths (via
    /// [`get_curve_points`](Self::get_curve_points)), cylinders, surfaces of
    /// revolution, NURBS, and brep edges — where faceting is actually visible.
    #[inline]
    pub fn process(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
    ) -> Result<Profile2D> {
        self.set_tessellation_quality(quality);
        self.arm_solid_budget();
        self.process_with_depth(profile, decoder, 0)
    }

    /// Process profile with depth tracking to prevent stack overflow from nested profiles.
    fn process_with_depth(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Profile2D> {
        if depth > MAX_PROFILE_DEPTH {
            return Err(regions::profile_depth_error(profile, depth));
        }
        match profile.ifc_type {
            IfcType::IfcDerivedProfileDef | IfcType::IfcMirroredProfileDef => {
                self.process_derived_with_depth(profile, decoder, depth)
            }
            _ => match self.schema.profile_category(&profile.ifc_type) {
                Some(ProfileCategory::Parametric) => self.process_parametric(profile, decoder),
                Some(ProfileCategory::Arbitrary) => self.process_arbitrary(profile, decoder),
                // One Profile2D cannot hold several disjoint areas: an outline.
                Some(ProfileCategory::Composite) => Ok(regions::flatten_regions(
                    self.regions_with_depth(profile, decoder, depth, false)?,
                )),
                _ => Err(Error::geometry(format!(
                    "Unsupported profile type: {}",
                    profile.ifc_type
                ))),
            },
        }
    }

    /// Process parametric profiles (rectangle, circle, I-shape, etc.)
    #[inline]
    fn process_parametric(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        // First create the base profile shape
        let mut base_profile = match profile.ifc_type {
            IfcType::IfcRectangleProfileDef => self.process_rectangle(profile),
            IfcType::IfcRoundedRectangleProfileDef => self.process_rounded_rectangle(profile),
            IfcType::IfcCircleProfileDef => self.process_circle(profile),
            IfcType::IfcCircleHollowProfileDef => self.process_circle_hollow(profile),
            IfcType::IfcRectangleHollowProfileDef => self.process_rectangle_hollow(profile),
            IfcType::IfcIShapeProfileDef => self.process_i_shape(profile),
            IfcType::IfcAsymmetricIShapeProfileDef => {
                self.process_asymmetric_i_shape(profile, decoder)
            }
            IfcType::IfcLShapeProfileDef => self.process_l_shape(profile),
            IfcType::IfcUShapeProfileDef => self.process_u_shape(profile),
            IfcType::IfcTShapeProfileDef => self.process_t_shape(profile),
            IfcType::IfcCShapeProfileDef => self.process_c_shape(profile),
            IfcType::IfcZShapeProfileDef => self.process_z_shape(profile),
            _ => Err(Error::geometry(format!(
                "Unsupported parametric profile: {}",
                profile.ifc_type
            ))),
        }?;

        // Parameterised profiles are defined centred on their bounding box (the
        // Position placement below is relative to that origin), yet several
        // builders (L/U/T/C) emit from a corner, and T/Z listed their points
        // clockwise: centre and pin the outer loop's CCW contract here, once.
        base_profile.center_on_bbox();
        base_profile.make_outer_ccw();

        // Apply Profile Position transform (attribute 2: IfcAxis2Placement2D)
        if let Some(pos_attr) = profile.attr(slot::IfcParameterizedProfileDef::POSITION) {
            if !pos_attr.is_null() {
                if let Some(pos_entity) = decoder.resolve_ref(pos_attr)? {
                    if pos_entity.ifc_type == IfcType::IfcAxis2Placement2D {
                        self.apply_profile_position(&mut base_profile, &pos_entity, decoder)?;
                    }
                }
            }
        }

        Ok(base_profile)
    }

    /// Process IfcDerivedProfileDef / IfcMirroredProfileDef.
    ///
    /// `IfcMirroredProfileDef` is a subtype that **always** writes `$` for
    /// the Operator attribute — the mirror is implicit about the parent
    /// profile's local Y-axis (x → −x) per IFC4. We therefore short-circuit
    /// on the subtype and only require Operator on the bare
    /// `IfcDerivedProfileDef` form.
    fn process_derived_with_depth(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
        depth: u32,
    ) -> Result<Profile2D> {
        let parent_profile = regions::derived_parent(profile, decoder)?;
        let mut result = self.process_with_depth(&parent_profile, decoder, depth + 1)?;
        self.apply_derived_operator(profile, decoder, &mut result)?;
        Ok(result)
    }

    /// Map one processed parent region through the derived `profile`: the
    /// implicit mirror of an `IfcMirroredProfileDef`, or the `Operator` of an
    /// `IfcDerivedProfileDef`.
    fn apply_derived_operator(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
        region: &mut Profile2D,
    ) -> Result<()> {
        if profile.ifc_type == IfcType::IfcMirroredProfileDef {
            mirror_profile_about_y_axis(region);
            return Ok(());
        }

        // IfcDerivedProfileDef. Operator is required per the spec but some
        // authoring tools omit it when the derived profile happens to equal
        // its parent; treat null as the identity transform rather than
        // erroring (the parent already came back fully processed).
        let Some(operator_attr) = profile.attr(slot::IfcDerivedProfileDef::OPERATOR) else {
            return Ok(());
        };
        if operator_attr.is_null() {
            return Ok(());
        }
        let Some(operator) = decoder.resolve_ref(operator_attr)? else {
            return Ok(());
        };
        self.apply_cartesian_transformation_operator_2d(region, &operator, decoder)
    }

    /// Process arbitrary closed profile (polyline-based)
    /// IfcArbitraryClosedProfileDef: ProfileType, ProfileName, OuterCurve
    /// IfcArbitraryProfileDefWithVoids: ProfileType, ProfileName, OuterCurve, InnerCurves
    fn process_arbitrary(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        // Get outer curve (attribute 2)
        let curve_attr = profile
            .attr(slot::IfcArbitraryClosedProfileDef::OUTER_CURVE)
            .ok_or_else(|| Error::geometry("Arbitrary profile missing OuterCurve".to_string()))?;

        let curve = decoder
            .resolve_ref(curve_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve OuterCurve".to_string()))?;

        // Process outer curve
        let raw_outer = self.process_curve(&curve, decoder)?;
        // Issue #635 — downsample over-tessellated smooth curves so round/
        // curved openings produce compact extrusions (a big perf win on the
        // exact kernel; historically also the deleted BSP polygon budget).
        let outer_points = simplify_smooth_curve_polyline(&raw_outer, decoder.length_unit_scale());
        let mut result = Profile2D::new(outer_points);

        // Check if this is IfcArbitraryProfileDefWithVoids (has inner curves)
        if profile.ifc_type == IfcType::IfcArbitraryProfileDefWithVoids {
            // Get inner curves list (attribute 3)
            if let Some(inner_curves_attr) =
                profile.attr(slot::IfcArbitraryProfileDefWithVoids::INNER_CURVES)
            {
                let inner_curves = decoder.resolve_ref_list(inner_curves_attr)?;
                for inner_curve in inner_curves {
                    let raw_hole = self.process_curve(&inner_curve, decoder)?;
                    let hole_points =
                        simplify_smooth_curve_polyline(&raw_hole, decoder.length_unit_scale());
                    result.add_hole(hole_points);
                }
            }
        }

        Ok(result)
    }

    /// Process an area profile's curve into 2D points; it may hold B-spline
    /// segments (#14115).
    #[inline]
    fn process_curve(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        self.process_curve_with_depth(curve, decoder, 0, true)
    }

    /// Get 3D points from a curve (for swept disk solid, etc.) at the given
    /// tessellation `quality`.
    #[inline]
    pub fn get_curve_points(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
    ) -> Result<Vec<Point3<f64>>> {
        self.set_tessellation_quality(quality);
        let _budget = crate::curve_segment::budget::scope();
        self.get_curve_points_with_depth(curve, decoder, 0)
    }
}

/// Resolve an `IfcAxis2Placement2D` or `IfcAxis2Placement3D` into its
/// origin point AND local X-axis (RefDirection) as a unit vector. Used to
/// extrapolate the last `IfcCurveSegment`'s terminal point:
/// `origin + x_axis * SegmentLength` is exact for straight segments and a
/// tangent approximation for arcs / clothoids — both strictly better than
/// dropping the terminal sample entirely, which caused
/// `sample_polyline_at_distance` to clamp any product whose
/// `DistanceAlong` fell inside the final segment to its start station.
///
/// IFC4x3 attribute layout:
///   IfcAxis2Placement2D: 0 Location, 1 RefDirection
///   IfcAxis2Placement3D: 0 Location, 1 Axis (local Z), 2 RefDirection (local X)
///
/// Returns `(origin, x_axis)`: column 3 and column 0 of the canonical frame
/// ([`crate::placement::Axis2Placement`]), so `x_axis` is the RefDirection
/// (+X when absent or zero-length, the EXPRESS default) projected onto the
/// plane perpendicular to Axis. Unreadable frames and types other than
/// `IfcAxis2Placement2D` or `IfcAxis2Placement3D` refuse the composite curve
/// and are counted by the canonical reader instead of skipped (PROC-1, GEOM-2).
fn axis2_placement_location_and_x_axis_3d(
    placement: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<(Point3<f64>, nalgebra::Vector3<f64>)> {
    let m = crate::placement::Axis2Placement::read(placement, decoder)?.matrix();
    Ok((
        Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)]),
        nalgebra::Vector3::new(m[(0, 0)], m[(1, 0)], m[(2, 0)]),
    ))
}

#[cfg(test)]
#[path = "curve_fanout_tests.rs"]
mod curve_fanout_tests;

#[cfg(test)]
#[path = "leaf_reader_tests.rs"]
mod leaf_reader_tests;
