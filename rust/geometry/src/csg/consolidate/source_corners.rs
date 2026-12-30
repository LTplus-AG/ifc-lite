// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Put the two ends of a mitre's cut edge back on the positions the kernel gave
//! them.
//!
//! Each plane bucket is merged in its own 2D frame and lifted back to 3D. On a
//! sloped plane that round trip is not exact: a mitre face can return a corner
//! at `y = 0` as -3e-10, and be micrometres off where the bucket's first triangle
//! is a thin one. The neighbouring faces keep the exact value, so the edge
//! between them does not pair bit for bit (#15450).
//!
//! Only the ends of an edge whose crossing the rim weld merged into a corner are
//! repaired. A vertex counts as such an end by where it came from, not by where
//! it landed: the source vertex of its OWN face must be that end, and no other
//! vertex of the face may claim it. In the output it is known by its position and
//! its face's normal together, so a vertex another face, another shell or the
//! triangulation put at the same position stays where it is. Nor does a vertex move
//! to a position where its face already has one.
//! A result that does not close exactly is dropped.

use super::{buckets::Buckets, conform::PlanBucket, plane_merge::PlaneTri, ring_ops::{crossing_seam_ends, sort_indices}};
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh::Mesh;
use nalgebra::{Point2, Point3};

/// An emitted position by its bits, with one key for both signed zeros.
type Key = [u32; 3];
/// An output vertex by its position and its face's normal.
type Vertex = (Key, Key);

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn key(position: [f32; 3]) -> Key { position.map(|v| if v == 0.0 { 0 } else { v.to_bits() }) }
fn emitted(p: Point3<f64>) -> [f32; 3] { [p.x as f32, p.y as f32, p.z as f32] }

/// Where `emit_plans` puts ring point `p` of `plan`.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn lift(plan: &PlanBucket, p: Point2<f64>) -> Point3<f64> { plan.origin + plan.u_axis * p.x + plan.v_axis * p.y }
fn plan_normal(plan: &PlanBucket) -> Key { key(emitted(Point3::from(plan.normal))) }
fn vertex(plan: &PlanBucket, at: Point3<f64>) -> Vertex { (key(emitted(at)), plan_normal(plan)) }

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn vertex_at(p: &[f32], n: &[f32]) -> Vertex { (key([p[0], p[1], p[2]]), key([n[0], n[1], n[2]])) }

/// `ends` in order of x, preserving input order on ties (with `-0.0 == +0.0`).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn by_x(ends: &[[f32; 3]]) -> Vec<[f32; 3]> {
    let mut order: Vec<usize> = (0..ends.len()).collect();
    sort_indices(&mut order, &|a, b| (ends[a][0] + 0.0).total_cmp(&(ends[b][0] + 0.0)).then(a.cmp(&b)).is_lt());
    let mut sorted = Vec::with_capacity(ends.len());
    for idx in order { sorted.push(ends[idx]); }
    sorted
}

/// The source vertex nearest to `at`, within one grid step on each axis.
/// `None` where two are equally near.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn nearest_source(points: &[Point3<f64>], at: Point3<f64>) -> Option<Point3<f64>> {
    let mut best: Option<(f64, Point3<f64>, bool)> = None;
    for &source in points {
        let off = source - at;
        // Written so that a NaN offset is out of reach too.
        if !(off.x.abs() <= SNAP_GRID && off.y.abs() <= SNAP_GRID && off.z.abs() <= SNAP_GRID) { continue; }
        let off2 = off.norm_squared();
        match &mut best {
            Some((least, _, _)) if off2 > *least => {}
            Some((least, first, tied)) if off2 == *least => *tied |= *first != source,
            _ => best = Some((off2, source, false)),
        }
    }
    best.and_then(|(_, source, tied)| (!tied).then_some(source))
}

#[cfg(test)]
struct FaceSources(Vec<Point3<f64>>);
#[cfg(test)]
impl FaceSources {
    fn of(face: &[PlaneTri]) -> Self {
        tests::SOURCE_BUILDS.with(|count| count.set(count.get() + 1));
        let mut points = Vec::with_capacity(face.len() * 3);
        for tri in face { points.extend_from_slice(&tri.v); }
        Self(points)
    }
    fn nearest(&self, at: Point3<f64>) -> Option<Point3<f64>> { nearest_source(&self.0, at) }
}

/// Lazy per-bucket source vertices packed into one flat arena so the wasm32
/// bundle avoids a custom `Vec<Face>` drop-glue monomorphization.
struct Faces<'a> { slices: Vec<&'a [PlaneTri]>, ranges: Vec<u32>, arena: Vec<Point3<f64>> }

