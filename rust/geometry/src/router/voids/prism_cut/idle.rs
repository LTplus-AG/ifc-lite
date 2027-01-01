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
use super::super::flush::flush_band_at;
use super::super::geom::parity::axis_line_crosses_mesh;
use super::super::{CutterKind, VoidContext};
use super::kit::{dot, V2, V3};
use super::plane2::{pip, seg_cross_param};
use super::profile::basis_from_depth;
use super::sealed::{indices_in_range, is_one_shell, shells_of, triangles_of};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh_check::{closed_enough_to_emit, edge_connected, Degenerate, EdgeLedger, VertexKey};
use crate::{Mesh, Point3, Vector3};
use std::cmp::Ordering;

/// Where two walls can no longer be told from one because the coordinates are
/// stored this coarsely, nothing is decided.
const MAX_MARGIN: f64 = 1.0e-4;

/// Largest outline that is looked at. Its edges are compared with each other
/// and with every host triangle.
const MAX_EDGES: usize = 512;

/// Which openings of `ctx` have nothing to remove from `host`. `None` when all
/// of them have.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::router::voids) fn idle(host: &Mesh, ctx: &VoidContext) -> Option<Vec<bool>> {
    if !super::enabled() || !indices_in_range(host) { return None; }
    let mut flags = Vec::with_capacity(ctx.openings.len());
    let mut any = false;
    for opening in &ctx.openings {
        let is = is_idle(opening, host);
        any |= is;
        flags.push(is);
    }
    // A surface with a gap in it says nothing about what lies behind.
    if !any || !closed_enough_to_emit(host) { return None; }
    Some(flags)
}

/// Whether there are openings and none of them has anything to remove from this
/// host, at least one because its hole is already there. The others may miss the
/// host: every layer of a wall is given all the openings of the wall, also a
/// groove in the plaster on its other side (#15940).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::router::voids) fn all_idle(host: &Mesh, ctx: &VoidContext) -> bool {
    if !super::enabled() || !indices_in_range(host) { return false; }
    // Most hosts have an opening that ends this with one line through its middle.
    if ctx.openings.iter().any(|o| is_blocked(o, host) && !stops_short(o, host)) { return false; }
    let mut any = false;
    for opening in &ctx.openings {
        if !is_blocked(opening, host) && leaves_all(opening, host) {
            any |= reaches(host, opening);
        } else if !stops_short(opening, host) {
            return false;
        }
    }
    any && closed_enough_to_emit(host)
}

fn is_idle(opening: &CutterKind, host: &Mesh) -> bool {
    !is_blocked(opening, host) && reaches(host, opening) && leaves_all(opening, host)
}

/// Whether the line through the middle of the opening, along its depth, meets
/// the host. Nearly every opening with work to do is found here.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn is_blocked(opening: &CutterKind, host: &Mesh) -> bool {
    let Some(depth) = opening.cutter().depth() else { return true };
    let (lo, hi) = opening.cutter().world_bounds();
    let centre = Point3::from((lo.coords + hi.coords) * 0.5 - Vector3::from(host.origin));
    axis_line_crosses_mesh(host, centre, &depth)
}

/// Whether the opening ends before the host begins, or begins after it, along
/// its depth. It is not extended then: only one that ends between the two faces
/// of a host is (`synthesis::extend`), or one that is flush with a face. The gap
/// has to be wider than what counts as flush, also where the opening is stored:
/// moving it into the host's frame does not undo its rounding there.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn stops_short(opening: &CutterKind, host: &Mesh) -> bool {
    let Some(depth) = opening.cutter().depth() else { return false };
    let d = V3::from(depth);
    let shells = shells_of(opening, host.origin);
    let mut reach = 0.0_f64;
    if let Some(m) = opening.cutter().mesh() {
        for &c in &m.positions { reach = reach.max(f64::from(c).abs()); }
    }
    let mut span = |mesh: &Mesh| {
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in mesh.positions.chunks_exact(3) {
            let p = [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])];
            for c in p { reach = reach.max(c.abs()); }
            let w = dot(p, d);
            // A corner without a place can be anywhere.
            if !w.is_finite() { return (f64::NEG_INFINITY, f64::INFINITY); }
            lo = lo.min(w);
            hi = hi.max(w);
        }
        (lo, hi)
    };
    let (host_lo, host_hi) = span(host);
    let mut gap = f64::INFINITY;
    for shell in &shells {
        let (lo, hi) = span(shell);
        gap = gap.min((lo - host_hi).max(host_lo - hi));
    }
    !shells.is_empty() && gap.is_finite() && gap > flush_band_at(reach)
}

