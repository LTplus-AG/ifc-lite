// SPDX-License-Identifier: MPL-2.0

//! Extend a short opening along its authored direction only when it can
//! span the wall without turning a recess into a through cut.

use super::super::flush::recess_face_tol;
use crate::math::aabb::Aabb3;
use crate::{Point3, Vector3};

/// Enumerate the same eight corners in X, Y, Z bit order for both boxes.
/// Using opposite corners alone fails for axes with mixed signs.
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

impl crate::program::openings::execute::Execution {
    /// Extend opening bounds along extrusion direction to match wall extent
    ///
    /// Projects wall corners onto the extrusion axis and extends the opening
    /// min/max to cover the wall's full extent along that direction.
    /// This ensures openings penetrate multi-layer walls correctly without
    /// causing artifacts for angled walls.
    pub(in super::super) fn extend_opening_along_direction(
        &self,
        open_min: Point3<f64>,
        open_max: Point3<f64>,
        wall_min: Point3<f64>,
        wall_max: Point3<f64>,
        extrusion_direction: Vector3<f64>, // World-space, normalized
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

        // Some Revit and ArchiCAD openings fall just short of the wall faces.
        // Guard against extrusions along the wall height (advanced_model
        // #553029) or its length (rotated #612334). Either can erase the host.
        let opening_proj_extent = (open_max_proj - open_min_proj).abs();
        let wall_extent_x = (wall_max.x - wall_min.x).abs();
        let wall_extent_y = (wall_max.y - wall_min.y).abs();
        let wall_extent_z = (wall_max.z - wall_min.z).abs();
        let wall_min_extent = wall_extent_x.min(wall_extent_y).min(wall_extent_z);
        // Case (1): opening already spans the wall in the extrusion
        // direction. 5% slack covers openings modelled at exactly wall
        // thickness, which we still want on the extension path so a tiny
        // coplanarity pad gets applied.
        if opening_proj_extent > wall_min_extent * 1.05 {
            return (open_min, open_max);
        }
        // Case (2): the wall extends much further along the extrusion
        // direction than ANY dimension of the opening itself. A typical
        // window/door extrusion makes the wall thickness comparable to the
        // opening's other dimensions; an off-axis extrusion makes the wall
        // length or height tower over the opening box. The opening's own
        // longest dimension is the right reference here: if the wall along
        // extrusion exceeds it, we'd be stretching the opening across an
        // axis that wasn't authored to penetrate the wall.
        let opening_max_dim = (open_max.x - open_min.x)
            .abs()
            .max((open_max.y - open_min.y).abs())
            .max((open_max.z - open_min.z).abs());
        let wall_proj_extent = (wall_max_proj - wall_min_proj).abs();
        if wall_proj_extent > opening_max_dim {
            return (open_min, open_max);
        }
        // Case (3): the opening was authored to extend past the wall on at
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

        // Case (4): RECESS / POCKET pattern (issue #853). The opening starts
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
        let face_align_tol = recess_face_tol(&bounds, &extrusion_direction, wall_proj_extent);
        let near_at_min_face = (open_min_proj - wall_min_proj).abs() < face_align_tol;
        let near_at_max_face = (open_max_proj - wall_max_proj).abs() < face_align_tol;
        let far_inside_min = open_min_proj > wall_min_proj + face_align_tol;
        let far_inside_max = open_max_proj < wall_max_proj - face_align_tol;
        let is_recess =
            (near_at_min_face && far_inside_max) || (near_at_max_face && far_inside_min);
        if is_recess {
            return (open_min, open_max);
        }

        let extend_backward = (open_min_proj - wall_min_proj).max(0.0);
        let extend_forward = (wall_max_proj - open_max_proj).max(0.0);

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