impl<'a> Faces<'a> {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn new(buckets: &'a Buckets) -> Self {
        let mut slices = Vec::with_capacity(buckets.len());
        for tris in buckets.values() { slices.push(tris.as_slice()); }
        Self { slices, ranges: vec![u32::MAX; buckets.len() * 2], arena: Vec::new() }
    }

    #[inline(never)]
    #[cfg_attr(target_arch = "wasm32", cold)]
    fn source(&mut self, bid: u32, at: Point3<f64>) -> Option<Point3<f64>> {
        let idx = bid as usize;
        let face = *self.slices.get(idx)?;
        let slot = idx * 2;
        if self.ranges[slot] == u32::MAX {
            #[cfg(test)]
            tests::SOURCE_BUILDS.with(|count| count.set(count.get() + 1));
            let start = self.arena.len() as u32;
            self.arena.reserve(face.len() * 3);
            for tri in face { self.arena.extend_from_slice(&tri.v); }
            (self.ranges[slot], self.ranges[slot + 1]) = (start, (face.len() * 3) as u32);
        }
        let (start, len) = (self.ranges[slot] as usize, self.ranges[slot + 1] as usize);
        nearest_source(&self.arena[start..start + len], at)
    }
}

/// Visit every ring point of `plan` as the pass emitted them: conformed or not.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn for_each_ring_point(plan: &PlanBucket, conformed: bool, visit: &mut dyn FnMut(Point2<f64>)) {
    for region in &plan.regions {
        let (outer, holes) = if conformed {
            (&region.outer_conformed, &region.holes_conformed)
        } else {
            (&region.outer, &region.holes)
        };
        for &p in outer { visit(p); }
        for hole in holes { for &p in hole { visit(p); } }
    }
}

#[cfg(test)]
fn ring_points(plan: &PlanBucket, conformed: bool) -> std::vec::IntoIter<Point2<f64>> {
    let mut points = Vec::new();
    for_each_ring_point(plan, conformed, &mut |p| points.push(p));
    points.into_iter()
}

/// How far an output vertex a repair could move, or pair with, lies from the end's
/// own emitted position: a grid step from each to their shared source, and room for
/// the rounding to f32, which passes the grid step some hundred metres out.
fn reach(at: f32) -> f32 { 3.0 * SNAP_GRID as f32 + 2.0 * f32::EPSILON * at.abs() }

/// The entries of `ends`, sorted by x, that lie within [`reach`] of `x` along x.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn beside(ends: &[[f32; 3]], x: f32) -> std::ops::Range<usize> {
    let (r, mut lo, mut hi) = (reach(x), 0, ends.len());
    let target = x - r;
    while lo < hi {
        let mid = lo + ((hi - lo) >> 1);
        if ends[mid][0] < target { lo = mid + 1; } else { hi = mid; }
    }
    let mut to = lo;
    while to < ends.len() && ends[to][0] <= x + r { to += 1; }
    lo..to
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn within_reach(a: [f32; 3], b: [f32; 3]) -> bool {
    (a[0] - b[0]).abs() <= reach(a[0])
        && (a[1] - b[1]).abs() <= reach(a[1])
        && (a[2] - b[2]).abs() <= reach(a[2])
}

/// Parallel seam-end arrays reusing already-monomorphized `Vec` element types.
struct Seams { plans: Vec<usize>, points: Vec<Point2<f64>> }
impl Seams { fn is_empty(&self) -> bool { self.plans.is_empty() } }

/// Whether some output vertex beside a seam end is not at that end's position.
/// Where all of them share it, a repair would move them together: the same edges
/// pair before and after, so nothing it does can close the output. One pass over
/// the positions settles that without an exact edge table (#15450).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn is_split(output: &Mesh, plans: &[PlanBucket], seams: &Seams) -> bool {
    let mut ends = Vec::with_capacity(seams.plans.len());
    for (&plan, &p) in seams.plans.iter().zip(&seams.points) { ends.push(emitted(lift(&plans[plan], p))); }
    let ends = by_x(&ends);
    let (Some(first), Some(last)) = (ends.first(), ends.last()) else { return false };
    let (low, high) = (first[0] - 2.0 * reach(first[0]), last[0] + 2.0 * reach(last[0]));
    for chunk in output.positions.chunks_exact(3) {
        if low <= chunk[0] && chunk[0] <= high {
            let p = [chunk[0], chunk[1], chunk[2]];
            let kp = key(p);
            for &end in &ends[beside(&ends, p[0])] {
                if within_reach(p, end) && kp != key(end) { return true; }
            }
        }
    }
    false
}

