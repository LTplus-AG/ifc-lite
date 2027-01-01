// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The authored planes behind the grid lines of an analytic cut.
//!
//! The cut decides on [`SNAP_GRID`]: which cells are solid, which faces merge and
//! whether it defers at all. Its corners then lie up to half a grid step off the
//! file, which is hundreds of cm³ on a wall. [`OwnPlanes`] holds what each face was
//! rounded from, so a finished and merged cut can be put back on those planes without
//! any of these decisions being taken again.
//!
//! All or nothing: either every face of the wall and of all its openings goes back to
//! the file, or the whole wall stays on the grid. Errors of the grid can cancel each
//! other, so moving some faces and not their partners can make a wall worse.
//!
//! The cut on the grid is the result, and [`Own`] goes along with it. `program::voids` finishes
//! and stores both, and keeps the one on the planes of the file only if it is better ([`Left`]).
//! The one on the grid stays beside it. The layers of the wall are made of that if they do not
//! come out well (`program::layers`), and a copy is compared with it again
//! (`router::voids::cut_cache`).

use super::SNAP_GRID;
use crate::csg::Plane;
use crate::math::aabb::Aabb3;
use crate::math::tol::F32_ULP_SCALE;
use crate::mesh_check::signed_volume;
use crate::{Mesh, Point3};
use std::ops::Range;

/// Why a wall stays on the grid.
pub(crate) type OnGrid = &'static str;

/// Up to here two ends are the same in the file (m), for a wall with these half-extents.
/// Above what `f64` rounds near the origin, and never so much that a face moved by it
/// changes the volume by more than 0.1 cm³.
pub(crate) fn same(half: &[f64; 3]) -> f64 {
    let [a, b, c] = *half;
    let largest = 4.0 * (a * b).max(b * c).max(a * c);
    (1.0e-7 / largest).min(1.0e-8)
}

/// Whether ends of openings that meet are one plane. Their common corners get one value, so
/// it has to be the value that either would store.
fn one_plane(a: f64, b: f64) -> bool {
    a as f32 == b as f32
}

/// How far one rounding to `f32` moves a corner of `mesh` at most (m), also after any turn:
/// half a step along each axis, at the distance of its furthest corner. What `f64` rounds
/// when the origin is turned is added.
pub(crate) fn rounding(mesh: &Mesh) -> f64 {
    let norm = |p: [f64; 3]| p.iter().map(|c| c * c).sum::<f64>().sqrt();
    let furthest = mesh.positions.chunks_exact(3).map(|p| norm([p[0], p[1], p[2]].map(f64::from))).fold(0.0, f64::max);
    3.0_f64.sqrt() * (0.5 * f64::from(f32::EPSILON) * furthest + 4.0 * f64::EPSILON * norm(mesh.origin))
}

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [Point3<f64>; 3]> + '_ {
    let corner = move |i: u32| {
        let at = i as usize * 3;
        Point3::from([0, 1, 2].map(|k| f64::from(mesh.positions[at + k])))
    };
    mesh.indices.chunks_exact(3).map(move |t| [corner(t[0]), corner(t[1]), corner(t[2])])
}

/// The least height of a triangle of `mesh` (m): zero if one has no area.
pub(crate) fn lowest(mesh: &Mesh) -> f64 {
    triangles(mesh).fold(f64::INFINITY, |least, [a, b, c]| {
        let longest = (b - a).norm().max((c - b).norm()).max((a - c).norm());
        let twice = (b - a).cross(&(c - a)).norm();
        least.min(if twice > 0.0 { twice / longest } else { 0.0 })
    })
}

