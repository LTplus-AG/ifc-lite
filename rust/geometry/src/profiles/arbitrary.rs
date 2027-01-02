// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Profiles whose outline comes from an authored curve.

use super::simplify::simplify_smooth_curve_polyline;
use super::ProfileProcessor;
use crate::profile::Profile2D;
use crate::{Error, Point2, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

impl ProfileProcessor {
    /// Process an arbitrary profile: a closed outline, or a centre line with a
    /// thickness.
    ///
    /// IfcArbitraryClosedProfileDef: ProfileType, ProfileName, OuterCurve
    /// IfcArbitraryProfileDefWithVoids: ProfileType, ProfileName, OuterCurve, InnerCurves
    /// IfcCenterLineProfileDef: see [`process_center_line`](Self::process_center_line)
    pub(super) fn process_arbitrary(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        if profile.ifc_type == IfcType::IfcCenterLineProfileDef {
            return self.process_center_line(profile, decoder);
        }

        // Get outer curve (attribute 2)
        let curve_attr = profile
            .attr(slot::IfcArbitraryClosedProfileDef::OUTER_CURVE)
            .ok_or_else(|| Error::geometry("Arbitrary profile missing OuterCurve".to_string()))?;

        let curve = decoder
            .resolve_ref(curve_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve OuterCurve".to_string()))?;

        // Process outer curve
        let raw_outer = self.process_curve(&curve, decoder)?;
        let outer_points = self.outline_points(raw_outer, decoder.length_unit_scale());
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
                    result.add_hole(self.outline_points(raw_hole, decoder.length_unit_scale()));
                }
            }
        }

        Ok(result)
    }

    /// The outline to mesh for the sampled curve `raw`.
    ///
    /// The preview levels thin a dense outline by up to 10 mm, because each
    /// corner of a round opening costs the exact kernel time (#635). From
    /// `Medium` on every point stays: thinning there cut round openings
    /// smaller than the file says, into their own window frames (#16016).
    fn outline_points(&self, raw: Vec<Point2<f64>>, length_unit_scale: f64) -> Vec<Point2<f64>> {
        match self.quality() {
            TessellationQuality::Lowest | TessellationQuality::Low => {
                simplify_smooth_curve_polyline(&raw, length_unit_scale)
            }
            TessellationQuality::Medium | TessellationQuality::High | TessellationQuality::Highest => raw,
        }
    }
}
