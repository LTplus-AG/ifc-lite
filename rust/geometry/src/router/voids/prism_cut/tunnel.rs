// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Round openings across flat host faces, all in one step (#16016).
//!
//! The prism cut takes one opening at a time and splits the host triangles its
//! predecessors left, so its cost grows with the square of the openings and of
//! their corners. It also refuses an outline of more than 60 corners: its limit
//! of 120 counts a section that holds two points per corner. Past it, a round
//! window went to the exact kernel.
//!
//! An opening that runs straight across the host's flat faces needs neither.
//! Each face is triangulated once, with the outlines of all its openings as
//! holes, and each outline gets its walls, and a floor where it ends in the
//! material. Every other host triangle stays as it is, up to a few float steps
//! at its seams, so the host need not be an extrusion: the gable walls of
//! AC20-FZK-Haus have mitred ends and clipped tops.
//!
//! * The opening may lean against the faces, as a shaft in a sloped roof does.
//! * Openings that overlap, touch in a corner, or are written twice, are cut
//!   along their common outline if they cross the same faces.
//! * One that reaches over the edge, like an arched door on the base of a wall,
//!   changes the outline of a host that is a straight sweep itself.
//!
//! An opening is taken only when all of this is certain, and nothing is
//! estimated then: the outline is the file's, moved along the opening onto the
//! face. Every other opening comes back as a residual for the stages after:
//! a curved host, a recess over the edge, a corner on another opening's edge,
//! or a host that would fall in two.

use super::super::{geom::opening_mesh_thinnest_axis_dir, CutterKind, VoidContext};
use super::kit::{cross, norm, normalize, sub, V2, V3};
use super::plane2::pip;
use super::ptri::{mesh_from_ptris, ptris_from_mesh, PTri};
use super::{finish, record_cut, vertex_dedup::dedup_cut_vertices_within};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::aabb::Aabb3;
use crate::math::tol::MIN_SIN_THETA;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, Key3, VertexKey};
use crate::router::GeometryRouter;
use rustc_hash::FxHashSet;

mod build;
mod joined;
mod outline;
use build::{around, triangulate, walls};
use joined::joined;
use outline::{faces, Face, Ring, Solid, Tunnel, View};

/// The fewest corners that outline thinning ever looked at. A host without such
/// an opening keeps its route.
const ROUND_CORNERS: usize = 24;
/// Directions tried per host.
const MAX_DIRECTIONS: usize = 3;
/// Room an opening needs to the edges of its faces, to other host triangles and
/// to other openings, in metres: the margin of the prism cut's overlap veto.
/// Closer openings are cut along their common outline.
const GAP: f64 = 0.001;
/// How far a corner of the host may move to close a seam, in metres. Farther out
/// than 200 m, four float steps are more than this, and soon as wide as a real
/// gap between two layers.
const SEAM: f64 = 0.0001;

/// Cut the round openings of `ctx` that qualify, and the other openings that
/// run along with them. `None` leaves the host to the prism cut.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::router::voids) fn try_cut(
    host: &Mesh,
    ctx: &VoidContext,
    min_volume: f64,
) -> Option<(Mesh, Option<VoidContext>)> {
    let openings = &ctx.merged_openings;
    let mut host = std::borrow::Cow::Borrowed(host);
    let mut tried: Vec<V3> = Vec::new();
    for op in openings {
        let Some((mesh, depth)) = op.cutter().mesh_cutter() else { continue };
        if mesh.triangle_count() < 4 * ROUND_CORNERS - 4 {
            continue;
        }
        let dir = depth.unwrap_or_else(|| opening_mesh_thinnest_axis_dir(mesh));
        let Some(dir) = normalize([dir.x, dir.y, dir.z]) else { continue };
        if tried.iter().any(|&t| norm(cross(t, dir)) < MIN_SIN_THETA) {
            continue;
        }
        if tried.is_empty() {
            // Only whole triangles of finite points can be joined.
            ptris_from_mesh(&host)?;
            if let Some(joined) = join_seams(&host) {
                host = std::borrow::Cow::Owned(joined);
            }
        } else if tried.len() == MAX_DIRECTIONS {
            break;
        }
        tried.push(dir);
        let mut left = (0..openings.len()).collect();
        if let Some(mesh) = cut_along(&host, openings, &mut left, dir, min_volume, false) {
            record_cut(openings.len() - left.len(), left.len());
            return Some((mesh, VoidContext::residual(openings, &left)));
        }
    }
    None
}