/// The most that the corners added where `planes` split the edges of `own` and `on_grid`, which
/// have the same triangles, can change the two volumes together (m³). Each leaves its face by a
/// rounding, and by one more for each plane that split the edge before. The corners of a
/// triangle across an axis have one coordinate in common, which an added one keeps.
fn loss(own: &Mesh, on_grid: &Mesh, planes: &[Plane]) -> f64 {
    let oblique = |[a, b, c]: &[Point3<f64>; 3]| (0..3).all(|k| a[k] != b[k] || b[k] != c[k]);
    let area = |[a, b, c]: &[Point3<f64>; 3]| 0.5 * (b - a).cross(&(c - a)).norm();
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

/// One end of an opening.
struct Face {
    axis: usize,
    /// The grid line it was rounded to.
    line: f64,
    own: f64,
    /// Whether it is the upper end of its opening along `axis`.
    upper: bool,
    /// Its rectangle on the grid, along the two axes after `axis`.
    low: [f64; 2],
    high: [f64; 2],
}

impl Face {
    /// Whether the rectangles of two faces have a point in common.
    fn meets(&self, other: &Self) -> bool {
        (0..2).all(|k| self.low[k] <= other.high[k] && other.low[k] <= self.high[k])
    }

    fn same_sides(&self, other: &Self) -> bool {
        self.low == other.low && self.high == other.high
    }

    fn holds(&self, rest: [f64; 2]) -> bool {
        (0..2).all(|k| self.low[k] <= rest[k] && rest[k] <= self.high[k])
    }
}

/// See the module docs.
pub(crate) struct OwnPlanes {
    half: [f64; 3],
    /// See [`same`].
    same: f64,
    /// By axis, then line, then own plane.
    faces: Vec<Face>,
    /// Per axis the grid lines in ascending order, each with its faces. The first and
    /// the last one are the host's.
    lines: [Vec<(f64, Range<usize>)>; 3],
}

impl OwnPlanes {
    /// `grid`: the lines the host was cut on. `mesh`: the bounds of the host that was
    /// cut, `half`: its authored half-extents about the origin, and `rounding`: how far
    /// the two can be apart by `f32` storage alone. `openings`: the authored boxes,
    /// before any of them was joined, aligned or extended.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn of(
        grid: &[Vec<f64>; 3],
        mesh: &Aabb3,
        half: [f64; 3],
        rounding: f64,
        openings: &[([f64; 3], [f64; 3], usize)],
    ) -> Result<Self, OnGrid> {
        // Lines are at least two grid steps apart. A face of the host may leave its line
        // by half a step for the snap and half a step here, one of an opening by half a
        // step: their order is kept.
        let rounding = rounding.min(0.5 * SNAP_GRID);
        let stored = |k: usize| (mesh.min[k] + half[k]).abs() <= rounding && (mesh.max[k] - half[k]).abs() <= rounding;
        if !(0..3).all(stored) {
            return Err("the stored wall is not the box of the file");
        }
        let same = same(&half);
        let mut faces = Vec::with_capacity(6 * openings.len());
        for (min, max, _) in openings {
            if (0..3).any(|k| max[k] <= same - half[k] || min[k] >= half[k] - same) {
                continue; // beside the wall
            }
            let snapped = [min, max].map(|end| [0, 1, 2].map(|k| super::snap(end[k].max(mesh.min[k]).min(mesh.max[k]))));
            for axis in 0..3 {
                let [low, high] = [0, 1].map(|end| [1, 2].map(|k| snapped[end][(axis + k) % 3]));
                for (upper, own) in [(false, min[axis]), (true, max[axis])] {
                    faces.push(Face { axis, line: snapped[usize::from(upper)][axis], own, upper, low, high });
                }
            }
        }
        faces.sort_by(|a, b| a.axis.cmp(&b.axis).then(a.line.total_cmp(&b.line)).then(a.own.total_cmp(&b.own)));
        let lines = [0, 1, 2].map(|axis| {
            let on = |at: f64| {
                let start = faces.partition_point(|f| (f.axis, f.line) < (axis, at));
                start..start + faces[start..].iter().take_while(|f| f.axis == axis && f.line == at).count()
            };
            grid[axis].iter().map(|&at| (at, on(at))).collect::<Vec<_>>()
        });
        let own = Self { half, same, faces, lines };
        own.agree()?;
        Ok(own)
    }

    /// The least distance of two planes in the file (m). Each is off its line by half a grid
    /// step, and a face of the host by another half for its own storage.
    pub(crate) fn gap(&self) -> f64 {
        let apart = self.lines.iter().flat_map(|lines| lines.windows(2)).map(|two| two[1].0 - two[0].0);
        apart.fold(f64::INFINITY, f64::min) - 2.0 * SNAP_GRID
    }

    /// Whether every face can have its own plane at once.
    fn agree(&self) -> Result<(), OnGrid> {
        for face in &self.faces {
            let (lines, half) = (&self.lines[face.axis], self.half[face.axis]);
            let (Some(first), Some(last)) = (lines.first(), lines.last()) else { return Err("no grid") };
            if face.line == first.0 || face.line == last.0 {
                let past = if face.line == first.0 { -face.own } else { face.own };
                if past < half - self.same {
                    return Err("an opening ends just inside a face of the wall");
                }
                continue;
            }
            let same_end = |other: &Face| {
                other.axis == face.axis && face.meets(other) && one_plane(other.own, face.own)
            };
            match lines.iter().find(|line| line.0 == face.line) {
                // Faces that meet have corners in common.
                Some(line) => {
                    if !self.faces[line.1.clone()].iter().all(|other| !face.meets(other) || same_end(other)) {
                        return Err("openings that meet differ");
                    }
                }
                // Gone where two boxes with the same sides were joined: they have to touch
                // in the file too.
                None => {
                    let joined = |other: &Face| other.upper != face.upper && face.same_sides(other) && same_end(other);
                    if !self.faces.iter().any(joined) {
                        return Err("joined openings differ");
                    }
                }
            }
        }
        Ok(())
    }

    /// The corners `positions` of a cut made on the grid, on the authored planes.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn place(&self, positions: &[f32]) -> Result<Vec<f64>, OnGrid> {
        const OFF: OnGrid = "a corner lies on no grid line";
        let index = |axis: usize, c: f32| {
            // Lines are two steps apart, so at most one is within half a step. The
            // merge can return a corner a few f32 steps off its line.
            let (lines, c) = (&self.lines[axis], f64::from(c));
            let i = lines.partition_point(|line| line.0 < c - 0.5 * SNAP_GRID);
            lines.get(i).filter(|line| line.0 <= c + 0.5 * SNAP_GRID).map(|_| i).ok_or(OFF)
        };
        let mut placed = Vec::with_capacity(positions.len());
        for corner in positions.chunks_exact(3) {
            let on = [index(0, corner[0])?, index(1, corner[1])?, index(2, corner[2])?];
            for axis in 0..3 {
                let plane = if on[axis] == 0 {
                    -self.half[axis]
                } else if on[axis] + 1 == self.lines[axis].len() {
                    self.half[axis]
                } else {
                    let rest = [1, 2].map(|k| (axis + k) % 3).map(|other| self.lines[other][on[other]].0);
                    let faces = &self.faces[self.lines[axis][on[axis]].1.clone()];
                    // Beside every opening the corner only splits a face or an edge that
                    // runs across the line, so any plane of the line will do.
                    faces.iter().find(|face| face.holds(rest)).or(faces.first()).ok_or(OFF)?.own
                };
                placed.push(plane);
            }
        }
        Ok(placed)
    }
}

