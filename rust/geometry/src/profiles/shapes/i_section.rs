// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Symmetric and asymmetric I-section outlines.

use crate::profile::Profile2D;
use crate::profiles::{
    asymmetric_i::AsymmetricI,
    flange::{flange_slope, flange_thicknesses, Flange},
    outline::fillet_outline,
    steel_shapes::required,
    ProfileProcessor,
};
use crate::{Point2, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

impl ProfileProcessor {
    /// Process I-shape profile
    /// IfcIShapeProfileDef: ProfileType, ProfileName, Position, OverallWidth, OverallDepth, WebThickness, FlangeThickness, ...
    pub(in crate::profiles) fn process_i_shape(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        use slot::IfcIShapeProfileDef as Shape;
        let overall_width = required(profile.real_at(Shape::OVERALL_WIDTH), "I-Shape", "OverallWidth")?;
        let overall_depth = required(profile.real_at(Shape::OVERALL_DEPTH), "I-Shape", "OverallDepth")?;
        let web_thickness = required(profile.real_at(Shape::WEB_THICKNESS), "I-Shape", "WebThickness")?;
        let flange_thickness = required(profile.real_at(Shape::FLANGE_THICKNESS), "I-Shape", "FlangeThickness")?;
        let radius = |value: Option<f64>| value.unwrap_or(0.0).max(0.0);
        let fillet = radius(profile.real_at(Shape::FILLET_RADIUS));
        let edge = radius(profile.real_at(Shape::FLANGE_EDGE_RADIUS));
        let slope = flange_slope(profile, Shape::FLANGE_SLOPE, decoder);
        let section = AsymmetricI {
            bottom_width: overall_width, top_width: overall_width, overall_depth, web_thickness,
            bottom_flange_thickness: flange_thickness, top_flange_thickness: flange_thickness,
            bottom_radius: fillet, top_radius: fillet, bottom_edge: edge, top_edge: edge,
            bottom_slope: slope, top_slope: slope,
        };
        Ok(self.i_outline(&section, profile, decoder))
    }

    /// Process asymmetric I-shape profile.
    ///
    /// The bridge fixture in #828 uses independent flange widths. The origin
    /// sits at the centre of the bounding rectangle, as for a symmetric I.
    pub(in crate::profiles) fn process_asymmetric_i_shape(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        let section = AsymmetricI::read(profile, decoder).inspect_err(|_| {
            let _counted = decoder.refuse_malformed(profile.id);
        })?;
        Ok(self.i_outline(&section, profile, decoder))
    }

    /// The outline both I sections share, counter-clockwise from the bottom
    /// left. Neither the schema's text nor its I figures say where the thickness
    /// of a sloped flange is measured. Its T figure writes `b/4`, a quarter of
    /// the flange width from the edge, and so do the tables of rolled I sections
    /// (an IPN 200 comes to its 33.4 cm² only this way).
    ///
    /// Below Medium the radii collapse to 0 and the section keeps its 12 sharp
    /// corners (issue #1809); the slopes stay.
    fn i_outline(
        &self,
        section: &AsymmetricI,
        profile: &DecodedEntity,
        decoder: &EntityDecoder,
    ) -> Profile2D {
        let half_depth = section.overall_depth * 0.5;
        let half_web = section.web_thickness * 0.5;
        let half_bottom = section.bottom_width * 0.5;
        let half_top = section.top_width * 0.5;
        // Distances run from the middle of the web outwards.
        let flange = |thickness, slope, toe: f64| Flange {
            thickness, slope, nominal: toe * 0.5, toe, web: half_web,
        };
        let [[bottom_toe, bottom_web], [top_toe, top_web]] = flange_thicknesses(
            [
                flange(section.bottom_flange_thickness, section.bottom_slope, half_bottom),
                flange(section.top_flange_thickness, section.top_slope, half_top),
            ],
            section.overall_depth,
            profile,
            decoder,
        );
        let sharp = [
            Point2::new(-half_bottom, -half_depth),
            Point2::new(half_bottom, -half_depth),
            Point2::new(half_bottom, -half_depth + bottom_toe),
            Point2::new(half_web, -half_depth + bottom_web),
            Point2::new(half_web, half_depth - top_web),
            Point2::new(half_top, half_depth - top_toe),
            Point2::new(half_top, half_depth),
            Point2::new(-half_top, half_depth),
            Point2::new(-half_top, half_depth - top_toe),
            Point2::new(-half_web, half_depth - top_web),
            Point2::new(-half_web, -half_depth + bottom_web),
            Point2::new(-half_bottom, -half_depth + bottom_toe),
        ];

        // Limit each root to its own flange overhang; `fillet_outline` shares
        // the web and the flange faces between the arcs that meet there.
        let q = self.quality();
        let web_clear = sharp[4].y > sharp[3].y;
        let root = |r: f64, half_width: f64| {
            let overhang = if web_clear { (half_width - half_web).max(0.0) } else { 0.0 };
            q.profile_fillet_radius(r.min(overhang))
        };
        let bottom = root(section.bottom_radius, half_bottom);
        let top = root(section.top_radius, half_top);
        let bottom_edge = q.profile_fillet_radius(section.bottom_edge);
        let top_edge = q.profile_fillet_radius(section.top_edge);
        let radii = [
            (2, bottom_edge), (3, bottom), (4, top), (5, top_edge),
            (8, top_edge), (9, top), (10, bottom), (11, bottom_edge),
        ];
        Profile2D::new(fillet_outline(&sharp, &radii, q.profile_arc_segments(6, 2)))
    }
}
