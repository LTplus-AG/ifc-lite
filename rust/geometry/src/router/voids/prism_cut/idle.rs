// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings that have nothing left to remove: the hole they describe is
//! already in the host's own shape. Some exporters write a void twice, once
//! into the profile and once as an `IfcOpeningElement` (#964).
//!
//! Cutting one changes nothing at best. Its walls lie in the hole's walls, and
//! two such openings in one arrangement tore the slab of #14136.
//!
//! The rule looks along the opening's depth: no host triangle may project into
//! its footprint. A straight line through the footprint then meets no surface
//! of the host at all, so all of it is outside, over the host's whole
//! thickness. That also keeps an opening that merely stops in front of its
//! host: it is extended through, and has material to remove.
//!
//! Two callers use it. A host whose openings are all idle is finished
//! (`strategy::idle`), and so is one that has only cavities beside them
//! ([`super::sealed`]). Any other host is cut with all its openings: without
//! the idle ones the cut of the others is a different one, and in a few walls
//! it came out open where the full set did not.
//!
//! "Into" means deeper than the rounding of the stored coordinates. Every
//! undecided case counts as work to do, and is cut as before.

use super::super::aligned_bodies::shell as submesh;
use super::super::geom::parity::axis_line_crosses_mesh;
use super::super::{CutterKind, VoidContext};
use super::kit::{dot, V2, V3};
use super::plane2::{pip, seg_cross_param};
use super::profile::basis_from_depth;
use super::sealed::{indices_in_range, is_one_shell, shells_of, triangles_of};
use super::tjunction_close::closed_host;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh_check::{closed_enough_to_emit, edge_connected, Degenerate, EdgeLedger, VertexKey};
use crate::{Mesh, Point3, Vector3};
use std::borrow::Cow;

/// Where two walls can no longer be told from one because the coordinates are
/// stored this coarsely, nothing is decided.
const MAX_MARGIN: f64 = 1.0e-4;

/// Largest outline that is looked at. Its edges are compared with each other
/// and with every host triangle.
const MAX_EDGES: usize = 512;

/// Which openings of `ctx` have nothing to remove from `host`. `None` when all
/// of them have.
pub(in crate::router::voids) fn idle(host: &Mesh, ctx: &VoidContext) -> Option<Vec<bool>> {
    if !super::enabled() || !indices_in_range(host) {
        return None;
    }
    let idle: Vec<bool> = ctx.openings.iter().map(|opening| is_idle(opening, host)).collect();
    // A surface with a gap in it says nothing about what lies behind.
    if !idle.contains(&true) || !closed_enough_to_emit(host) {
        return None;
    }
    Some(idle)
}

/// The host with its seams closed, when it has openings and all of them are
/// [`idle`]. Ends at the first one that is not: most hosts have one.
pub(in crate::router::voids) fn all_idle<'a>(host: &'a Mesh, ctx: &VoidContext) -> Option<Cow<'a, Mesh>> {
    let done = super::enabled()
        && indices_in_range(host)
        && !ctx.openings.is_empty()
        && ctx.openings.iter().all(|opening| is_idle(opening, host));
    if done { closed_host(host) } else { None }
}

fn is_idle(opening: &CutterKind, host: &Mesh) -> bool {
    let Some(depth) = opening.cutter().depth() else { return false };
    let (lo, hi) = opening.cutter().world_bounds();
    let centre = Point3::from((lo.coords + hi.coords) * 0.5 - Vector3::from(host.origin));
    // Nearly every opening ends here, with one line through its middle.
    if axis_line_crosses_mesh(host, centre, &depth) || !reaches(host, lo, hi) {
        return false;
    }
    let shells = shells_of(opening, host.origin);
    let stored = opening.cutter().mesh().into_iter().chain(&shells).map(rounding).fold(rounding(host), f64::max);
    let margin = stored.max(SNAP_GRID);
    let d = V3::from(depth);
    let Some((u, v)) = basis_from_depth(d).filter(|_| margin <= MAX_MARGIN) else { return false };
    let seen = |p: V3| [dot(p, u), dot(p, v)];
    let host = triangles_of(host);
    !shells.is_empty()
        && shells.iter().all(|shell| {
            let footprint = footprint_of(shell, d, seen, margin);
            footprint.is_some_and(|footprint| !host.iter().any(|t| footprint.is_entered_by(&t.map(seen))))
        })
}

