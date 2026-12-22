// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Vertical faces. Pads, batters and the ground left around them cover every place
//! once, but they do not always meet at the same height. Wherever two neighbours
//! differ, a wall closes the step: along pads without a batter, between terraces,
//! and beside a batter that ends where the ground goes on.

use crate::earthworks_ground::{eval_tri_z, Tri3};
use crate::earthworks_index::PlaceIndex;
use crate::geom2d::cross_2d;
use crate::geom2d_clip::poly_area_2d_3d;

/// A step lower than this is f64 noise, in metres.
const LEAST_STEP: f64 = 1e-6;

/// How close to an edge a corner lies on it, in metres.
const ON_EDGE: f64 = 1e-6;

/// How far beside an edge its neighbour is looked up, in metres.
const BESIDE: f64 = 1e-5;

/// How much farther to look past slivers, in units of `BESIDE`.
const FURTHER: [f64; 4] = [1.0, 2.0, 5.0, 10.0];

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

    /// A split pad triangle needs an interior fan. A fan anchored at a corner
    /// would discard collinear segments on either edge incident to that corner.
    pub(crate) fn triangles(&self, pad: bool) -> impl Iterator<Item = Tri3> + '_ {
        let n = self.outline.len();
        let split = pad && n > 3;
        let centre = if split {
            let [a, b, c] = self.plane;
            [(a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0, a[2]]
        } else { self.outline[0] };
        let edges = if split { 0..n } else { 1..n - 1 };
        edges.map(move |k| [centre, self.outline[k], self.outline[(k + 1) % n]])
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
pub(crate) fn walls(
    faces: &mut [Face], made: usize, pad_count: usize, budget: &mut crate::earthworks_work::ClipBudget,
) -> Result<Vec<Tri3>, String> {
    let index = PlaceIndex::new(faces.len(), |i| faces[i].outline.iter().map(|p| [p[0], p[1]]).collect())?;
    let thin: Vec<bool> = faces.iter().map(Face::is_sliver).collect();
    let mut walls = Vec::new();
    // Keep the index and the neighbouring outlines immutable during the walk.
    let mut splits = vec![Vec::new(); pad_count];
    for (i, face) in faces[..made].iter().enumerate().filter(|&(i, _)| !thin[i]) {
        for k in 0..face.outline.len() {
            let (a, b) = (face.outline[k], face.outline[(k + 1) % face.outline.len()]);
            if i < pad_count { splits[i].push(a); }
            let (a, b) = ([a[0], a[1]], [b[0], b[1]]);
            let along = [b[0] - a[0], b[1] - a[1]];
            let length = along[0].hypot(along[1]);
            if length < ON_EDGE { continue; }
            let along_edge = index.along(a, b, FURTHER[3] * BESIDE, budget)?;
            budget.charge(along_edge.len(), 1)?;
            let mut stops = vec![(0.0, a), (length, b)];
            for p in along_edge.iter().flat_map(|&j| &faces[j].outline).map(|p| [p[0], p[1]]) {
                let at = ((p[0] - a[0]) * along[0] + (p[1] - a[1]) * along[1]) / length;
                if at > ON_EDGE && at < length - ON_EDGE && cross_2d(a, b, p).abs() <= ON_EDGE * length {
                    stops.push((at, p));
                }
            }
            stops.sort_by(|p, q| p.0.total_cmp(&q.0));
            stops.dedup_by(|p, q| p.0 - q.0 < ON_EDGE / 10.0);
            let mut previous_pad = false;
            for pair in stops.windows(2) {
                let (u, v) = (pair[0].1, pair[1].1);
                // A long edge passes many faces, and each section only a few of them.
                let section;
                let near = if stops.len() == 2 { &along_edge } else {
                    section = index.along(u, v, FURTHER[3] * BESIDE, budget)?;
                    budget.charge(section.len(), 1)?;
                    &section
                };
                let beside = |off: f64| {
                    let p = [(u[0] + v[0]) / 2.0 + along[1] / length * off, (u[1] + v[1]) / 2.0 - along[0] / length * off];
                    near.iter().copied().find(|&j| j != i && !thin[j] && faces[j].contains(p))
                };
                // Further out only past slivers.
                let neighbour = FURTHER.map(|far| far * BESIDE).into_iter().find_map(beside);
                // Both sides need the same endpoints, even when only the other
                // face emits the wall. Keep the pad's own elevation at each stop.
                let next_pad = neighbour.is_some_and(|j| j < pad_count);
                if i < pad_count && pair[0].0 > 0.0 && (previous_pad || next_pad) {
                    splits[i].push([u[0], u[1], face.plane[0][2]]);
                }
                previous_pad = next_pad;
                let Some(j) = neighbour else { continue };
                // Two new faces meet along an edge of each; one of them is enough.
                if j < i { continue; }
                let height = |j: usize, p| eval_tri_z(&faces[j].plane, p);
                let (Some(iu), Some(iv), Some(ju), Some(jv)) = (height(i, u), height(i, v), height(j, u), height(j, v)) else { continue };
                // Each end may meet further terraces. Use the same neighbours
                // as the plan walk, including faces incident at just a corner.
                if (iu - ju).abs() > LEAST_STEP || (iv - jv).abs() > LEAST_STEP {
                    budget.charge(2, near.len())?;
                    step([u, v], [iu, iv], [ju, jv], &mut |[a, b, tip]| {
                        let p = [a[0], a[1]];
                        let levels = near.iter().copied()
                            .filter(|&k| k != i && k != j && !thin[k] && faces[k].contains(p))
                            .filter_map(|k| height(k, p));
                        split_wall([a, b, tip], levels, &mut walls);
                    });
                }
            }
        }
    }
    for (face, outline) in faces.iter_mut().zip(splits) {
        if outline.len() > 3 { face.outline = outline; }
    }
    Ok(walls)
}

/// Split the directed vertical edge, keeping the opposite corner and winding.
fn split_wall([mut a, b, tip]: Tri3, levels: impl Iterator<Item = f64>, walls: &mut Vec<Tri3>) {
    let (low, high) = (a[2].min(b[2]), a[2].max(b[2]));
    let mut stops: Vec<_> = levels.filter(|&z| z > low + LEAST_STEP && z < high - LEAST_STEP).collect();
    stops.sort_unstable_by(f64::total_cmp);
    stops.dedup_by(|x, y| (*x - *y).abs() <= LEAST_STEP);
    if a[2] > b[2] { stops.reverse(); }
    for z in stops {
        let split = [a[0], a[1], z];
        walls.push([a, split, tip]);
        a = split;
    }
    walls.push([a, b, tip]);
}

/// Close the step from heights `from` up or down to `to`, along the line `u` to
/// `v`. `from` belongs to the face on the left of it. The wall faces the lower side.
/// Emit each triangle starting with its vertical edge.
fn step([u, v]: [[f64; 2]; 2], from: [f64; 2], to: [f64; 2], emit: &mut impl FnMut(Tri3)) {
    let rise = [to[0] - from[0], to[1] - from[1]];
    if rise.iter().all(|r| r.abs() <= LEAST_STEP) { return; }
    if rise[0].abs() > LEAST_STEP && rise[1].abs() > LEAST_STEP && (rise[0] > 0.0) != (rise[1] > 0.0) {
        let t = rise[0] / (rise[0] - rise[1]);
        let (p, z) = ([u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t], from[0] + (from[1] - from[0]) * t);
        step([u, p], [from[0], z], [to[0], z], emit);
        step([p, v], [z, from[1]], [z, to[1]], emit);
        return;
    }
    let at = |p: [f64; 2], z: f64| [p[0], p[1], z];
    if rise[0].abs() > LEAST_STEP { emit([at(u, from[0]), at(u, to[0]), at(v, to[1])]); }
    if rise[1].abs() > LEAST_STEP { emit([at(v, to[1]), at(v, from[1]), at(u, from[0])]); }
}
