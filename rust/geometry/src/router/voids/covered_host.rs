// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether an opening leaves nothing of its host.

use super::geom::{mesh_is_closed_exact, mesh_signed_volume, opening_engulfs_host_solid};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::{Mesh, Point3};

mod opening_rest;
use opening_rest::opening_leaves_part;

/// Whether `opening`, with these bounds, contains the whole host.
///
/// The facet weld can move a face half a grid cell either way. Check the
/// planes before that move: it can hide a flush face (#14594) or swallow a
/// real strip (#14988). After an earlier cut this check uses the remaining
/// mesh. A box can also prove coverage independently on the original host.
///
/// The corners of the host prove nothing about a notch between them, so an opening that
/// has them all inside is searched for one (#15296).
///
/// `lost` is `HostPose::coverage_rounding`: after centring or turning into the
/// wall frame, two flush faces stored at world coordinates far from the origin
/// can sit that far apart (#14988).
pub(super) fn opening_covers_rounded_host(
    host: &Mesh, authored: &Mesh, opening: &Mesh, bounds: (Point3<f32>, Point3<f32>), lost: [f64; 3],
) -> bool {
    let ([ax, ay, az], [bx, by, bz]) = (bounds.0.into(), bounds.1.into());
    let planes = [ax, ay, az, bx, by, bz];
    mesh_within_planes(authored, planes, lost)
        && ((opening_engulfs_host_solid(host, opening) && !opening_leaves_part(host, opening))
            || fills_its_bounds(opening, planes))
}

#[cfg(test)]
pub(super) fn opening_covers_host(host: &Mesh, authored: &Mesh, opening: &Mesh, bounds: (Point3<f32>, Point3<f32>)) -> bool {
    opening_covers_rounded_host(host, authored, opening, bounds, [0.0; 3])
}

/// A previous cut can snap a flush face outside the cutter (#14988).
/// A closed box containing the original host also contains every remainder.
/// This proof cannot extend to a notched cutter or justify recutting the original.
pub(super) fn box_covers_original(original: &Mesh, opening: &Mesh, bounds: (Point3<f32>, Point3<f32>), lost: [f64; 3]) -> bool {
    let (min, max) = bounds;
    let planes = [min.x, min.y, min.z, max.x, max.y, max.z];
    mesh_within_planes(original, planes, lost) && fills_its_bounds(opening, planes)
}

/// Use only referenced vertices, as the kernel does. Index triples directly
/// so a malformed index cannot wrap on wasm32.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn mesh_within_planes(mesh: &Mesh, planes: [f32; 6], lost: [f64; 3]) -> bool {
    let points = mesh.positions.as_chunks::<3>().0;
    !mesh.indices.is_empty()
        && mesh.indices.len().is_multiple_of(3)
        && mesh.indices.iter().all(|&i| {
            points.get(i as usize).is_some_and(|p| point_within_planes(p, planes, lost))
        })
}

/// Whether `p` stays inside `planes` up to the coordinates' f32 rounding,
/// capped at half a kernel grid cell (#14594, #14988), or up to what was `lost`
/// on each axis before the mesh got its cut frame. A host vertex farther
/// outside the opening's bounding box cannot be covered by the opening.
fn point_within_planes(p: &[f32; 3], planes: [f32; 6], lost: [f64; 3]) -> bool {
    (0..6).all(|k| {
        let coord = f64::from(p[k % 3]);
        let plane = f64::from(planes[k]);
        let out = if k < 3 { plane - coord } else { coord - plane };
        let tol = (2.0 * f64::from(f32::EPSILON) * coord.abs().max(plane.abs()))
            .min(SNAP_GRID * 0.5)
            .max(lost[k % 3]);
        out <= tol
    })
}

/// Whether `mesh` is exactly the box between these `planes`, its bounds: closed, with
/// every triangle in one of the six. No tolerance, so not even a shallow notch passes.
/// Such a surface goes round the box a whole number of times, and its volume counts
/// them: none for sheets folded flat, one for the box, two for a box laid over another.
fn fills_its_bounds(mesh: &Mesh, planes: [f32; 6]) -> bool {
    let on = |i: u32| {
        let at = |k: usize| mesh.positions.get(i as usize * 3 + k % 3) == Some(&planes[k]);
        (0..6).fold(0u8, |sides, k| sides | (u8::from(at(k)) << k))
    };
    let size = (0..3).map(|k| f64::from(planes[k + 3]) - f64::from(planes[k])).product::<f64>();
    // First, as it also checks every index: `i * 3` can wrap on wasm32.
    mesh_is_closed_exact(mesh)
        && mesh.indices.chunks_exact(3).all(|t| t.iter().fold(u8::MAX, |sides, &i| sides & on(i)) != 0)
        && (mesh_signed_volume(mesh).abs() - size).abs() < 0.5 * size
}

#[cfg(test)]
#[path = "covered_host_tests.rs"]
mod tests;
