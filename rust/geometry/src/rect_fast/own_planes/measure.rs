// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What is measured on the two results of a wall before one of them is taken: how far storing
//! moves a corner, how low a triangle is, what the layers can change, and whether it closes.
//! `inline(never)` keeps one copy of each step in the engine.

use super::OnGrid;
use crate::csg::Plane;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::tol::F32_ULP_SCALE;
use crate::{Mesh, Point3, Vector3};

/// How far one rounding to `f32` moves a corner of `mesh` at most (m), also after any turn:
/// half a step along each axis, at the distance of its furthest corner. What `f64` rounds
/// when the origin is turned is added.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn rounding(mesh: &Mesh) -> f64 {
    let norm = |p: [f64; 3]| p.iter().map(|c| c * c).sum::<f64>().sqrt();
    let furthest = mesh.positions.chunks_exact(3).map(|p| norm([p[0], p[1], p[2]].map(f64::from))).fold(0.0, f64::max);
    3.0_f64.sqrt() * (0.5 * f64::from(f32::EPSILON) * furthest + 4.0 * f64::EPSILON * norm(mesh.origin))
}

/// The corners of the triangle `t` of a mesh with these `positions`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn triangle(positions: &[f32], t: &[u32]) -> [Point3<f64>; 3] {
    [t[0], t[1], t[2]].map(|i| {
        let at = i as usize * 3;
        Point3::from([0, 1, 2].map(|k| f64::from(positions[at + k])))
    })
}

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [Point3<f64>; 3]> + '_ {
    mesh.indices.chunks_exact(3).map(move |t| triangle(&mesh.positions, t))
}

/// Across the triangle, as long as twice its area.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn normal([a, b, c]: &[Point3<f64>; 3]) -> Vector3<f64> {
    (b - a).cross(&(c - a))
}

/// The least height of a triangle of `mesh` (m): zero if one has no area.
pub(crate) fn lowest(mesh: &Mesh) -> f64 {
    triangles(mesh).fold(f64::INFINITY, |least, t| {
        let [a, b, c] = t;
        let longest = (b - a).norm().max((c - b).norm()).max((a - c).norm());
        let twice = normal(&t).norm();
        least.min(if twice > 0.0 { twice / longest } else { 0.0 })
    })
}

/// The most that the corners added where `planes` split the edges of `own` and `on_grid`, which
/// have the same triangles, can change the two volumes together (m³). Each leaves its face by a
/// rounding, and by one more for each plane that split the edge before. The corners of a
/// triangle across an axis have one coordinate in common, which an added one keeps.
pub(super) fn loss(own: &Mesh, on_grid: &Mesh, planes: &[Plane]) -> f64 {
    let oblique = |[a, b, c]: &[Point3<f64>; 3]| (0..3).all(|k| a[k] != b[k] || b[k] != c[k]);
    let area = |t: &[Point3<f64>; 3]| 0.5 * normal(t).norm();
    let roundings = [rounding(own), rounding(on_grid)];
    let most = |(own, on_grid): ([Point3<f64>; 3], [Point3<f64>; 3])| {
        if !oblique(&own) && !oblique(&on_grid) {
            return 0.0;
        }
        // No corner is near a plane, so each plane splits the same triangles of both.
        let splits = planes.iter().filter(|plane| {
            let before = own.iter().filter(|p| plane.signed_distance(p) < 0.0).count();
            before == 1 || before == 2
        });
        splits.count() as f64 * (area(&own) * roundings[0] + area(&on_grid) * roundings[1])
    };
    triangles(own).zip(triangles(on_grid)).map(most).sum()
}

/// The least distance of a corner of the cut wall `host` from the boundary of two layers (m).
/// The tolerance of the split is a step of the grid, or `F32_ULP_SCALE` times the coordinates,
/// which is four of these roundings. The corner left the grid by a step at
/// most and was rounded up to three times. Two more are for the corners that the boundary adds,
/// which have to stay apart from it after a turn.
pub(crate) fn from_layer(host: &Mesh) -> f64 {
    let rounding = rounding(host);
    (F32_ULP_SCALE / (0.5 * f64::from(f32::EPSILON)) * rounding).max(SNAP_GRID) + SNAP_GRID + 5.0 * rounding
}

/// How far apart two volumes of `mesh` have to be before `f64` tells them apart (m³). Each
/// triangle adds less than the cube of the reach of the mesh about its middle.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn unsure(mesh: &Mesh) -> f64 {
    let (low, high) = mesh.bounds();
    let reach = 0.5 * (high - low).map(f64::from).norm();
    4.0 * f64::EPSILON * (mesh.indices.len() / 3) as f64 * reach.powi(3)
}

/// Whether `parts` close together, each edge used once in each direction.
pub(crate) fn closed(parts: &[&Mesh]) -> bool {
    crate::exact_topology::strict_closed(parts.iter().flat_map(|mesh| {
        triangles(mesh).map(move |t| t.map(|p| [0, 1, 2].map(|k| mesh.origin[k] + p[k])))
    }))
}

/// Whether the layers of a wall close and stay as they are when `processing` turns them into
/// the frame of a site, by whatever angle, and stores them in `f32` once more.
pub(crate) fn finished(parts: &[&Mesh]) -> Result<(), OnGrid> {
    if parts.iter().any(|mesh| lowest(mesh) <= 2.0 * rounding(mesh)) {
        return Err("a triangle of the finished wall is too low");
    }
    if closed(parts) { Ok(()) } else { Err("the finished wall does not close") }
}