/// A clipped host arrives with seams a few float steps apart. Its own triangles
/// stay, so they have to be joined first. Only the corners of open edges move,
/// and by no more than [`SEAM`]. `None` if the host has no such edge.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn join_seams(host: &Mesh) -> Option<Mesh> {
    let ledger = EdgeLedger::build(host, VertexKey::Bits, Degenerate::SkipTriangle);
    let open: FxHashSet<Key3> = ledger.unbalanced().flat_map(|(a, b, _)| [a, b]).collect();
    if open.is_empty() {
        return None;
    }
    let mut fixed = Mesh::new();
    for &i in &host.indices {
        let p = [0, 1, 2].map(|k| host.positions[3 * i as usize + k]);
        if VertexKey::Bits.point(p).is_some_and(|key| !open.contains(&key)) {
            fixed.positions.extend(p);
        }
    }
    Some(dedup_cut_vertices_within(host, &fixed, false, SEAM))
}

/// Cut along one direction, and keep in `left` the openings this did not cut.
/// `any_round` says that a round opening is cut already: openings over the edge
/// go first, and then the rest from what they left.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn cut_along(
    host: &Mesh,
    openings: &[CutterKind],
    left: &mut Vec<usize>,
    dir: V3,
    min_volume: f64,
    mut any_round: bool,
) -> Option<Mesh> {
    let tris = ptris_from_mesh(host)?;
    let solid = Solid::new(&tris, [0.0; 3]);
    let view = View::new(&solid, dir)?;
    let mut scene = Scene { faces: faces(&view, &solid)?, seen: Vec::with_capacity(tris.len()), view, solid };
    for t in &tris {
        scene.seen.push(scene.view.shadow(&t.p));
    }
    let mut shadows = Vec::with_capacity(left.len());
    let mut tunnels = Vec::with_capacity(left.len());
    for &i in left.iter() {
        let solid = solid_of(&openings[i], host.origin)?;
        shadows.push(scene.view.shadow(&solid.points));
        let large = |t: &Tunnel| scene.view.area(&t.rings) * (t.hi[0] - t.lo[1]) >= min_volume;
        tunnels.push(Tunnel::new(&scene.view, &solid).filter(|t| t.rings.len() == 1 && large(t)));
    }
    let mut out: Vec<PTri> = Vec::new();
    let mut residual = Vec::new();
    // Openings that no face holds, and their outlines.
    let mut over = (Vec::new(), Vec::new());
    let mut whole = None;
    let mut volume = 0.0;
    for group in groups(&shadows) {
        crate::progress::tick();
        let mut outlines = Vec::with_capacity(group.len());
        for &i in &group {
            outlines.extend(tunnels[i].iter().flat_map(|t| t.rings.iter().cloned()));
        }
        if outlines.len() < group.len() {
            residual.extend(group);
        } else if let Some((stops, rings)) = scene.group_stops(&tunnels, &shadows, &group, &outlines) {
            any_round |= rings.iter().any(|ring| ring.len() >= ROUND_CORNERS);
            for pair in stops.chunks_exact(2) {
                volume += scene.view.area(&rings) * (pair[1].at - pair[0].at);
                scene.pierce(&rings, pair, &mut out)?;
            }
        } else {
            let whole = whole.get_or_insert_with(|| Tunnel::new(&scene.view, &scene.solid));
            let edge = scene.view.shadow(&scene.solid.points);
            let through = |&i: &usize| {
                let crosses = |(host, t): (&Tunnel, &Tunnel)| t.crosses(host.lo[0], host.hi[1]);
                edge.overlaps(&shadows[i]) && whole.as_ref().zip(tunnels[i].as_ref()).is_some_and(crosses)
            };
            if group.iter().all(through) {
                over.0.extend(group);
                over.1.extend(outlines);
            } else {
                residual.extend(group);
            }
        }
    }
    if let (Some(Some(whole)), false) = (whole, over.0.is_empty()) {
        if let Some(host) = around(&scene.view, &whole, &over.1, host) {
            let mut rest: Vec<usize> = (0..left.len()).filter(|i| !over.0.contains(i)).map(|i| left[i]).collect();
            let any_round = over.1.iter().any(|ring| ring.len() >= ROUND_CORNERS);
            let cut = cut_along(&host, openings, &mut rest, dir, min_volume, any_round)?;
            *left = rest;
            return Some(cut);
        }
        residual.extend(over.0);
    }
    if !any_round {
        return None;
    }
    let mut kept = vec![true; tris.len()];
    for face in scene.faces.iter().filter(|face| face.tris.is_empty() || !face.holes.is_empty()) {
        crate::progress::tick();
        face.tris.iter().for_each(|&t| kept[t] = false);
        triangulate(&scene.view, face, &mut out)?;
    }
    for (t, _) in tris.iter().zip(kept).filter(|(_, kept)| *kept) {
        out.push(t.clone());
    }
    let last = residual.is_empty();
    let boundary = crate::csg::ConsolidationBoundary::Established;
    let (mesh, closed) = finish::finish_prism_cut(mesh_from_ptris(&out, host), host, boundary, last)?;
    if !closed || !super::checks::result_volume_within_bounds(host, &mesh, volume) {
        return None;
    }
    residual.sort_unstable();
    *left = residual.into_iter().map(|i| left[i]).collect();
    Some(mesh)
}

