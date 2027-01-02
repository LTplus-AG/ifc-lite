// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Crane rail profiles, which only IFC2X3 has.
//!
//! Both rails are symmetric about the vertical axis. Head depths are measured
//! down from the top of the rail and base depths up from its underside. The
//! outline starts at the underside; the caller centres its bounding box.

use super::outline::fillet_outline;
use super::steel_shapes::require_positive;
use super::ProfileProcessor;
use crate::profile::Profile2D;
use crate::{Error, Point2, Result};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity};

/// The head and web, which both rails describe the same way.
struct Head {
    /// Overall height of the rail.
    height: f64,
    width: f64,
    /// From the top to where the underside of the head meets the web.
    depth_at_web: f64,
    /// From the top to the lower end of the head's vertical side.
    side_depth: f64,
    web: f64,
    /// Radius of the two top corners; absent means sharp.
    radius: Option<f64>,
}

impl ProfileProcessor {
    /// IfcCraneRailAShapeProfileDef: ProfileType, ProfileName, Position,
    /// OverallHeight, BaseWidth2, Radius, HeadWidth, HeadDepth2, HeadDepth3,
    /// WebThickness, BaseWidth4, BaseDepth1, BaseDepth2, BaseDepth3,
    /// CentreOfGravityInY
    ///
    /// The foot slopes twice: from its toe (`BaseDepth1`) to `BaseDepth3` at
    /// `BaseWidth4`, then to `BaseDepth2` at the web.
    pub(super) fn process_crane_rail_a(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        use slot::IfcCraneRailAShapeProfileDef as Rail;
        let head = Head {
            height: dimension(profile.real_at(Rail::OVERALL_HEIGHT), "OverallHeight")?,
            width: dimension(profile.real_at(Rail::HEAD_WIDTH), "HeadWidth")?,
            depth_at_web: dimension(profile.real_at(Rail::HEAD_DEPTH2), "HeadDepth2")?,
            side_depth: dimension(profile.real_at(Rail::HEAD_DEPTH3), "HeadDepth3")?,
            web: dimension(profile.real_at(Rail::WEB_THICKNESS), "WebThickness")?,
            radius: optional_radius(profile.attr(Rail::RADIUS))?,
        };
        let base_width = dimension(profile.real_at(Rail::BASE_WIDTH2), "BaseWidth2")?;
        let bend_width = dimension(profile.real_at(Rail::BASE_WIDTH4), "BaseWidth4")?;
        let toe_depth = dimension(profile.real_at(Rail::BASE_DEPTH1), "BaseDepth1")?;
        let depth_at_web = dimension(profile.real_at(Rail::BASE_DEPTH2), "BaseDepth2")?;
        let bend_depth = dimension(profile.real_at(Rail::BASE_DEPTH3), "BaseDepth3")?;

        ordered(head.web, bend_width, "WebThickness", "BaseWidth4")?;
        ordered(bend_width, base_width, "BaseWidth4", "BaseWidth2")?;
        ordered(toe_depth, bend_depth, "BaseDepth1", "BaseDepth3")?;
        ordered(bend_depth, depth_at_web, "BaseDepth3", "BaseDepth2")?;

        self.crane_rail(
            &head,
            &[
                (base_width / 2.0, 0.0),
                (base_width / 2.0, toe_depth),
                (bend_width / 2.0, bend_depth),
                (head.web / 2.0, depth_at_web),
            ],
        )
    }

