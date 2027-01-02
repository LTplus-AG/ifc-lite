// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sloped faces of the I, U and T sections, and which sections the GPU outlines
//! can't draw (#16108).

use crate::placement::note_substitution;
use crate::{Point2, TessellationQuality};
use ifc_lite_core::slot::{kind::Real, Slot};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// One flange whose inner face may slope. Distances run along the flange.
pub(super) struct Flange {
    pub thickness: f64,
    /// Rise of the inner face per unit of distance from the toe to the web.
    pub slope: Option<f64>,
    /// Where `thickness` is measured.
    pub nominal: f64,
    pub toe: f64,
    pub web: f64,
}

/// A flange slope as the tangent of its angle, which the file gives in its own
/// angle unit. Omitted means parallel faces. An impossible angle returns
/// `None` so the whole section falls back and reports the substitution once.
pub(crate) fn flange_slope(
    profile: &DecodedEntity,
    slot: Slot<Real>,
    decoder: &mut EntityDecoder,
) -> Option<f64> {
    let Some(value) = profile.attr(slot).filter(|v| !v.is_null()) else {
        return Some(0.0);
    };
    let angle = value.as_float()?;
    if angle == 0.0 {
        return Some(0.0);
    }
    // Check before tan: it would wrap a half turn back to a parallel face.
    let rad = angle * decoder.plane_angle_to_radians();
    (rad.is_finite() && rad.abs() < std::f64::consts::FRAC_PI_2).then(|| rad.tan())
}

/// The thickness of the bottom and the top flange, each `[at its toe, at the web]`.
///
/// Slopes that use up a toe or leave no web between the flanges describe no
/// section. They are counted as refused, and both flanges stay parallel.
pub(super) fn flange_thicknesses(
    flanges: [Flange; 2],
    depth: f64,
    profile: &DecodedEntity,
    decoder: &EntityDecoder,
) -> [[f64; 2]; 2] {
    let parallel = || flanges.each_ref().map(|f| [f.thickness; 2]);
    if flanges.iter().all(|f| f.slope == Some(0.0)) {
        return parallel();
    }
    let refuse = || {
        let _counted = decoder.refuse_malformed(profile.id);
        note_substitution();
        parallel()
    };
    let [b, t] = &flanges;
    let (Some(bottom_slope), Some(top_slope)) = (b.slope, t.slope) else {
        return refuse();
    };
    let thickness = |f: &Flange, slope: f64| {
        [f.toe, f.web].map(|at| f.thickness + (f.nominal - at) * slope)
    };
    let (bottom, top) = (thickness(b, bottom_slope), thickness(t, top_slope));
    // Compare the two inner faces at the same distance from the web. Their
    // separation is linear over the common span, even for opposite tapers.
    let end = b.toe.min(t.toe);
    let gap_at_end = depth - (bottom[0] + (b.toe - end) * bottom_slope)
        - (top[0] + (t.toe - end) * top_slope);
    let fits = [bottom, top].iter().flatten().all(|t| *t > 0.0 && *t < depth)
        && bottom[1] + top[1] < depth
        && gap_at_end > 0.0;
    if fits { [bottom, top] } else { refuse() }
}

/// The right half of a T section with sloped faces, measured from its foot.
pub(super) struct TSection {
    /// Half the web's thickness at its free end.
    pub foot: f64,
    /// Where the faces of the web and the flange meet.
    pub root: Point2<f64>,
    /// Height of the flange's inner face at its edge.
    pub toe: f64,
}

/// The faces of a T section, `slopes` being the tangents for the flange and the
/// web. The schema's figure measures FlangeThickness a quarter of the flange
/// width from the edge and WebThickness at half the Depth; the flange gets
/// thicker towards the web and the web towards the flange. `None` when the
/// slopes use up a face. The IFC2X3 and IFC4 prose swaps the two slope
/// descriptions. Follow the figure and the WebSlope and FlangeSlope names.
pub(super) fn t_section(
    depth: f64,
    half_flange: f64,
    half_web: f64,
    flange_thickness: f64,
    [flange, web]: [Option<f64>; 2],
) -> Option<TSection> {
    let (flange, web) = (flange?, web?);
    // The web and flange must turn inward at the root. At zero the
    // lines are parallel, below zero the root flips or the faces cross.
    let turn = 1.0 - flange * web;
    if turn <= 0.0 {
        return None;
    }
    let inner = depth - flange_thickness;
    let face = |x: f64| inner - (half_flange * 0.5 - x) * flange;
    let half_depth = depth * 0.5;
    // Solves `y = face(x)` and `x = half_web + (y - half_depth) * web`.
    let above = (face(half_web) - half_depth) / turn;
    let x = half_web + above * web;
    let section = TSection {
        foot: half_web - half_depth * web,
        root: Point2::new(x, face(x)),
        toe: face(half_flange),
    };
    let fits = section.foot > 0.0
        && section.toe > 0.0
        && section.toe < depth
        && x > 0.0
        && x < half_flange
        && section.root.y > 0.0
        && section.root.y < depth;
    (fits || (flange == 0.0 && web == 0.0)).then_some(section)
}

/// The GPU outlines have parallel faces, square flange edges on an I and
/// sharp bends on a C. Sections that need more are drawn on the CPU.
#[inline(never)]
pub(crate) fn needs_cpu_outline(
    profile: &DecodedEntity,
    quality: TessellationQuality,
) -> bool {
    let set = |slot: Slot<Real>| {
        profile.attr(slot).is_some_and(|v| !v.is_null() && v.as_float() != Some(0.0))
    };
    let round = quality.profile_fillet_radius(1.0) != 0.0;
    match profile.ifc_type {
        IfcType::IfcIShapeProfileDef => {
            use slot::IfcIShapeProfileDef as Shape;
            set(Shape::FLANGE_SLOPE) || (round && set(Shape::FLANGE_EDGE_RADIUS))
        }
        IfcType::IfcTShapeProfileDef => {
            set(slot::IfcTShapeProfileDef::FLANGE_SLOPE) || set(slot::IfcTShapeProfileDef::WEB_SLOPE)
        }
        IfcType::IfcUShapeProfileDef => set(slot::IfcUShapeProfileDef::FLANGE_SLOPE),
        IfcType::IfcCShapeProfileDef => {
            round && set(slot::IfcCShapeProfileDef::INTERNAL_FILLET_RADIUS)
        }
        _ => false,
    }
}
