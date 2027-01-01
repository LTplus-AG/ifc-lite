// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether two results of one wall are the same but for where their corners are. Only tests
//! ask: the engine decides at the cut, and this tells whether it overlooked something.

use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::rect_fast::own_planes::OnGrid;
use crate::{Mesh, Point3};
use rustc_hash::FxHashMap;

type Triangle = [Point3<f64>; 3];

/// How far apart the origins of the two results may be (m): 2.5 grid steps, 38 um. An origin
/// is the middle of the finished mesh, rounded to the grid, so a face that moves by less than
/// a step can put it on the next one, and once more where a copy of the wall is moved to. The
/// half step is for what `f64` adds far out. This moves no corner: each is stored from the
/// origin it comes with, and the two walls are compared with their origins added. Either both
/// have an origin or neither: the cut cache takes an origin at zero for none.
const ORIGINS_APART: f64 = 2.5 * SNAP_GRID;

/// The id of a part and its mesh.
pub(crate) type Surface<'a> = (u32, &'a Mesh);

/// Compares `own` to `on_grid`: the same meshes in the same order, each with the same
/// triangles in the same order, and every two corners of the whole wall at one place in the
/// one exactly if they are in the other. Then each edge has the same uses in the same
/// directions, also between two layers. Each triangle has to face the same way and to lie on
/// the one it replaces.
pub(crate) fn same(on_grid: &[Surface<'_>], own: &[Surface<'_>]) -> Result<(), OnGrid> {
    if on_grid.len() != own.len() || on_grid.iter().zip(own).any(|(a, b)| a.0 != b.0) {
        return Err("the wall gets other parts or layers");
    }
    // The place of each corner in the other result, both ways.
    let mut there = FxHashMap::default();
    let mut back = FxHashMap::default();
    for (before, now) in on_grid.iter().zip(own).map(|(a, b)| (a.1, b.1)) {
        if before.indices.len() != now.indices.len() {
            return Err("the wall gets other triangles");
        }
        let has_origin = |mesh: &Mesh| mesh.origin != [0.0; 3];
        if has_origin(before) != has_origin(now)
            || (0..3).any(|k| (before.origin[k] - now.origin[k]).abs() > ORIGINS_APART)
        {
            return Err("the wall is stored about another origin");
        }
        let most = off_plane(before, now);
        for (a, b) in before.indices.chunks_exact(3).zip(now.indices.chunks_exact(3)) {
            let (Some(a), Some(b)) = (triangle(before, a), triangle(now, b)) else {
                return Err("a triangle has no corner");
            };
            for (a, b) in a.iter().zip(&b).map(|(a, b)| (place(a), place(b))) {
                if *there.entry(a).or_insert(b) != b || *back.entry(b).or_insert(a) != a {
                    return Err("corners are joined in another way");
                }
            }
            if !replaces(&b, &a, most) {
                return Err("a triangle turns over or lies somewhere else");
            }
        }
    }
    Ok(())
}

/// How far a corner can be off the plane of its triangle on the grid (m). A face moves by a
/// grid step at most, and each of the two results was stored up to three times, where it was
/// cut, where it was placed and where it was moved to, each time with up to `sqrt(3) / 2` of
/// an `f32` step across the plane.
fn off_plane(a: &Mesh, b: &Mesh) -> f64 {
    let largest = a.positions.iter().chain(&b.positions).fold(0.0f32, |most, c| most.max(c.abs()));
    2.0 * SNAP_GRID + 6.0 * f64::from(largest) * f64::from(f32::EPSILON)
}

fn triangle(mesh: &Mesh, indices: &[u32]) -> Option<Triangle> {
    let corner = |i: u32| {
        let at = i as usize * 3;
        let p = mesh.positions.get(at..at + 3)?;
        Some(Point3::from([0, 1, 2].map(|k| mesh.origin[k] + f64::from(p[k]))))
    };
    Some([corner(indices[0])?, corner(indices[1])?, corner(indices[2])?])
}

/// The place of a corner as a key. Adding zero makes one value of the two zeros.
fn place(p: &Point3<f64>) -> [u64; 3] {
    [p.x, p.y, p.z].map(|c| (c + 0.0).to_bits())
}

/// Whether `now` lies on `before`: facing the same way, in its plane up to `most`, and with its
/// middle inside, up to `most` as well. Where a layer parts a face, a corner can slide along the
/// edge it is on, by more than `most` on a long wall, but the two triangles still cover each
/// other. In the end face of a strip 0.3 mm high a boundary leaves triangles of 3 um, which move
/// past themselves with the edge of the face. That is no fold: every edge is used as before, and
/// in one plane triangles that all face the same way and close can't lie over each other.
fn replaces(now: &Triangle, before: &Triangle, most: f64) -> bool {
    let normal = |[a, b, c]: &Triangle| (b - a).cross(&(c - a));
    let (up, up_now) = (normal(before), normal(now));
    let length = up.norm();
    if length == 0.0 {
        // No area and no plane: it has to be as it was.
        return up_now.norm() == 0.0 && now.iter().zip(before).all(|(a, b)| (a - b).norm() <= most);
    }
    let middle = Point3::from((now[0].coords + now[1].coords + now[2].coords) / 3.0);
    let inside = |k: usize| (before[(k + 1) % 3] - before[k]).cross(&(middle - before[k])).dot(&up)
        > -most * length * (before[(k + 1) % 3] - before[k]).norm();
    up_now.dot(&up) > 0.0
        && now.iter().all(|corner| (corner - before[0]).dot(&up).abs() <= most * length)
        && (0..3).all(inside)
}