/// How far apart two volumes of `mesh` have to be before `f64` tells them apart (m³). Each
/// triangle adds less than the cube of the reach of the mesh about its middle.
fn unsure(mesh: &Mesh) -> f64 {
    let (low, high) = mesh.bounds();
    let reach = 0.5 * (high - low).map(f64::from).norm();
    4.0 * f64::EPSILON * (mesh.indices.len() / 3) as f64 * reach.powi(3)
}

/// A cut with its corners on the planes of the file.
#[derive(Clone)]
pub(crate) struct Own {
    pub(crate) mesh: Mesh,
    /// The volume in the file (m³).
    pub(crate) volume: f64,
    /// See [`OwnPlanes::gap`].
    pub(crate) gap: f64,
}

/// What is kept of a wall that left the grid.
#[derive(Clone)]
pub(crate) struct Left {
    /// The wall on the grid, finished and stored.
    pub(crate) on_grid: Mesh,
    /// The volume in the file (m³).
    pub(crate) volume: f64,
    /// See [`OwnPlanes::gap`].
    pub(crate) gap: f64,
}

impl Left {
    /// Whether `own`, as stored, closes and is better than `on_grid`, stored the same way:
    /// nothing can fall together when it is stored again, it has an origin if the other has
    /// one, and its volume is nearer to the file. Each corner is nearer, but far out the last rounding can move
    /// whole faces, and the errors of the grid can cancel each other. If the volumes are as
    /// good as each other the wall stays on the grid, unless the corners are the same too.
    pub(crate) fn compare(&self, own: &Mesh, on_grid: &Mesh) -> Result<(), OnGrid> {
        // Where it is cut, where it is placed, where a copy is moved to, and after the turn
        // into the frame of a site. Each time two corners can approach from both sides.
        let rounding = rounding(own);
        if self.gap <= 2.0 * 4.0 * rounding {
            return Err("two planes are too close");
        }
        // The first two have happened to these corners.
        if lowest(own) <= 2.0 * 2.0 * rounding {
            return Err("a triangle is too low");
        }
        if (own.origin == [0.0; 3]) != (on_grid.origin == [0.0; 3]) {
            return Err("only one of the two cuts is stored about an origin");
        }
        if own.indices != on_grid.indices {
            return Err("the wall gets other triangles");
        }
        if !closed(&[own]) {
            return Err("the stored wall does not close");
        }
        if own.positions == on_grid.positions && own.origin == on_grid.origin {
            return Ok(());
        }
        if self.nearer(own, on_grid) > unsure(own) { Ok(()) } else { Err("the stored volume is not nearer to the file") }
    }

