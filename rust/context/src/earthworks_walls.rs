// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Vertical faces. Pads, batters and the ground left around them cover every place
//! once, but they do not always meet at the same height. Wherever two neighbours
//! differ, a wall closes the step: along pads without a batter, between terraces,
//! and beside a batter that ends where the ground goes on.

use crate::earthworks_ground::{eval_tri_z, PlaceIndex, Tri3};
use crate::geom2d::{bounds_2d, cross_2d, poly_area_2d_3d};

/// A step lower than this is f64 noise, in metres.
const LEAST_STEP: f64 = 1e-6;

/// How close to an edge a corner lies on it, in metres.
const ON_EDGE: f64 = 1e-6;

/// How far beside an edge its neighbour is looked up, in metres.
const BESIDE: f64 = 1e-5;

/// A convex part of the finished surface.
pub(crate) struct Face {
    /// Counter-clockwise in plan.
    pub outline: Vec<[f64; 3]>,
    /// The triangle it was cut from, which gives its height everywhere.
    pub plane: Tri3,
}

impl Face {
    /// Whether it is too thin to see. What matters is the step between the faces
    /// on both sides of it.
    pub(crate) fn is_sliver(&self) -> bool {
        is_sliver(&self.outline)
    }

    fn contains(&self, p: [f64; 2]) -> bool {
        let n = self.outline.len();
        (0..n).all(|i| {
            let (a, b) = (self.outline[i], self.outline[(i + 1) % n]);
            let length = (b[0] - a[0]).hypot(b[1] - a[1]);
            cross_2d([a[0], a[1]], [b[0], b[1]], p) >= -1e-9 * length
        })
    }
}

/// Whether a part of the surface is too thin to see. Clipping leaves such parts.
/// They are not drawn: f32 or a file may not be able to hold them.
pub(crate) fn is_sliver(outline: &[[f64; 3]]) -> bool {
    let n = outline.len();
    let around: f64 = (0..n).map(|i| {
        let (a, b) = (outline[i], outline[(i + 1) % n]);
        (b[0] - a[0]).hypot(b[1] - a[1])
    }).sum();
    poly_area_2d_3d(outline) <= around / 2.0 * BESIDE
}

/// The walls along the first `made` faces, which are the new ones. Steps between
/// two faces of the old ground are left as they are.
pub(crate) fn walls(faces: &[Face], made: usize) -> Result<Vec<Tri3>, String> {
    let bounds = |i: usize| bounds_2d(faces[i].outline.iter().map(|p| [p[0], p[1]]));
    let index = PlaceIndex::new(faces.len(), bounds)?;
    let thin: Vec<bool> = faces.iter().map(Face::is_sliver).collect();
    let mut walls = Vec::new();
    for (i, face) in faces[..made].iter().enumerate().filter(|&(i, _)| !thin[i]) {
        for k in 0..face.outline.len() {
            let (a, b) = (face.outline[k], face.outline[(k + 1) % face.outline.len()]);
            let (a, b) = ([a[0], a[1]], [b[0], b[1]]);
            let along = [b[0] - a[0], b[1] - a[1]];
            let length = along[0].hypot(along[1]);
            if length < ON_EDGE { continue; }
            let near = index.near(bounds_2d([a, b]));
            let mut stops = vec![(0.0, a), (length, b)];
            for p in near.iter().flat_map(|&j| &faces[j].outline).map(|p| [p[0], p[1]]) {
                let at = ((p[0] - a[0]) * along[0] + (p[1] - a[1]) * along[1]) / length;
                if at > ON_EDGE && at < length - ON_EDGE && cross_2d(a, b, p).abs() <= ON_EDGE * length {
                    stops.push((at, p));
                }
            }
            stops.sort_by(|p, q| p.0.total_cmp(&q.0));
            stops.dedup_by(|p, q| p.0 - q.0 < ON_EDGE / 10.0);
            for pair in stops.windows(2) {
                let (u, v) = (pair[0].1, pair[1].1);
                let beside = |off: f64| {
                    let p = [(u[0] + v[0]) / 2.0 + along[1] / length * off, (u[1] + v[1]) / 2.0 - along[0] / length * off];
                    near.iter().copied().find(|&j| j != i && !thin[j] && faces[j].contains(p))
                };
                // Further out only past slivers.
                let Some(j) = [1.0, 2.0, 5.0, 10.0].map(|far| far * BESIDE).into_iter().find_map(beside) else { continue };
                // Two new faces meet along an edge of each; one of them is enough.
                if j < i { continue; }
                let height = |j: usize, p| eval_tri_z(&faces[j].plane, p);
                let (Some(iu), Some(iv), Some(ju), Some(jv)) = (height(i, u), height(i, v), height(j, u), height(j, v)) else { continue };
                step([u, v], [iu, iv], [ju, jv], &mut walls);
            }
        }
    }
    Ok(walls)
}

/// Close the step from heights `from` up or down to `to`, along the line `u` to
/// `v`. `from` belongs to the face on the left of it. The wall faces the lower side.
fn step([u, v]: [[f64; 2]; 2], from: [f64; 2], to: [f64; 2], walls: &mut Vec<Tri3>) {
    let rise = [to[0] - from[0], to[1] - from[1]];
    if rise.iter().all(|r| r.abs() <= LEAST_STEP) { return; }
    if rise[0].abs() > LEAST_STEP && rise[1].abs() > LEAST_STEP && (rise[0] > 0.0) != (rise[1] > 0.0) {
        let t = rise[0] / (rise[0] - rise[1]);
        let (p, z) = ([u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t], from[0] + (from[1] - from[0]) * t);
        step([u, p], [from[0], z], [to[0], z], walls);
        step([p, v], [z, from[1]], [z, to[1]], walls);
        return;
    }
    let at = |p: [f64; 2], z: f64| [p[0], p[1], z];
    if rise[0].abs() > LEAST_STEP { walls.push([at(u, from[0]), at(u, to[0]), at(v, to[1])]); }
    if rise[1].abs() > LEAST_STEP { walls.push([at(u, from[0]), at(v, to[1]), at(v, from[1])]); }
}
