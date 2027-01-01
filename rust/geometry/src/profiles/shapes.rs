// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod i_section;

use super::outline::rounded_rectangle_outline;
use super::steel_shapes::require_positive;
use super::ProfileProcessor;
use crate::profile::Profile2D;
use crate::{Error, Point2, Result};
use ifc_lite_core::{slot, DecodedEntity};
use std::f64::consts::PI;

impl ProfileProcessor {
    /// Process rectangle profile
    /// IfcRectangleProfileDef: ProfileType, ProfileName, Position, XDim, YDim
    #[inline]
    pub(super) fn process_rectangle(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let x_dim = profile
            .real_at(slot::IfcRectangleProfileDef::X_DIM)
            .ok_or_else(|| Error::geometry("Rectangle missing XDim".to_string()))?;
        let y_dim = profile
            .real_at(slot::IfcRectangleProfileDef::Y_DIM)
            .ok_or_else(|| Error::geometry("Rectangle missing YDim".to_string()))?;

        // Create rectangle centered at origin
        Ok(Profile2D::new(crate::profile::rectangle_ring(
            x_dim, y_dim,
        )))
    }

    /// Process rounded rectangle profile.
    ///
    /// IfcRoundedRectangleProfileDef: ProfileType, ProfileName, Position,
    /// XDim, YDim, RoundingRadius. Inherits from IfcRectangleProfileDef.
    /// Centered at origin; corners are arcs of `radius`, clamped to
    /// `min(XDim, YDim) / 2`. Eight segments per quadrant keeps the
    /// triangulated cap cheap while still reading as round.
    pub(super) fn process_rounded_rectangle(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let x_dim = profile
            .real_at(slot::IfcRoundedRectangleProfileDef::X_DIM)
            .ok_or_else(|| Error::geometry("RoundedRectangle missing XDim".to_string()))?;
        let y_dim = profile
            .real_at(slot::IfcRoundedRectangleProfileDef::Y_DIM)
            .ok_or_else(|| Error::geometry("RoundedRectangle missing YDim".to_string()))?;
        let radius = profile
            .real_at(slot::IfcRoundedRectangleProfileDef::ROUNDING_RADIUS)
            .ok_or_else(|| Error::geometry("RoundedRectangle missing RoundingRadius".to_string()))?;

        let half_x = x_dim / 2.0;
        let half_y = y_dim / 2.0;
        let r = radius.max(0.0).min(half_x).min(half_y);
        if r < 1.0e-9 {
            return self.process_rectangle(profile);
        }

        // Reuse the shared rounded-rectangle builder (6 segments/corner at
        // Medium+, coarser below). It also dedupes seam vertices in the
        // degenerate "rounding radius == half-dim" case where the rounded
        // rectangle collapses to a circle and adjacent corner arcs share their
        // tangent point — the inline loop here used to emit duplicate points.
        Ok(Profile2D::new(rounded_rectangle_outline(
            half_x,
            half_y,
            r,
            /*ccw=*/ true,
            self.quality(),
        )))
    }

    /// Process circle profile
    /// IfcCircleProfileDef: ProfileType, ProfileName, Position, Radius
    #[inline]
    pub(super) fn process_circle(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let radius = profile
            .real_at(slot::IfcCircleProfileDef::RADIUS)
            .ok_or_else(|| Error::geometry("Circle missing Radius".to_string()))?;

        Ok(Self::circle_disk(radius, self.quality()))
    }

    /// The same stored rim must fit a circular extrusion and a CSG primitive (#16095).
    pub(crate) fn circle_disk(radius: f64, quality: crate::TessellationQuality) -> Profile2D {
        let segments = quality.circle_profile_segments(36);
        let mut points = Vec::with_capacity(segments);

        for i in 0..segments {
            let angle = (i as f64) * 2.0 * PI / (segments as f64);
            let x = radius * angle.cos();
            let y = radius * angle.sin();
            points.push(Point2::new(x, y));
        }

        Profile2D::new(points)
    }

