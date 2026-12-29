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
/// `host` is what the cut works on. Snapping moved its faces up to half a kernel
/// cell off faces of the opening that they coincide with. In `authored`, the host
/// before that, they still coincide (#14594). A wider tolerance for `host` instead
/// would swallow a real strip of one cell.
///
/// The corners of the host prove nothing about a notch between them, so an opening that
/// has them all inside is searched for one (#15296).
pub(super) fn opening_covers_host(host: &Mesh, authored: &Mesh, opening: &Mesh, bounds: (Point3<f32>, Point3<f32>)) -> bool {
    let ([ax, ay, az], [bx, by, bz]) = (bounds.0.into(), bounds.1.into());
    (opening_engulfs_host_solid(host, opening) && !opening_leaves_part(host, opening))
        || box_covers(authored, opening, [ax, ay, az, bx, by, bz])
}

/// Whether `opening` is a box on the axes that contains `authored`, and with it
/// whatever earlier cuts left of it. Another shape can have a notch between the
/// corners of the host, so its corners do not prove that it is covered.
fn box_covers(authored: &Mesh, opening: &Mesh, planes: [f32; 6]) -> bool {
    let beyond = |p: &[f32], k: usize| {
        let out = f64::from(p[k % 3]) - f64::from(planes[k]);
        if k < 3 { -out } else { out }
    };
    !authored.is_empty()
        && authored.positions.chunks_exact(3).all(|p| (0..6).all(|k| beyond(p, k) < SNAP_GRID * 0.5))
        && fills_its_bounds(opening, planes)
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
