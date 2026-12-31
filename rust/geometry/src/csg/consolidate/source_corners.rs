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

use super::{
    buckets::Buckets,
    conform::PlanBucket,
    plane_merge::PlaneTri,
    ring_ops::{crossing_seam_ends, sort_indices},
};
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh::Mesh;
use nalgebra::{Point2, Point3};

/// An emitted position by its bits, with one key for both signed zeros.
type Key = [u32; 3];

fn key(position: [f32; 3]) -> Key {
    position.map(|v| if v == 0.0 { 0 } else { v.to_bits() })
}

/// `ends` in order of x. Sorts plain integers, so that the engine does not carry
/// another copy of the library sort for this rare path.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn by_x(ends: &[[f32; 3]]) -> Vec<[f32; 3]> {
    let rank = |v: f32| {
        // One zero, and an integer order that agrees with `<`.
        let bits = (v + 0.0).to_bits();
        if bits >> 31 == 0 { bits | 1 << 31 } else { !bits }
    };
    let mut order = Vec::with_capacity(ends.len());
    for (i, end) in ends.iter().enumerate() { order.push(u64::from(rank(end[0])) << 32 | i as u64); }
    order.sort_unstable();
    let mut sorted = Vec::with_capacity(ends.len());
    for entry in order { sorted.push(ends[entry as u32 as usize]); }
    sorted
}

fn emitted(p: Point3<f64>) -> [f32; 3] {
    [p.x as f32, p.y as f32, p.z as f32]
}

/// Where `emit_plans` puts ring point `p` of `plan`.
fn lift(plan: &PlanBucket, p: Point2<f64>) -> Point3<f64> {
    plan.origin + plan.u_axis * p.x + plan.v_axis * p.y
}

/// The source vertices of one face. Only the few ring points beside a seam end are
/// looked up, so a plain list is cheaper than an index over the face.
struct FaceSources(Vec<Point3<f64>>);

impl FaceSources {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn of(face: &[PlaneTri]) -> Self {
        #[cfg(test)]
        tests::SOURCE_BUILDS.with(|count| count.set(count.get() + 1));
        let mut points = Vec::with_capacity(face.len() * 3);
        for tri in face { points.extend_from_slice(&tri.v); }
        Self(points)
    }

    /// The source vertex nearest to `at`, within one grid step on each axis.
    /// `None` where two are equally near.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn nearest(&self, at: Point3<f64>) -> Option<Point3<f64>> {
        let mut best: Option<(f64, Point3<f64>, bool)> = None;
        for &source in &self.0 {
            let off = source - at;
            // Written so that a NaN offset is out of reach too.
            if !off.iter().all(|v| v.abs() <= SNAP_GRID) {
                continue;
            }
            let off2 = off.norm_squared();
            match &mut best {
                Some((least, _, _)) if off2 > *least => {}
                Some((least, first, tied)) if off2 == *least => *tied |= *first != source,
                _ => best = Some((off2, source, false)),
            }
        }
        best.and_then(|(_, source, tied)| (!tied).then_some(source))
    }
}

/// Bucket IDs are dense in the source ordering. Keep the source list lazy:
/// a regrouped plan beyond the last bucket has no usable source.
struct Face<'a> {
    triangles: &'a [PlaneTri],
    sources: Option<FaceSources>,
}

impl Face<'_> {
    #[inline(never)]
    #[cfg_attr(target_arch = "wasm32", cold)]
    fn source(&mut self, at: Point3<f64>) -> Option<Point3<f64>> {
        self.sources.get_or_insert_with(|| FaceSources::of(self.triangles)).nearest(at)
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

/// An output vertex by its position and its face's normal.
type Vertex = (Key, Key);

fn vertex(plan: &PlanBucket, at: Point3<f64>) -> Vertex {
    (key(emitted(at)), key(emitted(Point3::from(plan.normal))))
}

/// Each seam end records the last plan to claim it and the unique claimant
/// within that plan. Two different points of the same face invalidate both.
#[derive(Clone, Copy)]
struct Claim {
    plan: usize,
    point: Option<Point2<f64>>,
}

/// How far an output vertex a repair could move, or pair with, lies from the end's
/// own emitted position: a grid step from each to their shared source, and room for
/// the rounding to f32, which passes the grid step some hundred metres out.
fn reach(at: f32) -> f32 {
    3.0 * SNAP_GRID as f32 + 2.0 * f32::EPSILON * at.abs()
}

/// The entries of `ends`, sorted by x, that lie within [`reach`] of `x` along x.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn beside(ends: &[[f32; 3]], x: f32) -> std::ops::Range<usize> {
    let r = reach(x);
    let from = ends.partition_point(|end| end[0] < x - r);
    let mut to = from;
    while to < ends.len() && ends[to][0] <= x + r { to += 1; }
    from..to
}

