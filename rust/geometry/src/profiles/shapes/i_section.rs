// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Symmetric and asymmetric I-section outlines.

use crate::profile::Profile2D;
use crate::profiles::{outline::fillet_outline, ProfileProcessor};
use crate::{Error, Point2, Result};
use crate::profiles::asymmetric_i::AsymmetricI;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

impl ProfileProcessor {
    /// Process I-shape profile (simplified - basic I-beam)
    /// IfcIShapeProfileDef: ProfileType, ProfileName, Position, OverallWidth, OverallDepth, WebThickness, FlangeThickness, ...
    pub(in crate::profiles) fn process_i_shape(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        // Get dimensions
        let overall_width = profile
            .real_at(slot::IfcIShapeProfileDef::OVERALL_WIDTH)
            .ok_or_else(|| Error::geometry("I-Shape missing OverallWidth".to_string()))?;
        let overall_depth = profile
            .real_at(slot::IfcIShapeProfileDef::OVERALL_DEPTH)
            .ok_or_else(|| Error::geometry("I-Shape missing OverallDepth".to_string()))?;
        let web_thickness = profile
            .real_at(slot::IfcIShapeProfileDef::WEB_THICKNESS)
            .ok_or_else(|| Error::geometry("I-Shape missing WebThickness".to_string()))?;
        let flange_thickness = profile
            .real_at(slot::IfcIShapeProfileDef::FLANGE_THICKNESS)
            .ok_or_else(|| Error::geometry("I-Shape missing FlangeThickness".to_string()))?;

        // FilletRadius adds material at the four concave web↔flange junctions.
        // FlangeEdgeRadius and FlangeSlope are ignored.
        // Below Medium the radius collapses to 0 and the section stays at its
        // 12 sharp corners (issue #1809).
        let fillet = self.quality().profile_fillet_radius(
            profile
                .real_at(slot::IfcIShapeProfileDef::FILLET_RADIUS)
                .unwrap_or(0.0)
                .clamp(0.0, ((overall_depth - 2.0 * flange_thickness) * 0.5)
                    .min((overall_width - web_thickness) * 0.5)
                    .max(0.0)),
        );

        let half_width = overall_width / 2.0;
        let half_depth = overall_depth / 2.0;
        let half_web = web_thickness / 2.0;
        let ftf_bot = -half_depth + flange_thickness;
        let ftf_top = half_depth - flange_thickness;

        // Sharp outline (counter-clockwise from bottom-left). Indices 3, 4, 9,
        // 10 are the web↔flange junctions that take the fillet.
        let sharp = [
            Point2::new(-half_width, -half_depth), // 0
            Point2::new(half_width, -half_depth),  // 1
            Point2::new(half_width, ftf_bot),      // 2
            Point2::new(half_web, ftf_bot),        // 3  junction
            Point2::new(half_web, ftf_top),        // 4  junction
            Point2::new(half_width, ftf_top),      // 5
            Point2::new(half_width, half_depth),   // 6
            Point2::new(-half_width, half_depth),  // 7
            Point2::new(-half_width, ftf_top),     // 8
            Point2::new(-half_web, ftf_top),       // 9  junction
            Point2::new(-half_web, ftf_bot),       // 10 junction
            Point2::new(-half_width, ftf_bot),     // 11
        ];
        // Root-fillet segments per corner: 6 at Medium+, coarser below.
        let seg = self.quality().profile_arc_segments(6, 2);
        // Indices 3, 4, 9, 10 are the four web↔flange junctions.
        let radii = [(3, fillet), (4, fillet), (9, fillet), (10, fillet)];
        Ok(Profile2D::new(fillet_outline(&sharp, &radii, seg)))
    }

    /// Process asymmetric I-shape profile.
    ///
    /// The bridge fixture in #828 uses independent flange widths. The origin
    /// sits at the centre of the bounding rectangle, as for a symmetric I.
    /// As for symmetric I sections, root fillets follow tessellation quality.
    pub(in crate::profiles) fn process_asymmetric_i_shape(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        let AsymmetricI {
            bottom_width, top_width, overall_depth, web_thickness,
            bottom_flange_thickness, top_flange_thickness, bottom_radius, top_radius,
        } = AsymmetricI::read(profile, decoder).inspect_err(|_| {
            let _counted = decoder.refuse_malformed(profile.id);
        })?;

        let half_depth = overall_depth * 0.5;
        let half_web = web_thickness * 0.5;
        let half_bottom = bottom_width * 0.5;
        let half_top = top_width * 0.5;

        // Twelve-point CCW outline starting at the bottom-flange's
        // bottom-left corner. Identical topology to `process_i_shape` but
        // with two independent flange widths. The point at `(_, -half_depth
        // + bottom_flange_thickness)` is intentionally placed at the
        // bottom-flange edge (`±half_bottom`) — *not* at the overall width
        // — so a wider bottom flange protrudes correctly.
        let points = vec![
            Point2::new(-half_bottom, -half_depth),
            Point2::new(half_bottom, -half_depth),
            Point2::new(half_bottom, -half_depth + bottom_flange_thickness),
            Point2::new(half_web, -half_depth + bottom_flange_thickness),
            Point2::new(half_web, half_depth - top_flange_thickness),
            Point2::new(half_top, half_depth - top_flange_thickness),
            Point2::new(half_top, half_depth),
            Point2::new(-half_top, half_depth),
            Point2::new(-half_top, half_depth - top_flange_thickness),
            Point2::new(-half_web, half_depth - top_flange_thickness),
            Point2::new(-half_web, -half_depth + bottom_flange_thickness),
            Point2::new(-half_bottom, -half_depth + bottom_flange_thickness),
        ];

        // Limit each root to its own flange overhang. Only reduce the
        // radii along the web if their combined tangents would overlap.
        let radius = |r: f64, half_width: f64| {
            self.quality().profile_fillet_radius(r.clamp(0.0, half_width - half_web))
        };
        let bottom = radius(bottom_radius, half_bottom);
        let top = radius(top_radius, half_top);
        if bottom == 0.0 && top == 0.0 {
            return Ok(Profile2D::new(points));
        }
        // Match the edge length used by round_corner even at the last bit.
        let clear = points[4].y - points[3].y;
        let scale = (clear / (bottom + top)).min(1.0);
        let (bottom, top) = ((bottom * scale).min(clear), (top * scale).min(clear));
        let radii = [(3, bottom), (4, top), (9, top), (10, bottom)];
        Ok(Profile2D::new(fillet_outline(
            &points, &radii, self.quality().profile_arc_segments(6, 2),
        )))
    }
}
