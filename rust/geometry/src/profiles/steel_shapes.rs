// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parametric hot-rolled steel section profiles (L / U / T / C / Z). Split out of
//! `shapes.rs` to keep both files under the module-size ratchet.

use super::flange::{flange_slope, flange_thicknesses, t_section, Flange, TSection};
use super::outline::{fillet_outline, push_arc};
use super::ProfileProcessor;
use crate::placement::note_substitution;
use crate::profile::Profile2D;
use crate::{Error, Point2, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// Reject a non-finite or non-positive required profile dimension
/// (`IfcPositiveLengthMeasure`). A negative value both makes a fillet-radius
/// `clamp` bound negative (panicking `f64::clamp`) and yields mirrored/garbage
/// geometry, so returning `Err` skips the one element, mirroring the existing
/// missing-attribute errors. The finite check is what rejects `NaN` (`NaN <= 0.0`
/// is `false`).
pub(super) fn require_positive(value: f64, what: &str) -> Result<()> {
    if value.is_finite() && value > 0.0 {
        Ok(())
    } else {
        Err(Error::geometry(format!(
            "{what} must be a positive length, got {value}"
        )))
    }
}

/// A required profile dimension, which must be there.
pub(super) fn required(value: Option<f64>, shape: &str, name: &str) -> Result<f64> {
    value.ok_or_else(|| Error::geometry_fmt(format_args!("{shape} missing {name}")))
}

/// A required profile dimension that [`require_positive`] accepts.
fn dimension(value: Option<f64>, shape: &str, name: &str) -> Result<f64> {
    let value = required(value, shape, name)?;
    require_positive(value, &format!("{shape} {name}"))?;
    Ok(value)
}

/// Parallel sections share their radius limits with the GPU. For a taper,
/// nominal thickness does not bound the radius. Let `fillet_outline` fit the
/// tangent lengths to the actual faces, including any neighbouring arc.
fn face_radius(
    quality: crate::TessellationQuality,
    value: Option<f64>,
    parallel_limit: f64,
    tapered: bool,
) -> f64 {
    let r = value.unwrap_or(0.0).max(0.0);
    quality.profile_fillet_radius(if tapered { r } else { r.min(parallel_limit.max(0.0)) })
}

impl ProfileProcessor {
    /// Process L-shape profile (angle)
    /// IfcLShapeProfileDef: ProfileType, ProfileName, Position, Depth, Width, Thickness, ...
    pub(super) fn process_l_shape(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        // Start at the heel (0, 0) with legs along +X and +Y. `center_on_bbox`
        // re-centres the outline. LegSlope (tapered legs) is ignored.
        let depth = dimension(profile.real_at(slot::IfcLShapeProfileDef::DEPTH), "L-Shape", "Depth")?;
        let width = dimension(profile.real_at(slot::IfcLShapeProfileDef::WIDTH), "L-Shape", "Width")?;
        let t = dimension(profile.real_at(slot::IfcLShapeProfileDef::THICKNESS), "L-Shape", "Thickness")?;

        // FilletRadius rounds the inner re-entrant corner (concave, adds
        // material); EdgeRadius rounds the two leg toes (convex, removes the
        // sharp tips). Both optional; clamp so the arcs stay inside the legs.
        // Below Medium both collapse to 0 — sharp corners only (issue #1809).
        let q = self.quality();
        let rf = q.profile_fillet_radius(
            profile
                .real_at(slot::IfcLShapeProfileDef::FILLET_RADIUS)
                .unwrap_or(0.0)
                .clamp(0.0, (width - t).min(depth - t).max(0.0)),
        );
        let re = q.profile_fillet_radius(
            profile
                .real_at(slot::IfcLShapeProfileDef::EDGE_RADIUS)
                .unwrap_or(0.0)
                .clamp(0.0, (t * 0.999).max(0.0)),
        );
        // Root-fillet segments per corner: 6 at Medium+, coarser below.
        let seg = q.profile_arc_segments(6, 2);
        let half_pi = std::f64::consts::FRAC_PI_2;
        let pi = std::f64::consts::PI;

        // Counter-clockwise from the heel.
        let mut p: Vec<Point2<f64>> = Vec::new();
        p.push(Point2::new(0.0, 0.0)); // heel (outer corner) — sharp
        p.push(Point2::new(width, 0.0)); // horizontal leg outer end — sharp
        // horizontal leg toe (width, t): convex EdgeRadius
        if re > 1.0e-9 {
            push_arc(&mut p, width - re, t - re, re, 0.0, half_pi, seg);
        } else {
            p.push(Point2::new(width, t));
        }
        // inner re-entrant corner (t, t): concave FilletRadius
        if rf > 1.0e-9 {
            push_arc(&mut p, t + rf, t + rf, rf, 1.5 * pi, pi, seg);
        } else {
            p.push(Point2::new(t, t));
        }
        // vertical leg toe (t, depth): convex EdgeRadius
        if re > 1.0e-9 {
            push_arc(&mut p, t - re, depth - re, re, 0.0, half_pi, seg);
        } else {
            p.push(Point2::new(t, depth));
        }
        p.push(Point2::new(0.0, depth)); // vertical leg outer end — sharp

        Ok(Profile2D::new(p))
    }

    /// Process U-shape profile (channel)
    /// IfcUShapeProfileDef: ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, ...
    pub(super) fn process_u_shape(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        let depth = dimension(profile.real_at(slot::IfcUShapeProfileDef::DEPTH), "U-Shape", "Depth")?;
        let flange_width = dimension(profile.real_at(slot::IfcUShapeProfileDef::FLANGE_WIDTH), "U-Shape", "FlangeWidth")?;
        let web_thickness = dimension(profile.real_at(slot::IfcUShapeProfileDef::WEB_THICKNESS), "U-Shape", "WebThickness")?;
        let flange_thickness = dimension(profile.real_at(slot::IfcUShapeProfileDef::FLANGE_THICKNESS), "U-Shape", "FlangeThickness")?;

        // FilletRadius rounds the two concave web↔flange junctions.
        // EdgeRadius rounds the two convex flange toes.
        // Below Medium both collapse to 0 — sharp corners only (issue #1809);
        // the slope stays.
        let half_depth = depth / 2.0;
        let ft = flange_thickness;
        let slope = flange_slope(profile, slot::IfcUShapeProfileDef::FLANGE_SLOPE, decoder);
        // The schema's figure measures FlangeThickness at half the FlangeWidth.
        // Distances run from the back of the web to the toes.
        let flange = || Flange {
            thickness: ft,
            slope,
            nominal: flange_width / 2.0,
            toe: flange_width,
            web: web_thickness,
        };
        let [[toe, root], _] =
            flange_thicknesses([flange(), flange()], depth, profile, decoder);
        let q = self.quality();
        let radius = |slot, limit| {
            face_radius(q, profile.real_at(slot), limit, toe != root)
        };
        let rf = radius(
            slot::IfcUShapeProfileDef::FILLET_RADIUS,
            (flange_width - web_thickness).min(half_depth - ft),
        );
        let re = radius(slot::IfcUShapeProfileDef::EDGE_RADIUS, ft * 0.999);

        // Sharp outline (counter-clockwise). 2,5 = flange toes; 3,4 = junctions.
        let sharp = [
            Point2::new(0.0, -half_depth),               // 0 back-bottom outer
            Point2::new(flange_width, -half_depth),       // 1 bottom toe outer
            Point2::new(flange_width, -half_depth + toe), // 2 bottom toe inner (edge)
            Point2::new(web_thickness, -half_depth + root), // 3 bottom junction (fillet)
            Point2::new(web_thickness, half_depth - root), // 4 top junction (fillet)
            Point2::new(flange_width, half_depth - toe),  // 5 top toe inner (edge)
            Point2::new(flange_width, half_depth),        // 6 top toe outer
            Point2::new(0.0, half_depth),                 // 7 back-top outer
        ];
        // Root-fillet segments per corner: 6 at Medium+, coarser below.
        let seg = q.profile_arc_segments(6, 2);
        let radii = [(2, re), (3, rf), (4, rf), (5, re)];
        Ok(Profile2D::new(fillet_outline(&sharp, &radii, seg)))
    }

    /// Process T-shape profile
    /// IfcTShapeProfileDef: ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, ...
    pub(super) fn process_t_shape(
        &self,
        profile: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Profile2D> {
        let depth = dimension(profile.real_at(slot::IfcTShapeProfileDef::DEPTH), "T-Shape", "Depth")?;
        let flange_width = dimension(profile.real_at(slot::IfcTShapeProfileDef::FLANGE_WIDTH), "T-Shape", "FlangeWidth")?;
        let web_thickness = dimension(profile.real_at(slot::IfcTShapeProfileDef::WEB_THICKNESS), "T-Shape", "WebThickness")?;
        let flange_thickness = dimension(profile.real_at(slot::IfcTShapeProfileDef::FLANGE_THICKNESS), "T-Shape", "FlangeThickness")?;

        // FilletRadius rounds the two concave web↔flange junctions.
        // FlangeEdgeRadius rounds the flange toes and WebEdgeRadius rounds
        // the web's free end.
        let half_flange = flange_width / 2.0;
        let half_web = web_thickness / 2.0;
        let ft = flange_thickness;
        let ftf = depth - ft; // flange inner face Y
        let sloped = t_section(depth, half_flange, half_web, ft, [
            flange_slope(profile, slot::IfcTShapeProfileDef::FLANGE_SLOPE, decoder),
            flange_slope(profile, slot::IfcTShapeProfileDef::WEB_SLOPE, decoder),
        ]);
        let TSection { foot, root, toe } = sloped.unwrap_or_else(|| {
            let _counted = decoder.refuse_malformed(profile.id);
            note_substitution();
            TSection { foot: half_web, root: Point2::new(half_web, ftf), toe: ftf }
        });
        // Below Medium all three collapse to 0 — sharp corners only (issue #1809).
        let q = self.quality();
        let tapered = toe != root.y || foot != root.x;
        let radius = |slot, limit| face_radius(q, profile.real_at(slot), limit, tapered);
        let rf = radius(slot::IfcTShapeProfileDef::FILLET_RADIUS, (half_flange - half_web).min(ftf));
        let r_fl = radius(slot::IfcTShapeProfileDef::FLANGE_EDGE_RADIUS, ft * 0.999);
        let r_web = radius(slot::IfcTShapeProfileDef::WEB_EDGE_RADIUS, half_web * 0.999);

        // Sharp outline, listed clockwise (`process_parametric` reverses it to
        // CCW). 1,6 = junctions; 2,5 = flange toes; 0,7 = web free-end corners.
        let sharp = [
            Point2::new(-foot, 0.0),           // 0 web bottom-left (web edge)
            Point2::new(-root.x, root.y),      // 1 left junction (fillet)
            Point2::new(-half_flange, toe),    // 2 flange left toe inner (flange edge)
            Point2::new(-half_flange, depth),  // 3 flange left toe top
            Point2::new(half_flange, depth),   // 4 flange right toe top
            Point2::new(half_flange, toe),     // 5 flange right toe inner (flange edge)
            root,                              // 6 right junction (fillet)
            Point2::new(foot, 0.0),            // 7 web bottom-right (web edge)
        ];
        // Root-fillet segments per corner: 6 at Medium+, coarser below.
        let seg = q.profile_arc_segments(6, 2);
        let radii = [
            (0, r_web),
            (1, rf),
            (2, r_fl),
            (5, r_fl),
            (6, rf),
            (7, r_web),
        ];
        Ok(Profile2D::new(fillet_outline(&sharp, &radii, seg)))
    }

    /// Process C-shape profile (channel with lips)
    /// IfcCShapeProfileDef: ProfileType, ProfileName, Position, Depth, Width, WallThickness, Girth, ...
    pub(super) fn process_c_shape(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        // The web is on the left. Each flange spans the full Width and
        // turns inward by Girth at the tip, symmetrically about the X-axis.
        let depth = dimension(profile.real_at(slot::IfcCShapeProfileDef::DEPTH), "C-Shape", "Depth")?;
        let width = dimension(profile.real_at(slot::IfcCShapeProfileDef::WIDTH), "C-Shape", "Width")?;
        let wall_thickness = dimension(profile.real_at(slot::IfcCShapeProfileDef::WALL_THICKNESS), "C-Shape", "WallThickness")?;
        let girth = profile
            .real_at(slot::IfcCShapeProfileDef::GIRTH)
            .unwrap_or_else(|| {
                note_substitution();
                wall_thickness * 2.0
            });

        let half_depth = depth / 2.0;
        let t = wall_thickness;

        // The wall is as thick in a bend as beside it: it turns with
        // InternalFilletRadius inside and that plus the wall outside. Each
        // bend fits its faces, the lip's own included. Below Medium both radii
        // collapse to 0 together (issue #1809), so the wall keeps its thickness.
        let q = self.quality();
        let inner = profile
            .real_at(slot::IfcCShapeProfileDef::INTERNAL_FILLET_RADIUS)
            .unwrap_or(0.0)
            .min(width / 2.0 - t)
            .min(half_depth - t);
        let bend = |room: f64| match q.profile_fillet_radius(inner.min(room)) {
            r if r > 0.0 => (r, r + t),
            _ => (0.0, 0.0),
        };
        let (web_in, web_out) = bend(inner);
        let (lip_in, lip_out) = bend(girth - t);

        // Counter-clockwise outline. The flanges span [0, Width]; the lips turn
        // inward by Girth at x=Width.
        let sharp = [
            Point2::new(0.0, -half_depth),               // 0 bottom-left outer
            Point2::new(width, -half_depth),             // 1 bottom-right outer
            Point2::new(width, -half_depth + girth),     // 2 bottom lip tip
            Point2::new(width - t, -half_depth + girth), // 3 bottom lip inner
            Point2::new(width - t, -half_depth + t),     // 4 bottom flange inner
            Point2::new(t, -half_depth + t),             // 5 web inner bottom
            Point2::new(t, half_depth - t),              // 6 web inner top
            Point2::new(width - t, half_depth - t),      // 7 top flange inner
            Point2::new(width - t, half_depth - girth),  // 8 top lip inner
            Point2::new(width, half_depth - girth),      // 9 top lip tip
            Point2::new(width, half_depth),              // 10 top-right outer
            Point2::new(0.0, half_depth),                // 11 top-left outer
        ];
        let radii = [
            (0, web_out), (1, lip_out), (4, lip_in), (5, web_in),
            (6, web_in), (7, lip_in), (10, lip_out), (11, web_out),
        ];
        Ok(Profile2D::new(fillet_outline(&sharp, &radii, q.profile_arc_segments(6, 2))))
    }

    /// Process Z-shape profile
    /// IfcZShapeProfileDef: ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, ...
    pub(super) fn process_z_shape(&self, profile: &DecodedEntity) -> Result<Profile2D> {
        use slot::IfcZShapeProfileDef as Shape;
        let depth = dimension(profile.real_at(Shape::DEPTH), "Z-Shape", "Depth")?;
        let flange_width = dimension(profile.real_at(Shape::FLANGE_WIDTH), "Z-Shape", "FlangeWidth")?;
        let web_thickness = dimension(profile.real_at(Shape::WEB_THICKNESS), "Z-Shape", "WebThickness")?;
        let flange_thickness = dimension(profile.real_at(Shape::FLANGE_THICKNESS), "Z-Shape", "FlangeThickness")?;
        // The schema's figure measures FlangeWidth from the toe to the far side
        // of the web, so the flange reaches past the web by what is left.
        let overhang = flange_width - web_thickness;
        let clear = depth - flange_thickness;
        require_positive(overhang, "Z-Shape FlangeWidth beyond the web")?;
        // IFC2X3 WR21 and IFC4 ValidFlangeThickness both require a strict gap.
        if flange_thickness >= depth * 0.5 {
            return Err(Error::geometry_fmt(format_args!(
                "Z-Shape FlangeThickness must be less than half the Depth"
            )));
        }

        // FilletRadius rounds the two concave web↔flange junctions, EdgeRadius
        // the inner edges of the two flange toes.
        // Below Medium both collapse to 0 — sharp corners only (issue #1809).
        let q = self.quality();
        let radius = |value: Option<f64>, room: f64| {
            q.profile_fillet_radius(value.unwrap_or(0.0).clamp(0.0, room))
        };
        let fillet = radius(profile.real_at(Shape::FILLET_RADIUS), overhang.min(clear));
        let edge = radius(profile.real_at(Shape::EDGE_RADIUS), flange_thickness);

        // Counter-clockwise. As in the figure, the top flange points to -X and
        // the bottom flange to +X.
        let half_depth = depth / 2.0;
        let half_web = web_thickness / 2.0;
        let toe = flange_width - half_web;
        let sharp = [
            Point2::new(-half_web, -half_depth),             // 0 heel of the bottom flange
            Point2::new(toe, -half_depth),                   // 1 bottom toe outer
            Point2::new(toe, -half_depth + flange_thickness), // 2 bottom toe inner (edge)
            Point2::new(half_web, -half_depth + flange_thickness), // 3 bottom junction (fillet)
            Point2::new(half_web, half_depth),               // 4 heel of the top flange
            Point2::new(-toe, half_depth),                   // 5 top toe outer
            Point2::new(-toe, half_depth - flange_thickness), // 6 top toe inner (edge)
            Point2::new(-half_web, half_depth - flange_thickness), // 7 top junction (fillet)
        ];
        let radii = [(2, edge), (3, fillet), (6, edge), (7, fillet)];
        Ok(Profile2D::new(fillet_outline(&sharp, &radii, q.profile_arc_segments(6, 2))))
    }
}