/// The triangles of an opening in the host's frame.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn solid_of(op: &CutterKind, origin: V3) -> Option<Solid> {
    let owned;
    let mesh = match op.cutter().mesh_cutter() {
        None => {
            let (lo, hi) = op.cutter().world_bounds();
            owned = GeometryRouter::make_box_mesh(lo, hi);
            &owned
        }
        Some((mesh, _)) => mesh,
    };
    let shift = sub(mesh.origin, origin);
    if !norm(shift).is_finite() {
        return None;
    }
    Some(Solid::new(&ptris_from_mesh(mesh)?, shift))
}

/// The openings in groups that come closer than [`GAP`] to one another. Their
/// cuts would share a face or an edge.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn groups(shadows: &[Aabb3]) -> Vec<Vec<usize>> {
    let mut taken = vec![false; shadows.len()];
    let mut groups = Vec::new();
    for first in 0..shadows.len() {
        let mut group = Vec::new();
        if !std::mem::replace(&mut taken[first], true) {
            group.push(first);
        }
        let mut done = 0;
        while done < group.len() {
            let reach = padded(&shadows[group[done]]);
            for i in first..shadows.len() {
                if !taken[i] && reach.overlaps(&shadows[i]) {
                    taken[i] = true;
                    group.push(i);
                }
            }
            done += 1;
        }
        if done > 0 {
            groups.push(group);
        }
    }
    groups
}

fn padded(shadow: &Aabb3) -> Aabb3 {
    Aabb3 { min: shadow.min.map(|c| c - GAP), max: shadow.max.map(|c| c + GAP) }
}

/// Where an opening crosses a host face, or ends in the material (`face` is
/// `None`). `along` is the side of the face: it looks along the opening.
#[derive(PartialEq)]
struct Stop {
    at: f64,
    along: bool,
    face: Option<usize>,
}

/// The host as its openings see it.
struct Scene {
    view: View,
    solid: Solid,
    /// Each host triangle's shadow.
    seen: Vec<Aabb3>,
    faces: Vec<Face>,
}