    /// Process ellipse profile
    /// IfcEllipseProfileDef: ProfileType, ProfileName, Position, SemiAxis1, SemiAxis2
    pub(super) fn process_ellipse(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let semi_x = profile
            .real_at(slot::IfcEllipseProfileDef::SEMI_AXIS1)
            .ok_or_else(|| Error::geometry("Ellipse missing SemiAxis1".to_string()))?;
        let semi_y = profile
            .real_at(slot::IfcEllipseProfileDef::SEMI_AXIS2)
            .ok_or_else(|| Error::geometry("Ellipse missing SemiAxis2".to_string()))?;
        require_positive(semi_x, "Ellipse SemiAxis1")?;
        require_positive(semi_y, "Ellipse SemiAxis2")?;

        // Sampled like a circle, so equal semi axes give the circle's outline.
        let segments = self.quality().circle_profile_segments(36);
        let points = (0..segments)
            .map(|i| {
                let angle = (i as f64) * 2.0 * PI / (segments as f64);
                Point2::new(semi_x * angle.cos(), semi_y * angle.sin())
            })
            .collect();
        Ok(Profile2D::new(points))
    }

    /// Process trapezium profile
    /// IfcTrapeziumProfileDef: ProfileType, ProfileName, Position, BottomXDim, TopXDim, YDim, TopXOffset
    ///
    /// `TopXOffset` runs from the start of the bottom edge to the start of the
    /// top edge and may be negative. The caller centres the bounding box, which
    /// is the origin the schema names, not the middle of the bottom edge.
    pub(super) fn process_trapezium(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let bottom = profile
            .real_at(slot::IfcTrapeziumProfileDef::BOTTOM_X_DIM)
            .ok_or_else(|| Error::geometry("Trapezium missing BottomXDim".to_string()))?;
        let top = profile
            .real_at(slot::IfcTrapeziumProfileDef::TOP_X_DIM)
            .ok_or_else(|| Error::geometry("Trapezium missing TopXDim".to_string()))?;
        let height = profile
            .real_at(slot::IfcTrapeziumProfileDef::Y_DIM)
            .ok_or_else(|| Error::geometry("Trapezium missing YDim".to_string()))?;
        let offset = profile
            .real_at(slot::IfcTrapeziumProfileDef::TOP_X_OFFSET)
            .ok_or_else(|| Error::geometry("Trapezium missing TopXOffset".to_string()))?;
        require_positive(bottom, "Trapezium BottomXDim")?;
        require_positive(top, "Trapezium TopXDim")?;
        require_positive(height, "Trapezium YDim")?;
        if !offset.is_finite() {
            return Err(Error::geometry(format!(
                "Trapezium TopXOffset must be a finite length, got {offset}"
            )));
        }

        Ok(Profile2D::new(vec![
            Point2::new(0.0, 0.0),
            Point2::new(bottom, 0.0),
            Point2::new(offset + top, height),
            Point2::new(offset, height),
        ]))
    }

    /// Process circle hollow profile (tube/pipe)
    /// IfcCircleHollowProfileDef: ProfileType, ProfileName, Position, Radius, WallThickness
    pub(super) fn process_circle_hollow(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let radius = profile
            .real_at(slot::IfcCircleHollowProfileDef::RADIUS)
            .ok_or_else(|| Error::geometry("CircleHollow missing Radius".to_string()))?;
        let wall_thickness = profile
            .real_at(slot::IfcCircleHollowProfileDef::WALL_THICKNESS)
            .ok_or_else(|| Error::geometry("CircleHollow missing WallThickness".to_string()))?;

        // Validate wall thickness (parity with RectangleHollow). A wall >= radius
        // yields a zero/negative inner radius: the inner ring collapses to the
        // centre or mirrors through the origin, leaving a self-intersecting hole.
        if wall_thickness >= radius {
            return Err(Error::geometry(format!(
                "CircleHollow WallThickness {} exceeds Radius {}",
                wall_thickness, radius
            )));
        }

        let inner_radius = radius - wall_thickness;
        let segments = self.quality().circle_profile_segments(36);

        // Outer circle
        let mut outer_points = Vec::with_capacity(segments);
        for i in 0..segments {
            let angle = (i as f64) * 2.0 * PI / (segments as f64);
            outer_points.push(Point2::new(radius * angle.cos(), radius * angle.sin()));
        }

        // Inner circle (reversed for hole)
        let mut inner_points = Vec::with_capacity(segments);
        for i in (0..segments).rev() {
            let angle = (i as f64) * 2.0 * PI / (segments as f64);
            inner_points.push(Point2::new(
                inner_radius * angle.cos(),
                inner_radius * angle.sin(),
            ));
        }

        let mut result = Profile2D::new(outer_points);
        result.add_hole(inner_points);
        Ok(result)
    }