/// Whether no part of the host lies in front of, inside or behind the opening,
/// seen along its depth.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn leaves_all(opening: &CutterKind, host: &Mesh) -> bool {
    let Some(depth) = opening.cutter().depth() else { return false };
    let shells = shells_of(opening, host.origin);
    if shells.is_empty() { return false; }
    let mut stored = rounding(host);
    if let Some(m) = opening.cutter().mesh() { stored = stored.max(rounding(m)); }
    for s in &shells { stored = stored.max(rounding(s)); }
    let margin = stored.max(SNAP_GRID);
    let d = V3::from(depth);
    let Some((u, v)) = basis_from_depth(d) else { return false };
    if margin > MAX_MARGIN { return false; }
    let host_tris = triangles_of(host);
    for shell in &shells {
        let Some(footprint) = footprint_of(shell, d, u, v, margin) else { return false };
        for t in &host_tris {
            let proj = [project(t[0], u, v), project(t[1], u, v), project(t[2], u, v)];
            if footprint.is_entered_by(&proj) { return false; }
        }
    }
    true
}

#[inline]
fn project(p: V3, u: V3, v: V3) -> V2 { [dot(p, u), dot(p, v)] }

#[inline]
fn area2d(t: &[V2; 3]) -> f64 {
    (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])
}

/// Four f32 steps at the largest stored coordinate.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn rounding(stored: &Mesh) -> f64 {
    let mut reach = 0.0_f32;
    for &c in &stored.positions { reach = reach.max(c.abs()); }
    4.0 * f64::from(reach) * f64::from(f32::EPSILON)
}

/// Whether the opening's box meets the host's. A host that no opening meets is
/// left to the stages, which skip them.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn reaches(host: &Mesh, opening: &CutterKind) -> bool {
    let (lo, hi) = opening.cutter().world_bounds();
    let (min, max) = host.bounds();
    for k in 0..3 {
        if !(hi[k] >= f64::from(min[k]) + host.origin[k] && lo[k] <= f64::from(max[k]) + host.origin[k]) {
            return false;
        }
    }
    true
}

/// What a plain extrusion along `d` covers, projected onto `(u, v)`. `None` for any
/// other shape: all of a closed shell's corners lie in two planes across `d`,
/// and all of its surface between them stands on the outline of its first face.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn footprint_of(shell: &Mesh, d: V3, u: V3, v: V3, margin: f64) -> Option<Footprint> {
    let triangles = triangles_of(shell);
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for t in &triangles {
        for p in t { let w = dot(*p, d); lo = lo.min(w); hi = hi.max(w); }
    }
    if hi - lo <= 4.0 * margin { return None; }
    for t in &triangles {
        for p in t {
            let w = dot(*p, d);
            if (w - lo).abs() > margin && (w - hi).abs() > margin { return None; }
        }
    }
    if !is_one_shell(shell) { return None; }
    let lies_in = |t: &[V3; 3], plane: f64| {
        (dot(t[0], d) - plane).abs() <= margin
            && (dot(t[1], d) - plane).abs() <= margin
            && (dot(t[2], d) - plane).abs() <= margin
    };
    let mut first = Vec::new();
    for (corners, t) in shell.indices.chunks_exact(3).zip(&triangles) {
        if lies_in(t, lo) { first.extend_from_slice(corners); }
    }
    let footprint = Footprint::new(&submesh(shell, &first), u, v, margin)?;
    for t in &triangles {
        if lies_in(t, lo) || lies_in(t, hi) { continue; }
        let proj = [project(t[0], u, v), project(t[1], u, v), project(t[2], u, v)];
        let mut on_edge = false;
        for edge in &footprint.edges {
            if distance(proj[0], edge) <= margin
                && distance(proj[1], edge) <= margin
                && distance(proj[2], edge) <= margin
            { on_edge = true; break; }
        }
        if !on_edge { return None; }
    }
    Some(footprint)
}

/// The first face of the opening, seen along its depth.
struct Footprint {
    /// The outline, in no order.
    edges: Vec<[V2; 2]>,
    /// Precomputed 2D bounding box of `edges`.
    lo: V2,
    hi: V2,
    /// A point more than `margin` inside.
    interior: V2,
    margin: f64,
}