impl Scene {
    /// The stops that all openings of a group share, and their common outline.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn group_stops(
        &self,
        tunnels: &[Option<Tunnel>],
        shadows: &[Aabb3],
        group: &[usize],
        outlines: &[Ring],
    ) -> Option<(Vec<Stop>, Vec<Ring>)> {
        let mut shared = None;
        for &i in group {
            let stops = self.stops(tunnels[i].as_ref()?, &padded(&shadows[i]))?;
            match &shared {
                None => shared = Some(stops),
                Some(first) if *first == stops => {}
                Some(_) => return None,
            }
        }
        Some((shared?, joined(&self.view, outlines)?))
    }

    /// The stops of `t` in order: into the material and out of it, by turns.
    /// `None` if any other host triangle is within reach, or the turns do not
    /// match.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn stops(&self, t: &Tunnel, reach: &Aabb3) -> Option<Vec<Stop>> {
        let first = self.view.seen(&t.rings[0])[0];
        // A floor lies as the faces do.
        let floor = |[lo, hi]: [f64; 2], along| (hi - lo <= SNAP_GRID).then_some(Stop { at: lo, along, face: None });
        let mut stops: Vec<Stop> = Vec::new();
        for (f, face) in self.faces.iter().enumerate() {
            let within = face.rings.iter().filter(|ring| pip(first, &self.view.seen(ring))).count() % 2 == 1;
            if within && t.crosses(face.at, face.at) {
                // Two leaves that touch: out of the first, then into the second.
                let before = |s: &Stop| s.at < face.at || (s.at == face.at && s.along >= face.along);
                let place = stops.iter().take_while(|s| before(s)).count();
                stops.insert(place, Stop { at: face.at, along: face.along, face: Some(f) });
            }
        }
        for (i, shadow) in self.seen.iter().enumerate() {
            let crossed = |s: &Stop| s.face.is_some_and(|f| self.faces[f].tris.binary_search(&i).is_ok());
            if reach.overlaps(shadow)
                && !stops.iter().any(crossed)
                && meets(&self.view.seen(&self.solid.corners(i)), reach)
            {
                return None;
            }
        }
        if stops.first()?.along {
            stops.insert(0, floor(t.lo, false)?);
        }
        if !stops.last()?.along {
            stops.push(floor(t.hi, true)?);
        }
        let by_turns = |pair: &[Stop]| !pair[0].along && pair[1].along && pair[1].at - pair[0].at >= GAP;
        // Layers that overlap leave an odd one.
        (stops.len().is_multiple_of(2) && stops.chunks_exact(2).all(by_turns)).then_some(stops)
    }

    /// Take what `rings` enclose out of the material between two stops.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn pierce(&mut self, rings: &[Ring], pair: &[Stop], out: &mut Vec<PTri>) -> Option<()> {
        let [front, back] = [&pair[0], &pair[1]].map(|s| self.view.onto(rings, s.at));
        walls(&front, &back, out)?;
        for (stop, rings) in pair.iter().zip([front, back]) {
            match stop.face {
                Some(f) => self.faces[f].holes.extend(rings),
                // The floor of an opening looks back at where it came from.
                None => self.faces.push(Face::new(stop.at, !stop.along, rings)),
            }
        }
        Some(())
    }
}

/// Whether the triangle and the box meet, seen along the opening (separating
/// axes, after the box's own). A side wall seen edge-on is a triangle without
/// area and is tested as the segment it is.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn meets(t: &[V2], reach: &Aabb3) -> bool {
    let ([x0, y0, _], [x1, y1, _]) = (reach.min, reach.max);
    let points = [t[0], t[1], t[2], [x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    (0..3).all(|e| {
        let (a, b) = (t[e], t[(e + 1) % 3]);
        // The least and the greatest side of the triangle, then of the box.
        let mut span = [[f64::INFINITY, f64::NEG_INFINITY]; 2];
        for (i, p) in points.iter().enumerate() {
            let side = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
            let [lo, hi] = &mut span[usize::from(i > 2)];
            (*lo, *hi) = (lo.min(side), hi.max(side));
        }
        span[1][0] <= span[0][1] && span[1][1] >= span[0][0]
    })
}

#[cfg(test)]
#[path = "tunnel_tests.rs"]
mod tests;
