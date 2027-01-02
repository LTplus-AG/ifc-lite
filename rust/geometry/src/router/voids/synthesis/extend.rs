// SPDX-License-Identifier: MPL-2.0

//! Extend a short opening along its authored direction only when it can
//! span the wall without turning a recess into a through cut.

use super::super::flush::recess_face_tol;
use crate::math::aabb::Aabb3;
use crate::{Point3, Vector3};

/// The widest skin an opening may leave on both faces of a lying plate and
/// still count as authored short of a hole. Any more is cover over a cavity.
pub(in super::super) const SKIN_MAX: f64 = 1.0e-3;

/// Enumerate the same eight corners in X, Y, Z bit order for both boxes.
/// Using opposite corners alone fails for axes with mixed signs.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn projected_span(
    lo: Point3<f64>,
    hi: Point3<f64>,
    center: Point3<f64>,
    direction: Vector3<f64>,
) -> (f64, f64) {
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    for z in [lo.z, hi.z] {
        for y in [lo.y, hi.y] {
            for x in [lo.x, hi.x] {
                let distance = (Point3::new(x, y, z) - center).dot(&direction);
                min = min.min(distance);
                max = max.max(distance);
            }
        }
    }
    (min, max)
}

/// Classify whether one end sits on a host face while the opposite end stops
/// inside the wall, at tolerance `tol`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn flush_recess_side(
    open_min_proj: f64,
    open_max_proj: f64,
    wall_min_proj: f64,
    wall_max_proj: f64,
    tol: f64,
) -> (bool, bool) {
    let min_flush =
        (open_min_proj - wall_min_proj).abs() < tol && open_max_proj < wall_max_proj - tol;
    let max_flush =
        (open_max_proj - wall_max_proj).abs() < tol && open_min_proj > wall_min_proj + tol;
    (min_flush, max_flush)
}