impl Footprint {
    /// `None` when the open sides are not the outline of the face: it is in
    /// pieces, folds over, or covers a place twice. Also when the part more than
    /// `margin` inside may be empty or in several pieces: a neck no wider than
    /// twice the margin, or parts that only share a corner.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn new(face: &Mesh, u: V3, v: V3, margin: f64) -> Option<Self> {
        let key = VertexKey::BitsZeroFolded;
        let used = EdgeLedger::build(face, key, Degenerate::SkipEdge);
        if !edge_connected(face) || !used.each_direction_once() { return None; }
        let stored = triangles_of(face);
        // In the order of the face's triangles: the ledger is only looked up.
        // Its keys are the stored f32s, which the cast gives back exactly.
        let mut edges: Vec<[V2; 2]> = Vec::new();
        for [a, b, c] in &stored {
            for (from, to) in [(a, b), (b, c), (c, a)] {
                let p = key.point([from[0] as f32, from[1] as f32, from[2] as f32])?;
                let q = key.point([to[0] as f32, to[1] as f32, to[2] as f32])?;
                if p != q && used.net(p, q) != 0 {
                    edges.push([project(*from, u, v), project(*to, u, v)]);
                }
            }
        }
        if !(3..=MAX_EDGES).contains(&edges.len()) { return None; }
        let mut best: Option<([V2; 3], f64)> = None;
        for t in &stored {
            let pt = [project(t[0], u, v), project(t[1], u, v), project(t[2], u, v)];
            let a = area2d(&pt);
            if best.is_none_or(|(_, ba)| a.abs().total_cmp(&ba.abs()) != Ordering::Less) {
                best = Some((pt, a));
            }
        }
        let (largest, largest_area) = best?;
        let sign = largest_area.signum();
        for t in &stored {
            let pt = [project(t[0], u, v), project(t[1], u, v), project(t[2], u, v)];
            if area2d(&pt) * sign < 0.0 { return None; }
        }
        let interior = [
            (largest[0][0] + largest[1][0] + largest[2][0]) / 3.0,
            (largest[0][1] + largest[1][1] + largest[2][1]) / 3.0,
        ];
        let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for edge in &edges {
            if !(distance(interior, edge) > margin) { return None; }
            for &p in edge {
                lo[0] = lo[0].min(p[0]); lo[1] = lo[1].min(p[1]);
                hi[0] = hi[0].max(p[0]); hi[1] = hi[1].max(p[1]);
                let mut deg = 0usize;
                for other in &edges {
                    if other[0] == p || other[1] == p { deg += 1; }
                    else if distance(p, other) <= 2.0 * margin { return None; }
                }
                if deg != 2 { return None; }
            }
        }
        for i in 0..edges.len() {
            let [p, q] = edges[i];
            for &[a, b] in &edges[i + 1..] {
                if a != p && a != q && b != p && b != q && seg_cross_param(p, q, a, b).is_some() {
                    return None;
                }
            }
        }
        Some(Self { edges, lo, hi, interior, margin })
    }

    /// Whether a projected triangle reaches more than the margin inside. The
    /// inner part is one piece, so a triangle whose edges stay out of it either
    /// covers all of it or none.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn is_entered_by(&self, t: &[V2; 3]) -> bool {
        for k in 0..2 {
            let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
            for p in t { min = min.min(p[k]); max = max.max(p[k]); }
            if max <= self.lo[k] + self.margin || min >= self.hi[k] - self.margin { return false; }
        }
        pip(self.interior, t)
            || self.is_entered_along(t[0], t[1])
            || self.is_entered_along(t[1], t[2])
            || self.is_entered_along(t[2], t[0])
    }

    /// Cut the segment where it crosses the outline and beside each corner it
    /// passes. A piece then lies wholly inside or outside, and an inner one
    /// stays within the margin only along a single edge.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn is_entered_along(&self, p: V2, q: V2) -> bool {
        let at = |s: f64| [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
        let mut cuts = vec![0.0, 1.0];
        for &[a, b] in &self.edges {
            if let Some(s) = seg_cross_param(p, q, a, b) { cuts.push(s); }
            for corner in [a, b] {
                let s = nearest_param(corner, &[p, q]);
                if gap(corner, at(s)) <= self.margin { cuts.push(s); }
            }
        }
        cuts.sort_by(f64::total_cmp);
        for i in 1..cuts.len() {
            let (s0, s1) = (cuts[i - 1], cuts[i]);
            if !self.contains(at((s0 + s1) * 0.5)) { continue; }
            let (from, to) = (at(s0), at(s1));
            let mut near_edge = false;
            for edge in &self.edges {
                if distance(from, edge).max(distance(to, edge)) <= self.margin { near_edge = true; break; }
            }
            if !near_edge { return true; }
        }
        false
    }

    /// Even-odd over the outline, by the rule of [`pip`].
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn contains(&self, [x, y]: V2) -> bool {
        let mut inside = false;
        for &[a, b] in &self.edges {
            if (a[1] > y) != (b[1] > y) && x < a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]) {
                inside = !inside;
            }
        }
        inside
    }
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

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn distance(p: V2, edge: &[V2; 2]) -> f64 {
    let s = nearest_param(p, edge);
    gap(p, [edge[0][0] + (edge[1][0] - edge[0][0]) * s, edge[0][1] + (edge[1][1] - edge[0][1]) * s])
}

#[cfg(test)]
#[path = "idle_tests.rs"]
mod tests;