    /// IfcCraneRailFShapeProfileDef: ProfileType, ProfileName, Position,
    /// OverallHeight, HeadWidth, Radius, HeadDepth2, HeadDepth3, WebThickness,
    /// BaseDepth1, BaseDepth2, CentreOfGravityInY
    ///
    /// The foot is as wide as the head.
    pub(super) fn process_crane_rail_f(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        use slot::IfcCraneRailFShapeProfileDef as Rail;
        let head = Head {
            height: dimension(profile.real_at(Rail::OVERALL_HEIGHT), "OverallHeight")?,
            width: dimension(profile.real_at(Rail::HEAD_WIDTH), "HeadWidth")?,
            depth_at_web: dimension(profile.real_at(Rail::HEAD_DEPTH2), "HeadDepth2")?,
            side_depth: dimension(profile.real_at(Rail::HEAD_DEPTH3), "HeadDepth3")?,
            web: dimension(profile.real_at(Rail::WEB_THICKNESS), "WebThickness")?,
            radius: optional_radius(profile.attr(Rail::RADIUS))?,
        };
        let toe_depth = dimension(profile.real_at(Rail::BASE_DEPTH1), "BaseDepth1")?;
        let depth_at_web = dimension(profile.real_at(Rail::BASE_DEPTH2), "BaseDepth2")?;

        ordered(toe_depth, depth_at_web, "BaseDepth1", "BaseDepth2")?;

        self.crane_rail(
            &head,
            &[
                (head.width / 2.0, 0.0),
                (head.width / 2.0, toe_depth),
                (head.web / 2.0, depth_at_web),
            ],
        )
    }

    /// Join `foot`, the right half of the foot from the underside up to the
    /// web, to the head, and mirror the half outline.
    fn crane_rail(&self, head: &Head, foot: &[(f64, f64)]) -> Result<Profile2D> {
        ordered(head.web, head.width, "WebThickness", "HeadWidth")?;
        ordered(head.side_depth, head.depth_at_web, "HeadDepth3", "HeadDepth2")?;
        let foot_top = foot.last().map_or(0.0, |&(_, y)| y);
        let head_bottom = head.height - head.depth_at_web;
        if foot_top >= head_bottom {
            return Err(Error::geometry(format!(
                "Crane rail foot ({foot_top}) and head ({}) leave no web within OverallHeight {}",
                head.depth_at_web, head.height
            )));
        }

        // Place the top of the head at y = 0 so the vertical head sides span
        // `-side_depth..0` exactly instead of `(height - side_depth)..height`,
        // where f64 rounding can leave the edge 1 ULP shorter than `HeadDepth3`
        // and drop a max-radius fillet (e.g. `1.0 - (1.0 - 0.1) < 0.1`).
        let mut half: Vec<(f64, f64)> = foot.iter().map(|&(x, y)| (x, y - head.height)).collect();
        half.extend([
            (head.web / 2.0, -head.depth_at_web),
            (head.width / 2.0, -head.side_depth),
            (head.width / 2.0, 0.0),
        ]);
        // Up the right side, then down the left: counter-clockwise.
        let mirrored = half.iter().rev().map(|&(x, y)| Point2::new(-x, y));
        let outline: Vec<Point2<f64>> =
            half.iter().map(|&(x, y)| Point2::new(x, y)).chain(mirrored).collect();

        let q = self.quality();
        let limit = (head.width / 2.0).min(head.side_depth);
        let radius = head.radius.unwrap_or(0.0);
        ordered(radius, limit, "Radius", "the head's limit of")?;
        let radius = q.profile_fillet_radius(radius);
        let top_corners = [(half.len() - 1, radius), (half.len(), radius)];
        Ok(Profile2D::new(fillet_outline(
            &outline,
            &top_corners,
            q.profile_arc_segments(6, 2),
        )))
    }
}

/// A required crane rail dimension: present, finite and positive.
fn dimension(value: Option<f64>, name: &str) -> Result<f64> {
    let value =
        value.ok_or_else(|| Error::geometry(format!("Crane rail missing {name}")))?;
    require_positive(value, &format!("Crane rail {name}"))?;
    Ok(value)
}

/// The optional `Radius`: absent stays `None`, and one that is given must be a
/// positive length, like every other dimension.
fn optional_radius(value: Option<&AttributeValue>) -> Result<Option<f64>> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let radius = value
        .as_float()
        .ok_or_else(|| Error::geometry("Crane rail Radius is not a number".to_string()))?;
    require_positive(radius, "Crane rail Radius")?;
    Ok(Some(radius))
}

/// Refuse two dimensions whose order would fold the outline over itself. Equal
/// values are fine: they only straighten a slope or drop a step.
fn ordered(small: f64, large: f64, small_name: &str, large_name: &str) -> Result<()> {
    if small <= large {
        Ok(())
    } else {
        Err(Error::geometry(format!(
            "Crane rail {small_name} {small} exceeds {large_name} {large}"
        )))
    }
}