fn within_reach(a: [f32; 3], b: [f32; 3]) -> bool {
    (0..3).all(|k| (a[k] - b[k]).abs() <= reach(a[k]))
}

/// Whether some output vertex beside a seam end is not at that end's position.
/// Where all of them share it, a repair would move them together: the same edges
/// pair before and after, so nothing it does can close the output. One pass over
/// the positions settles that without an exact edge table (#15450).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn is_split(output: &Mesh, plans: &[PlanBucket], seams: &[(usize, Point2<f64>)]) -> bool {
    let mut ends = Vec::with_capacity(seams.len());
    for &(plan, p) in seams { ends.push(emitted(lift(&plans[plan], p))); }
    let ends = by_x(&ends);
    let (Some(first), Some(last)) = (ends.first(), ends.last()) else { return false };
    let (low, high) = (first[0] - 2.0 * reach(first[0]), last[0] + 2.0 * reach(last[0]));
    output.positions.chunks_exact(3).any(|p| {
        // Most of the output is not beside any end.
        low <= p[0] && p[0] <= high && {
            let p = [p[0], p[1], p[2]];
            ends[beside(&ends, p[0])].iter().any(|&end| within_reach(p, end) && key(p) != key(end))
        }
    })
}

/// Positions to move and positions that must remain unoccupied share one
/// table. Invalidating a move must never erase an observed occupant.
#[derive(Clone, Copy, Default)]
struct Entry {
    to: Option<[f32; 3]>,
    ring_points: usize,
    observed: usize,
}

/// Compact sorted AoS table keyed by emitted vertex (`O(M log M)` finalize,
/// `O(log M)` binary-search lookup), avoiding both quadratic scans and
/// `hashbrown` inlining in the wasm32 bundle.
#[derive(Default)]
struct Moves(Vec<(Vertex, Entry)>);

impl Moves {
    fn is_empty(&self) -> bool { self.0.is_empty() }

    fn propose(&mut self, from: Vertex, to: [f32; 3]) {
        self.0.push((from, Entry { to: Some(to), ring_points: 0, observed: 0 }));
        self.0.push(((key(to), from.1), Entry::default()));
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn finalize(&mut self) {
        let raw = self.0.len();
        if raw < 2 { return; }
        let mut order: Vec<usize> = (0..raw).collect();
        sort_indices(&mut order, &|a, b| (self.0[a].0, a) < (self.0[b].0, b));
        let mut compacted: Vec<(Vertex, Entry)> = Vec::with_capacity(raw);
        for idx in order {
            let (v, entry) = self.0[idx];
            if let Some((_, prev)) = compacted.last_mut().filter(|(pv, _)| *pv == v) {
                if prev.to.is_none() { prev.to = entry.to; }
            } else {
                compacted.push((v, entry));
            }
        }
        self.0 = compacted;
    }

    fn slot(&self, vertex: &Vertex) -> Option<usize> {
        let (mut lo, mut hi) = (0, self.0.len());
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1);
            if self.0[mid].0 < *vertex { lo = mid + 1; } else { hi = mid; }
        }
        (lo < self.0.len() && self.0[lo].0 == *vertex).then_some(lo)
    }

    fn get(&self, vertex: &Vertex) -> Option<&Entry> { self.slot(vertex).map(|i| &self.0[i].1) }

    fn get_mut(&mut self, vertex: &Vertex) -> Option<&mut Entry> {
        self.slot(vertex).map(|i| &mut self.0[i].1)
    }
}

/// The ends of every edge that lost a crossing to its corner, by plan.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn crossing_seams(plans: &[PlanBucket]) -> Vec<(usize, Point2<f64>)> {
    let mut seams = Vec::new();
    for (index, plan) in plans.iter().enumerate() {
        for region in &plan.regions {
            // Nearly every region of every emission stops here.
            if region.outer_welded.is_empty() && region.holes_welded.iter().all(Vec::is_empty) {
                continue;
            }
            for p in crossing_seam_ends(&region.outer, &region.outer_welded) { seams.push((index, p)); }
            for (ring, welded) in region.holes.iter().zip(&region.holes_welded) {
                for p in crossing_seam_ends(ring, welded) { seams.push((index, p)); }
            }
        }
    }
    seams
}

