// SPDX-License-Identifier: MPL-2.0
//! Flat faces that a file gives the wrong way round (#16094).
//!
//! Some exporters that write an opening as a filled face of its own (`openings`) also get
//! the sense of an outline wrong. Such a face is drawn from behind. Two triangles of a solid
//! use the edge between them in opposite directions. Where both run the same way the edge
//! clashes, and a face that is wrong beside right ones clashes all round its rim.
//!
//! A right face among wrong ones does so too, so the loops of the file have to prove the
//! turn. They use every edge once in each direction. Within a part of the shell, the faces
//! that hang together over edges, their normals then point all out of the solid or all into
//! it. All flat faces of a part that clash all round are turned, or none is. They are if
//! - no edge of the mesh that a flat face of the shell has is used more than twice, where two
//!   bodies may touch, in the part,
//! - afterwards every flat face of the part is drawn along its normal, or every one against
//!   it, and
//! - a triangle of one of them lies in a side of the box round the whole solid and looks out
//!   of it, and none looks in, so that this way is outward.
//!
//! Where only round faces use an edge more than twice, a solid touches itself: the inside of a
//! tube ends at the corners of its outside (#14983). The file has an edge for each side there,
//! and its loops still tell the direction.
//!
//! Beyond a side of its box a solid has nothing. What lies in that side can only bound the
//! solid, from within the box. This holds if all of the solid is drawn. A curved face may be
//! drawn either way, so it says nothing.
//!
//! Far from zero two levels can have one number as `f32`, and the floor of a recess lies in
//! the side of the box as well. So the face has to be the outermost in the file too.
use super::facing::{Faced, Facing};
use crate::mesh_check::bits_zero_folded;
use rustc_hash::FxHashMap;
use std::ops::Range;

/// An edge of the mesh: how many triangles use it, whether one is of a flat face, and the faces
/// of the first two with their directions.
struct Edge {
    uses: u32,
    flat: bool,
    by: [(usize, bool); 2],
}

/// Which faces clash with others all round their rim, and which have an edge that is used more
/// than twice, by a flat face as well. Corners in one place, bit for bit, are one.
fn clash_all_round(positions: &[f32], indices: &[u32], faces: &[Range<usize>], facing: &Facing) -> (Vec<bool>, Vec<bool>) {
    let mut places = FxHashMap::default();
    let mut numbers = Vec::with_capacity(positions.len() / 3);
    for p in positions.chunks_exact(3) {
        let next = places.len() as u32;
        numbers.push(*places.entry(bits_zero_folded([p[0], p[1], p[2]])).or_insert(next));
    }
    let [mut clashes, mut fits, mut crowded] = [(); 3].map(|()| vec![false; faces.len()]);
    let mut edges: FxHashMap<(u32, u32), Edge> = FxHashMap::default();
    let mut more = Vec::new();
    for (face, (range, Faced { normal, .. })) in faces.iter().zip(facing).enumerate() {
        for t in indices[range.clone()].chunks_exact(3) {
            let [a, b, c] = [t[0], t[1], t[2]].map(|corner| numbers[corner as usize]);
            for (from, to) in [(a, b), (b, c), (c, a)].into_iter().filter(|(from, to)| from != to) {
                let by = (face, from < to);
                let ends = (from.min(to), from.max(to));
                let edge = edges.entry(ends).or_insert(Edge { uses: 0, flat: false, by: [by; 2] });
                edge.uses += 1;
                edge.flat |= normal.is_some();
                match edge.uses {
                    1 => {}
                    2 => edge.by[1] = by,
                    _ => more.push((ends, face)),
                }
            }
        }
    }
    for (ends, face) in more {
        crowded[face] |= edges[&ends].flat;
    }
    for Edge { uses, flat, by: [(one, forward), (other, along)] } in edges.into_values() {
        if uses > 2 {
            crowded[one] |= flat;
            crowded[other] |= flat;
        } else if uses == 2 && one != other && forward == along {
            (clashes[one], clashes[other]) = (true, true);
        } else if uses == 1 || one != other || forward == along {
            (fits[one], fits[other]) = (true, true);
        }
    }
    clashes.iter_mut().zip(fits).for_each(|(clashes, fits)| *clashes &= !fits);
    (clashes, crowded)
}