/// Four f32 steps at the largest stored coordinate.
pub(super) fn rounding(stored: &Mesh) -> f64 {
    let reach = stored.positions.iter().fold(0.0_f32, |far, c| far.max(c.abs()));
    4.0 * f64::from(reach) * f64::from(f32::EPSILON)
}

/// Whether the opening's box meets the host's. One that is clear of the host is
/// left to the stages, which skip it.
fn reaches(host: &Mesh, lo: Point3<f64>, hi: Point3<f64>) -> bool {
    let (min, max) = host.bounds();
    (0..3).all(|k| {
        hi[k] >= f64::from(min[k]) + host.origin[k] && lo[k] <= f64::from(max[k]) + host.origin[k]
    })
}

/// What a plain extrusion along `d` covers, `seen` along it. `None` for any
/// other shape: all of a closed shell's corners lie in two planes across `d`,
/// and all of its surface between them stands on the outline of its first face.
fn footprint_of(shell: &Mesh, d: V3, seen: impl Fn(V3) -> V2, margin: f64) -> Option<Footprint> {
    let triangles = triangles_of(shell);
    let along = || triangles.iter().flatten().map(|p| dot(*p, d));
    let (lo, hi) = along().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), w| (lo.min(w), hi.max(w)));
    let on = |w: f64, plane: f64| (w - plane).abs() <= margin;
    if hi - lo <= 4.0 * margin || !along().all(|w| on(w, lo) || on(w, hi)) || !is_one_shell(shell) {
        return None;
    }
    let lies_in = |t: &[V3; 3], plane: f64| t.iter().all(|p| on(dot(*p, d), plane));
    let first = shell.indices.chunks_exact(3).zip(&triangles).filter(|(_, t)| lies_in(t, lo));
    let first: Vec<u32> = first.flat_map(|(corners, _)| corners).copied().collect();
    let footprint = Footprint::new(&submesh(shell, &first), &seen, margin)?;
    let mut sides = triangles.iter().filter(|t| !lies_in(t, lo) && !lies_in(t, hi)).map(|t| t.map(&seen));
    let stands = |t: [V2; 3]| footprint.edges.iter().any(|edge| t.iter().all(|&p| distance(p, edge) <= margin));
    sides.all(stands).then_some(footprint)
}

/// The first face of the opening, seen along its depth.
struct Footprint {
    /// The outline, in no order.
    edges: Vec<[V2; 2]>,
    /// A point more than `margin` inside.
    interior: V2,
    margin: f64,
}