/// `ends` is sorted by x. A ring point farther than a grid step from every end
/// cannot have one as its source, so only the ones beside an end are looked up.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn proposed_moves(
    plans: &[PlanBucket],
    faces: &mut [Face<'_>],
    ends: &[[f32; 3]],
    conformed: bool,
) -> Moves {
    let mut moves = Moves::default();
    let mut end_claims = vec![Claim { plan: 0, point: None }; ends.len()];
    let mut claims = Vec::new();
    for (index, plan) in plans.iter().enumerate() {
        let Some(face) = faces.get_mut(plan.bid as usize) else { continue };
        for_each_ring_point(plan, conformed, &mut |p| {
            let at = lift(plan, p);
            let emitted_at = emitted(at);
            let near = beside(ends, emitted_at[0]);
            let start = near.start;
            let window = &ends[near];
            if !window.iter().any(|&end| within_reach(emitted_at, end)) { return; }
            let Some(to) = face.source(at).map(emitted) else { return };
            let Some(offset) = window.iter().position(|&end| key(end) == key(to)) else { return };
            let end = start + offset;
            let claim = &mut end_claims[end];
            // One-based so zero means unclaimed, including on the first plan.
            if claim.plan != index + 1 {
                claim.plan = index + 1;
                claim.point = Some(p);
            } else if claim.point != Some(p) {
                claim.point = None;
            }
            let from = vertex(plan, at);
            if from.0 != key(to) { claims.push((from, to, end)); }
        });
        for (from, to, end) in claims.drain(..) {
            if end_claims[end].point.is_some() { moves.propose(from, to); }
        }
    }
    moves.finalize();
    moves
}

/// Check every occurrence, including other plans with the same emitted
/// position and normal. A missing source invalidates the whole move.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn verify_sources(plans: &[PlanBucket], faces: &mut [Face<'_>], conformed: bool, moves: &mut Moves) {
    for plan in plans {
        for_each_ring_point(plan, conformed, &mut |p| {
            let at = lift(plan, p);
            let Some(entry) = moves.get_mut(&vertex(plan, at)) else { return };
            let Some(to) = entry.to else { return };
            entry.ring_points += 1;
            let source = faces.get_mut(plan.bid as usize).and_then(|face| face.source(at));
            if source.map(emitted) != Some(to) {
                entry.to = None;
            }
        });
    }
}

fn vertex_at(position: &[f32], normal: &[f32]) -> Vertex {
    let triple = |v: &[f32]| key([v[0], v[1], v[2]]);
    (triple(position), triple(normal))
}

/// Count both ends against the unmodified output, then save just the
/// displaced triples. A failed repair restores even the signs of zeros.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn apply(output: &mut Mesh, moves: &mut Moves) {
    for (p, n) in output.positions.chunks_exact(3).zip(output.normals.chunks_exact(3)) {
        if let Some(entry) = moves.get_mut(&vertex_at(p, n)) { entry.observed += 1; }
    }
    let mut undo = Vec::new();
    let positions = output.positions.chunks_exact_mut(3);
    for (i, (p, n)) in positions.zip(output.normals.chunks_exact(3)).enumerate() {
        let from = vertex_at(p, n);
        let Some(entry) = moves.get(&from) else { continue };
        let Some(to) = entry.to else { continue };
        if entry.observed == entry.ring_points
            && moves.get(&(key(to), from.1)).is_some_and(|dest| dest.observed == 0)
        {
            undo.push((3 * i, [p[0], p[1], p[2]]));
            p.copy_from_slice(&to);
        }
    }
    if !undo.is_empty() && !strict_closed_mesh(output) {
        for (i, original) in undo { output.positions[i..i + 3].copy_from_slice(&original); }
    }
}

/// Never inlined: the conform loops are inlined in `candidates::emit`, and more code
/// in it slowed them. The checks run from cheap to dear: seam ends, one pass over the
/// positions, the source vertices beside the ends, and exact closure only for an
/// output that has something to move.
#[inline(never)]
pub(super) fn reseat(mut output: Mesh, plans: &[PlanBucket], buckets: &Buckets, conformed: bool) -> Mesh {
    let seams = crossing_seams(plans);
    if seams.is_empty() || !is_split(&output, plans, &seams) {
        return output;
    }
    let mut faces = Vec::with_capacity(buckets.len());
    for triangles in buckets.values() { faces.push(Face { triangles, sources: None }); }
    let mut ends = Vec::new();
    for (index, p) in seams {
        let plan = &plans[index];
        let source = faces.get_mut(plan.bid as usize).and_then(|face| face.source(lift(plan, p)));
        if let Some(to) = source.map(emitted) { ends.push(to); }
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