    /// How much nearer to the file the volume of `own` is than that of `on_grid` (m³).
    fn nearer(&self, own: &Mesh, on_grid: &Mesh) -> f64 {
        let off = |mesh: &Mesh| (signed_volume(mesh).abs() - self.volume).abs();
        off(on_grid) - off(own)
    }

    /// Whether `own` is still the better one after it is split at `planes`.
    pub(crate) fn stays_nearer(&self, own: &Mesh, planes: &[Plane]) -> Result<(), OnGrid> {
        if self.nearer(own, &self.on_grid) > loss(own, &self.on_grid, planes) + unsure(own) {
            Ok(())
        } else {
            Err("the layers could take from the volume what the file's planes gave")
        }
    }
}

/// Whether `parts` close together, each edge used once in each direction.
pub(crate) fn closed(parts: &[&Mesh]) -> bool {
    crate::exact_topology::strict_closed(parts.iter().flat_map(|mesh| {
        mesh.indices.chunks_exact(3).map(move |t| {
            [t[0], t[1], t[2]].map(|i| {
                let at = i as usize * 3;
                [0, 1, 2].map(|k| mesh.origin[k] + f64::from(mesh.positions[at + k]))
            })
        })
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

/// Name the wall that stays on the grid and why, in diagnostic builds.
pub(crate) fn report(_element_id: u32, _reason: OnGrid) {
    crate::diag::diag_debug!(
        { element_id = _element_id, reason = _reason, "rectangular cut: the wall stays on the grid" }
        else {
            #[cfg(feature = "debug_geometry")]
            eprintln!("[ifc-lite][rect-on-grid] #{_element_id}: {_reason}");
        }
    );
}

/// The full comparison of two results of a wall, for tests.
#[cfg(test)]
pub(crate) mod same;

#[cfg(test)]
#[path = "own_planes/same_tests.rs"]
mod same_tests;

#[cfg(test)]
#[path = "own_planes_tests.rs"]
mod tests;