type Triangle = [[f32; 3]; 3];

/// Twice the area of a triangle seen along an axis, positive if it looks that way. Its sign is
/// exact.
fn seen_along(axis: usize, [a, b, c]: Triangle) -> f64 {
    let seen = |p: [f32; 3]| [1, 2].map(|k| f64::from(p[(axis + k) % 3]));
    geometry_predicates::orient2d(seen(a), seen(b), seen(c))
}

/// How the flat faces of a part are drawn once those that clash are turned.
#[derive(Clone, Copy, Default)]
struct Part {
    along: bool,
    against: bool,
    /// A triangle in a side of the box looks out of it.
    out: bool,
    /// One looks into it, or an edge of a flat face is used more than twice.
    stays: bool,
}

/// Turn the flat faces of a solid that are proven wrong: the last two corners of each of
/// their triangles change places. `faces` lists where the indices of each face lie. A face
/// over an opening has none.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn turn_back(positions: &[f32], indices: &mut [u32], faces: &[Range<usize>], facing: &Facing) {
    let (mut wrong, crowded) = clash_all_round(positions, indices, faces, facing);
    wrong.iter_mut().zip(facing).for_each(|(wrong, faced)| *wrong &= faced.normal.is_some());
    if !wrong.contains(&true) {
        return;
    }
    let corner = |i: u32| [0, 1, 2].map(|axis| positions[3 * i as usize + axis]);
    let (mut low, mut high) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    for p in indices.iter().map(|&i| corner(i)) {
        if !p.iter().all(|c| c.is_finite()) {
            return;
        }
        low = [0, 1, 2].map(|axis| low[axis].min(p[axis]));
        high = [0, 1, 2].map(|axis| high[axis].max(p[axis]));
    }
    let mut parts: FxHashMap<u32, Part> = FxHashMap::default();
    for (k, (range, Faced { part, normal, outermost })) in faces.iter().zip(facing).enumerate().filter(|(_, (range, _))| !range.is_empty()) {
        let triangles = || indices[range.clone()].chunks_exact(3).map(move |t| [corner(t[0]), corner(t[1]), corner(t[2])]);
        // A face without any area is as good as missing.
        if !triangles().any(|t| (0..3).any(|axis| seen_along(axis, t) != 0.0)) {
            return;
        }
        let part = parts.entry(*part).or_default();
        part.stays |= crowded[k];
        let Some(normal) = normal else { continue };
        let axis = normal.iamax();
        let drawn: f64 = triangles().map(|t| seen_along(axis, t)).sum();
        let along = drawn * normal[axis];
        if along == 0.0 || !along.is_finite() {
            return;
        }
        if (along > 0.0) != wrong[k] {
            part.along = true;
        } else {
            part.against = true;
        }
        for t in triangles() {
            let seen = seen_along(axis, t);
            for (side, outward) in [(low[axis], seen < 0.0), (high[axis], seen > 0.0)] {
                if seen == 0.0 || t.iter().any(|p| p[axis] != side) {
                    continue;
                }
                if outward == wrong[k] {
                    part.stays = true;
                } else if seen * drawn > 0.0 {
                    part.out |= *outermost;
                }
            }
        }
    }
    for ((range, Faced { part, .. }), _) in faces.iter().zip(facing).zip(wrong).filter(|(_, wrong)| *wrong) {
        if parts.get(part).is_some_and(|part| part.along != part.against && part.out && !part.stays) {
            indices[range.clone()].chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        }
    }
}

#[cfg(test)]
#[path = "turned_tests.rs"]
mod tests;