    /// Process rectangle hollow profile (rectangular tube)
    /// IfcRectangleHollowProfileDef: ProfileType, ProfileName, Position, XDim, YDim, WallThickness, InnerFilletRadius, OuterFilletRadius
    ///
    /// Both fillet radii are optional in the schema. When set, they replace the
    /// sharp 90° corners with quarter-circle arcs:
    ///
    /// * `OuterFilletRadius = R_o` rounds each outer corner with radius R_o.
    /// * `InnerFilletRadius = R_i` rounds the corresponding inner corner. When
    ///   `R_i == min(inner_half_x, inner_half_y)` the four inner arcs meet and
    ///   the inner hole degenerates to a circle (issue #854 — RHS with a thin
    ///   wall and circular bore, common for HVAC diffusers).
    ///
    /// The standard requires `R_o >= R_i + WallThickness` for a uniform-thickness
    /// shell, but BIM authoring tools sometimes violate that; we tessellate
    /// whatever radii were authored and let the renderer show the result.
    pub(super) fn process_rectangle_hollow(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        let x_dim = profile
            .real_at(slot::IfcRectangleHollowProfileDef::X_DIM)
            .ok_or_else(|| Error::geometry("RectangleHollow missing XDim".to_string()))?;
        let y_dim = profile
            .real_at(slot::IfcRectangleHollowProfileDef::Y_DIM)
            .ok_or_else(|| Error::geometry("RectangleHollow missing YDim".to_string()))?;
        let wall_thickness = profile
            .real_at(slot::IfcRectangleHollowProfileDef::WALL_THICKNESS)
            .ok_or_else(|| Error::geometry("RectangleHollow missing WallThickness".to_string()))?;

        let half_x = x_dim / 2.0;
        let half_y = y_dim / 2.0;

        // Validate wall thickness
        if wall_thickness >= half_x || wall_thickness >= half_y {
            return Err(Error::geometry(format!(
                "RectangleHollow WallThickness {} exceeds half dimensions ({}, {})",
                wall_thickness, half_x, half_y
            )));
        }

        let inner_half_x = half_x - wall_thickness;
        let inner_half_y = half_y - wall_thickness;

        // Missing or negligible fillet radii give sharp corners. Clamp each
        // radius to its ring's half-extent so an oversized fillet doesn't
        // fold the polygon inside-out.
        let inner_fillet = profile
            .real_at(slot::IfcRectangleHollowProfileDef::INNER_FILLET_RADIUS)
            .unwrap_or(0.0)
            .max(0.0)
            .min(inner_half_x)
            .min(inner_half_y);
        let outer_fillet = profile
            .real_at(slot::IfcRectangleHollowProfileDef::OUTER_FILLET_RADIUS)
            .unwrap_or(0.0)
            .max(0.0)
            .min(half_x)
            .min(half_y);

        let q = self.quality();
        let outer_points =
            rounded_rectangle_outline(half_x, half_y, outer_fillet, /*ccw=*/ true, q);
        let inner_points =
            rounded_rectangle_outline(inner_half_x, inner_half_y, inner_fillet, /*ccw=*/ false, q);

        let mut result = Profile2D::new(outer_points);
        result.add_hole(inner_points);
        Ok(result)
    }
}