impl crate::program::openings::execute::Execution {
    /// Extend an opening that floats between the wall's two faces until it
    /// passes both. Any other opening keeps its authored bounds: one that runs
    /// along the wall's height or length, one embedded in the wall, one that
    /// already passes a face, and a recess that starts on a face.
    ///
    /// So does one in a plate that `lies_flat`, if it has cover above or below:
    /// a window that ends short of the wall faces is authored too short, but a
    /// solid inside a floor is a void former, and extending it would open both
    /// faces (#14976).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in super::super) fn extend_opening_along_direction(
        &self,
        (open_min, open_max): (Point3<f64>, Point3<f64>),
        (wall_min, wall_max): (Point3<f64>, Point3<f64>),
        extrusion_direction: Vector3<f64>, // World-space, normalized
        world_rounding: f64,
        lies_flat: &dyn Fn() -> bool,
    ) -> (Point3<f64>, Point3<f64>) {
        // Use opening center as reference point for projection
        let open_center = Point3::new(
            (open_min.x + open_max.x) * 0.5,
            (open_min.y + open_max.y) * 0.5,
            (open_min.z + open_max.z) * 0.5,
        );

        let (wall_min_proj, wall_max_proj) =
            projected_span(wall_min, wall_max, open_center, extrusion_direction);
        let (open_min_proj, open_max_proj) =
            projected_span(open_min, open_max, open_center, extrusion_direction);

        // The extension closes the gap a Revit or ArchiCAD window leaves
        // between its own caps and the wall's two faces. There is such a gap
        // only through the wall's thickness, and only if the opening is no
        // deeper than that. Along the height (advanced_model #553029, #555452)
        // or the length (#612334) the rest of the wall is not a gap, and
        // closing it erases the host. The 5% lets either side of a square
        // column be its thickness, and keeps an opening of exactly that depth,
        // which gets the pad below.
        let wall_extent = wall_max - wall_min;
        let thickness = wall_extent.amin() * 1.05;
        let through = wall_extent[extrusion_direction.iamax()].abs();
        if through > thickness || open_max_proj - open_min_proj > thickness {
            return (open_min, open_max);
        }
        // An opening smaller than the thickness on every side is a box
        // embedded in the wall, not a window short of its faces.
        let opening_max_dim = (open_max - open_min).amax();
        let wall_proj_extent = (wall_max_proj - wall_min_proj).abs();
        if wall_proj_extent > opening_max_dim {
            return (open_min, open_max);
        }
        // The opening was authored to extend past the wall on at
        // least one side in extrusion direction. This is a partial-overlap
        // "bite" — issue #832, a 1 × 1 × 0.2 m opening offset so half the
        // 0.2 m depth pokes out the wall's +X face. The Revit "extend to
        // reach the opposite wall face" heuristic that follows is only
        // sound when the opening sits ENTIRELY INSIDE the wall along the
        // extrusion axis (the "opening too short" pattern); when the
        // opening already pokes out one side, applying it stretches the
        // box across the full wall thickness and the AABB clip removes
        // BOTH faces — the punched-through slot the bug reporter saw.
        // Compare projections rather than raw coords so the sign of the
        // extrusion direction is irrelevant.
        const POKE_TOL: f64 = 1e-6;
        let opening_pokes_past_wall =
            open_min_proj < wall_min_proj - POKE_TOL || open_max_proj > wall_max_proj + POKE_TOL;
        if opening_pokes_past_wall {
            return (open_min, open_max);
        }

        // RECESS / POCKET pattern (issue #853). The opening starts
        // exactly at one of the wall's faces and ends in the interior — the
        // authored intent is a partial-depth bite from one side, not a
        // through-hole. Extending to reach the opposite face converts the
        // pocket into a through-hole (the user's screenshot on #853).
        //
        // IFC4+ models can author this with `IfcOpeningElement.PredefinedType
        // = .RECESS.`, but we don't have a clean path to read that here —
        // and geometry alone disambiguates the case: in a true "opening too
        // short" pattern the opening floats inside the wall (neither end on
        // a face); in a recess one end is on a face and the other is inside.
        let bounds = [wall_min, wall_max, open_min, open_max];
        let local_tol = recess_face_tol(&bounds, &extrusion_direction, wall_proj_extent);
        // Preserve a locally unambiguous recess before widening for world-scale
        // f32 rounding so a large world_rounding cannot swallow a thin remaining
        // skin on the far face into a through cut (#14570).
        let (mut min_flush_recess, mut max_flush_recess) = flush_recess_side(
            open_min_proj,
            open_max_proj,
            wall_min_proj,
            wall_max_proj,
            local_tol,
        );
        if !min_flush_recess && !max_flush_recess && world_rounding > local_tol {
            (min_flush_recess, max_flush_recess) = flush_recess_side(
                open_min_proj,
                open_max_proj,
                wall_min_proj,
                wall_max_proj,
                world_rounding,
            );
        }
        if min_flush_recess || max_flush_recess {
            // When world-scale f32 rounding drifted the flush end inward, bring
            // only that flush end back to the host face so RectFast/exact do not
            // seal the recess mouth with a thin outer skin, while leaving the
            // non-flush inner end untouched (#14570).
            if world_rounding > 0.0 {
                let extend_backward =
                    if min_flush_recess { (open_min_proj - wall_min_proj).max(0.0) } else { 0.0 };
                let extend_forward =
                    if max_flush_recess { (wall_max_proj - open_max_proj).max(0.0) } else { 0.0 };
                if extend_backward > 0.0 || extend_forward > 0.0 {
                    return extended_bounds(
                        open_min,
                        open_max,
                        extrusion_direction,
                        extend_backward,
                        extend_forward,
                    );
                }
            }
            return (open_min, open_max);
        }

        let extend_backward = (open_min_proj - wall_min_proj).max(0.0);
        let extend_forward = (wall_max_proj - open_max_proj).max(0.0);
        if extend_backward.max(extend_forward) > SKIN_MAX && lies_flat() {
            return (open_min, open_max);
        }

        // #604. Push both faces past the wall to avoid coplanar slivers.
        // Even for sub-centimetre walls the floor must exceed the rectangular
        // clipper’s 1e-6 tolerance.
        let pad = (wall_proj_extent * 1e-5).max(1e-5);
        extended_bounds(
            open_min,
            open_max,
            extrusion_direction,
            extend_backward + pad,
            extend_forward + pad,
        )
    }
}

/// Translate both corners at both ends of the extrusion. For a mixed-sign
/// direction the furthest X and Y can belong to opposite translations.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn extended_bounds(
    open_min: Point3<f64>,
    open_max: Point3<f64>,
    extrusion_direction: Vector3<f64>,
    extend_backward: f64,
    extend_forward: f64,
) -> (Point3<f64>, Point3<f64>) {
    let backward = -extrusion_direction * extend_backward;
    let forward = extrusion_direction * extend_forward;
    let all_points = [
        open_min,
        open_max,
        open_min + backward,
        open_max + backward,
        open_min + forward,
        open_max + forward,
    ];

    let bounds = Aabb3::from_points(all_points.iter().map(|p| (*p).into()));
    let (new_min, new_max) = (bounds.min.into(), bounds.max.into());

    (new_min, new_max)
}

#[cfg(test)]
#[path = "extend_tests.rs"]
mod tests;