/// Positions to move and positions that must remain unoccupied share one sorted
/// binary-searched table (O(M log M) build, O(log M) lookup) with zero
/// `hashbrown` inlining and zero new `Vec` monomorphizations in wasm32.
/// Invalidating a move clears `has_to[slot]` without erasing `observed[slot]`.
#[derive(Default)]
struct Moves {
    pos: Vec<Key>, norm: Vec<Key>, has_to: Vec<bool>, to: Vec<[f32; 3]>,
    ring_points: Vec<usize>, observed: Vec<usize>,
}

impl Moves {
    fn is_empty(&self) -> bool { self.pos.is_empty() }

    fn push_raw(&mut self, vertex: Vertex, has_to: bool, to: [f32; 3]) {
        self.pos.push(vertex.0); self.norm.push(vertex.1); self.has_to.push(has_to); self.to.push(to);
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn propose(&mut self, from: Vertex, to: [f32; 3]) {
        self.push_raw(from, true, to);
        self.push_raw((key(to), from.1), false, [0.0; 3]);
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn finalize(&mut self) {
        let raw = self.pos.len();
        if raw == 0 { return; }
        let mut order: Vec<usize> = (0..raw).collect();
        sort_indices(&mut order, &|a, b| (self.pos[a], self.norm[a], a) < (self.pos[b], self.norm[b], b));
        let (mut pos, mut norm) = (Vec::with_capacity(raw), Vec::with_capacity(raw));
        let (mut has_to, mut to) = (Vec::<bool>::with_capacity(raw), Vec::with_capacity(raw));
        for idx in order {
            let v = (self.pos[idx], self.norm[idx]);
            if pos.last().copied().zip(norm.last().copied()) == Some(v) {
                let last = has_to.len() - 1;
                if !has_to[last] && self.has_to[idx] { (has_to[last], to[last]) = (true, self.to[idx]); }
            } else {
                pos.push(v.0); norm.push(v.1); has_to.push(self.has_to[idx]); to.push(self.to[idx]);
            }
        }
        let n = pos.len();
        (self.pos, self.norm, self.has_to, self.to) = (pos, norm, has_to, to);
        (self.ring_points, self.observed) = (vec![0; n], vec![0; n]);
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn slot(&self, vertex: Vertex) -> Option<usize> {
        let (mut lo, mut hi) = (0, self.pos.len());
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1);
            if (self.pos[mid], self.norm[mid]) < vertex { lo = mid + 1; } else { hi = mid; }
        }
        (lo < self.pos.len() && (self.pos[lo], self.norm[lo]) == vertex).then_some(lo)
    }
}

/// The ends of every edge that lost a crossing to its corner, by plan.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn crossing_seams(plans: &[PlanBucket]) -> Seams {
    let mut seams = Seams { plans: Vec::new(), points: Vec::new() };
    for (index, plan) in plans.iter().enumerate() {
        for region in &plan.regions {
            if region.outer_welded.is_empty() && region.holes_welded.iter().all(Vec::is_empty) { continue; }
            for p in crossing_seam_ends(&region.outer, &region.outer_welded) {
                seams.plans.push(index); seams.points.push(p);
            }
            for (ring, welded) in region.holes.iter().zip(&region.holes_welded) {
                for p in crossing_seam_ends(ring, welded) {
                    seams.plans.push(index); seams.points.push(p);
                }
            }
        }
    }
    seams
}