impl Footprint {
    /// `None` when the open sides are not the outline of the face: it is in
    /// pieces, folds over, or covers a place twice. Also when the part more than
    /// `margin` inside may be empty or in several pieces: a neck no wider than
    /// twice the margin, or parts that only share a corner.
    fn new(face: &Mesh, seen: impl Fn(V3) -> V2, margin: f64) -> Option<Self> {
        let key = VertexKey::BitsZeroFolded;
        let used = EdgeLedger::build(face, key, Degenerate::SkipEdge);
        if !edge_connected(face) || !used.each_direction_once() {
            return None;
        }
        let stored: Vec<[V3; 3]> = triangles_of(face);
        // In the order of the face's triangles: the ledger is only looked up.
        // Its keys are the stored f32s, which the cast gives back exactly.
        let mut edges: Vec<[V2; 2]> = Vec::new();
        for [a, b, c] in &stored {
            for (from, to) in [(a, b), (b, c), (c, a)] {
                let [Some(p), Some(q)] = [from, to].map(|p| key.point(p.map(|c| c as f32))) else { return None };
                if p != q && used.net(p, q) != 0 {
                    edges.push([seen(*from), seen(*to)]);
                }
            }
        }
        let face: Vec<[V2; 3]> = stored.iter().map(|t| t.map(&seen)).collect();
        let area = |t: &[V2; 3]| (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
        let largest = face.iter().max_by(|a, b| area(a).abs().total_cmp(&area(b).abs()))?;
        let folds_over = || face.iter().any(|t| area(t) * area(largest).signum() < 0.0);
        let interior = [0, 1].map(|k| (largest[0][k] + largest[1][k] + largest[2][k]) / 3.0);
        let has_neck = || {
            edges.iter().flatten().any(|p| {
                let ends_at = |edge: &&[V2; 2]| edge.contains(p);
                edges.iter().filter(ends_at).count() != 2
                    || edges.iter().any(|edge| !ends_at(&edge) && distance(*p, edge) <= 2.0 * margin)
            })
        };
        let cross = |[p, q]: &[V2; 2], [a, b]: &[V2; 2]| {
            ![a, b].iter().any(|c| *c == p || *c == q) && seg_cross_param(*p, *q, *a, *b).is_some()
        };
        let crosses_itself = || edges.iter().enumerate().any(|(i, edge)| edges[i + 1..].iter().any(|other| cross(edge, other)));
        let usable = (3..=MAX_EDGES).contains(&edges.len())
            && !folds_over()
            && !has_neck()
            && !crosses_itself()
            && edges.iter().all(|edge| distance(interior, edge) > margin);
        usable.then_some(Self { edges, interior, margin })
    }

    /// Whether a projected triangle reaches more than the margin inside. The
    /// inner part is one piece, so a triangle whose edges stay out of it either
    /// covers all of it or none.
    fn is_entered_by(&self, t: &[V2; 3]) -> bool {
        let clear = |k: usize| {
            let (lo, hi) = extent(self.edges.iter().flatten(), k);
            let (min, max) = extent(t.iter(), k);
            max <= lo + self.margin || min >= hi - self.margin
        };
        if clear(0) || clear(1) {
            return false;
        }
        pip(self.interior, t) || (0..3).any(|i| self.is_entered_along(t[i], t[(i + 1) % 3]))
    }

    /// Cut the segment where it crosses the outline and beside each corner it
    /// passes. A piece then lies wholly inside or outside, and an inner one
    /// stays within the margin only along a single edge.
    fn is_entered_along(&self, p: V2, q: V2) -> bool {
        let at = |s: f64| [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
        let mut cuts = vec![0.0, 1.0];
        for &[a, b] in &self.edges {
            cuts.extend(seg_cross_param(p, q, a, b));
            // Each corner is the end of two edges, whichever way they run.
            let beside = [a, b].map(|corner| (nearest_param(corner, &[p, q]), corner));
            cuts.extend(beside.iter().filter(|(s, corner)| gap(*corner, at(*s)) <= self.margin).map(|(s, _)| s));
        }
        cuts.sort_by(f64::total_cmp);
        cuts.windows(2).any(|piece| {
            let [from, to] = [at(piece[0]), at(piece[1])];
            self.contains(at((piece[0] + piece[1]) * 0.5))
                && !self.edges.iter().any(|edge| distance(from, edge).max(distance(to, edge)) <= self.margin)
        })
    }

    /// Even-odd over the outline, by the rule of [`pip`].
    fn contains(&self, [x, y]: V2) -> bool {
        let crosses = |[a, b]: &&[V2; 2]| {
            (a[1] > y) != (b[1] > y) && x < a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
        };
        self.edges.iter().filter(crosses).count() % 2 == 1
    }
}

fn extent<'a>(points: impl Iterator<Item = &'a V2>, k: usize) -> (f64, f64) {
    points.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| (lo.min(p[k]), hi.max(p[k])))
}

fn gap(p: V2, q: V2) -> f64 {
    // Not `hypot`: its last bit differs between native and wasm.
    ((p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1])).sqrt()
}

/// Where on `a→b` the point nearest to `p` lies, from 0 to 1.
fn nearest_param(p: V2, [a, b]: &[V2; 2]) -> f64 {
    let (e, w) = ([b[0] - a[0], b[1] - a[1]], [p[0] - a[0], p[1] - a[1]]);
    let length2 = e[0] * e[0] + e[1] * e[1];
    if length2 > 0.0 { ((w[0] * e[0] + w[1] * e[1]) / length2).clamp(0.0, 1.0) } else { 0.0 }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn distance(p: V2, edge: &[V2; 2]) -> f64 {
    let s = nearest_param(p, edge);
    gap(p, [0, 1].map(|k| edge[0][k] + (edge[1][k] - edge[0][k]) * s))
}

#[cfg(test)]
#[path = "idle_tests.rs"]
mod tests;