/// `ends` is sorted by x. A ring point farther than a grid step from every end
/// cannot have one as its source, so only the ones beside an end are looked up.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn proposed_moves(plans: &[PlanBucket], faces: &mut Faces<'_>, ends: &[[f32; 3]], conformed: bool) -> Moves {
    let mut moves = Moves::default();
    let mut claim_state: Vec<usize> = vec![0; ends.len()];
    let mut claim_pt: Vec<Point2<f64>> = vec![Point2::new(0.0, 0.0); ends.len()];
    let (mut claim_from, mut claim_to, mut claim_end) = (Vec::new(), Vec::new(), Vec::new());
    for (index, plan) in plans.iter().enumerate() {
        if (plan.bid as usize) >= faces.slices.len() { continue; }
        let (tag, normal) = ((index + 1) << 1, plan_normal(plan));
        for_each_ring_point(plan, conformed, &mut |p| {
            let at = lift(plan, p);
            let emitted_at = emitted(at);
            let near = beside(ends, emitted_at[0]);
            let (start, window) = (near.start, &ends[near]);
            if !window.iter().any(|&end| within_reach(emitted_at, end)) { return; }
            let Some(to) = faces.source(plan.bid, at).map(emitted) else { return };
            let to_key = key(to);
            let Some(offset) = window.iter().position(|&end| key(end) == to_key) else { return };
            let end = start + offset;
            if claim_state[end] >> 1 != index + 1 {
                claim_state[end] = tag;
                claim_pt[end] = p;
            } else if claim_pt[end] != p {
                claim_state[end] = tag | 1;
            }
            let from_key = key(emitted_at);
            if from_key != to_key {
                claim_from.push(from_key); claim_to.push(to); claim_end.push(end);
            }
        });
        for (i, &end) in claim_end.iter().enumerate() {
            if claim_state[end] == tag { moves.propose((claim_from[i], normal), claim_to[i]); }
        }
        claim_from.clear(); claim_to.clear(); claim_end.clear();
    }
    moves.finalize();
    moves
}

/// Check every occurrence, including other plans with the same emitted
/// position and normal. A missing source invalidates the whole move.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn verify_sources(plans: &[PlanBucket], faces: &mut Faces<'_>, conformed: bool, moves: &mut Moves) {
    for plan in plans {
        for_each_ring_point(plan, conformed, &mut |p| {
            let at = lift(plan, p);
            let Some(slot) = moves.slot(vertex(plan, at)) else { return };
            if !moves.has_to[slot] { return; }
            let to = moves.to[slot];
            moves.ring_points[slot] += 1;
            let source = faces.source(plan.bid, at);
            if source.map(emitted) != Some(to) {
                moves.has_to[slot] = false;
            }
        });
    }
}

/// Count both ends against the unmodified output, then save just the
/// displaced triples. A failed repair restores even the signs of zeros.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn apply(output: &mut Mesh, moves: &mut Moves) {
    let n = output.positions.len().min(output.normals.len()) / 3;
    for i in 0..n {
        let b = i * 3;
        if let Some(slot) = moves.slot(vertex_at(&output.positions[b..b + 3], &output.normals[b..b + 3])) {
            moves.observed[slot] += 1;
        }
    }
    let (mut undo_idx, mut undo_pos): (Vec<usize>, Vec<[f32; 3]>) = (Vec::new(), Vec::new());
    for i in 0..n {
        let b = i * 3;
        let from = vertex_at(&output.positions[b..b + 3], &output.normals[b..b + 3]);
        let Some(slot) = moves.slot(from) else { continue };
        if !moves.has_to[slot] { continue; }
        let to = moves.to[slot];
        if moves.observed[slot] == moves.ring_points[slot]
            && moves.slot((key(to), from.1)).is_some_and(|dest| moves.observed[dest] == 0)
        {
            undo_idx.push(b);
            undo_pos.push([output.positions[b], output.positions[b + 1], output.positions[b + 2]]);
            output.positions[b..b + 3].copy_from_slice(&to);
        }
    }
    if !undo_idx.is_empty() && !strict_closed_mesh(output) {
        for (b, original) in undo_idx.into_iter().zip(undo_pos) {
            output.positions[b..b + 3].copy_from_slice(&original);
        }
    }
}

/// Never inlined: the conform loops are inlined in `candidates::emit`, and more code
/// in it slowed them. The checks run from cheap to dear: seam ends, one pass over the
/// positions, the source vertices beside the ends, and exact closure only for an
/// output that has something to move.
#[inline(never)]
pub(super) fn reseat(mut output: Mesh, plans: &[PlanBucket], buckets: &Buckets, conformed: bool) -> Mesh {
    let seams = crossing_seams(plans);
    if seams.is_empty() || !is_split(&output, plans, &seams) { return output; }
    let mut faces = Faces::new(buckets);
    let mut ends = Vec::new();
    for (&index, &p) in seams.plans.iter().zip(&seams.points) {
        let plan = &plans[index];
        if let Some(to) = faces.source(plan.bid, lift(plan, p)).map(emitted) { ends.push(to); }
    }
    // Two plans can name one position. Every lookup takes the first of them.
    let ends = by_x(&ends);
    let mut moves = proposed_moves(plans, &mut faces, &ends, conformed);
    if !moves.is_empty() && !strict_closed_mesh(&output) {
        verify_sources(plans, &mut faces, conformed, &mut moves);
        apply(&mut output, &mut moves);
    }
    output
}

#[cfg(test)]
#[path = "source_corners_tests.rs"]
mod tests;
