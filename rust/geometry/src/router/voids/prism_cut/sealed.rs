// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sealed cavities: solids of vertical openings that lie wholly inside the
//! host and touch neither its faces nor another opening, such as the void
//! formers cast into a slab (#14136).
//!
//! Nothing of the host's surface is cut, so subtracting one adds exactly the
//! solid's own surface, turned inward. Sent through the cut stages instead,
//! every one is subtracted from a host that has grown by those before it,
//! until the element's incidence budget ends and the rest stay uncut.
//!
//! An opening is taken out whole or not at all, and the others are grouped as
//! they are for a host without it. `strategy::sealed` gives up the whole
//! attempt when the finished cut is not certain to hold the cavities.
//!
//! Measure along the solids' edges because turned boxes can overlap in world bounds.
//! Only vertical openings qualify. A short window can have a vertical shortest
//! edge. Leave that inference to the turned wall cut unless depth was authored.

use super::super::admission::min_opening_volume;
use super::super::aligned_bodies::shell;
use super::super::geom::enclosing_winding_agreed;
use super::super::{translate_cutter_mesh, CutterKind, VoidContext};
use super::detect::opening_aabb_obb;
use super::frame::{obb_overlaps, PrismFrame};
use super::idle::{idle, rounding};
use super::kit::{add, cross, dot, normalize, scale, sub, V3};
use super::opening_prism::prepare_prism;
use super::tjunction_close::close_dropped_slivers;
use crate::kernel::signed_volume::signed_volume6;
use crate::mesh_check::{closed_enough_to_emit, edge_connected, EdgeLedger};
use crate::mesh_orient::{affords_cavities, orient_mesh_outward_verdict};
use crate::{GeometryRouter, Mesh, Point3, TessellationQuality, Vector3};

/// Clearance under which two surfaces count as touching: the batch pad. Far
/// from the origin [`contact_margin`] widens it.
const CONTACT_MARGIN: f64 = 1.0e-3;

/// |z| of a unit depth direction from which an opening counts as vertical.
const VERTICAL_COS: f64 = 0.999;

/// An oriented box: orthonormal axes and the interval along each.
type Obb = ([V3; 3], V3, V3);

/// One solid of an opening, in the host's local frame.
struct Solid {
    op: usize, mesh: Mesh, bounds: Option<Obb>, centre: Point3<f64>, candidate: bool,
    /// A clean vertical prism, sealed as far as the checks so far can tell.
    sealed: bool,
    /// Which way the host's shell around it is wound, once it is sealed.
    around: i32,
}

/// The cavities taken out of a cut, to be added to its result, and the contact
/// margin their stored coordinates need.
pub(in crate::router::voids) struct SealedCavities(Vec<Solid>, f64);

/// What [`split`] found in a host.
pub(in crate::router::voids) struct Split {
    pub(in crate::router::voids) cavities: SealedCavities,
    /// The openings that still need cutting.
    pub(in crate::router::voids) rest: VoidContext,
    /// The host with its seams closed, when it had any. A cavity is told from
    /// a solid only inside a closed container.
    pub(in crate::router::voids) closed_host: Option<Mesh>,
}

/// Separate the openings of `ctx` that are sealed cavities from those that
/// still need cutting. `None` when there are none.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::router::voids) fn split(host: &Mesh, ctx: &VoidContext, quality: TessellationQuality) -> Option<Split> {
    // As authored: the merged set can hold one box for several openings.
    let openings = &ctx.openings;
    if !super::enabled() || !openings.iter().any(|o| vertical_depth(o).is_some()) || !indices_in_range(host) {
        return None;
    }
    // Most openings go through, and end here before any prism is looked for.
    let (min, max) = host.bounds();
    let mut turned_wall: Option<bool> = None;
    let (mut shell_groups, mut depths) = (Vec::with_capacity(openings.len()), Vec::with_capacity(openings.len()));
    let (mut candidates, mut total_shells) = (0usize, 0usize);
    for opening in openings {
        let shells = shells_of(opening, host.origin);
        let all_within = shells.iter().all(|s| {
            let (lo, hi) = s.bounds();
            lo[0] > min[0] && hi[0] < max[0] && lo[1] > min[1] && hi[1] < max[1] && lo[2] > min[2] && hi[2] < max[2]
        });
        let depth = if all_within {
            vertical_depth(opening).filter(|_| opening.cutter().authored_depth().is_some()
                || !*turned_wall.get_or_insert_with(|| super::super::local_frame::inferred_wall_frame(host).is_some()))
        } else { None };
        total_shells += shells.len();
        if depth.is_some() { candidates += shells.len(); }
        shell_groups.push(shells);
        depths.push(depth);
    }
    if candidates == 0 || !closed_enough_to_emit(host) || !affords_cavities(candidates, total_shells, host.triangle_count()) { return None; }
    let mut solids: Vec<Solid> = Vec::new();
    for (op, (shells, depth)) in shell_groups.into_iter().zip(depths).enumerate() {
        solids_of(op, depth, shells, host, quality, &mut solids);
    }
    let triangles = triangles_of(host);
    let mut margin = contact_margin(host);
    for o in openings { if let Some(m) = o.cutter().mesh() { margin = margin.max(contact_margin(m)); } }
    for solid in &mut solids {
        if solid.sealed {
            let around = lies_inside(solid, host, &triangles, margin);
            solid.sealed = around.is_some();
            solid.around = around.unwrap_or(0);
        }
    }
    // A rotated through opening's box can reach a former even when the
    // entire opening lies in a profile hole. Check only on contact or commit.
    let mut idle_cache: Option<Vec<bool>> = None;
    unseal_touching(&mut solids, margin, host, ctx, &mut idle_cache);

    let mut sealed = vec![false; openings.len()];
    for s in &solids { sealed[s.op] = true; }
    for s in &solids { sealed[s.op] &= s.sealed; }
    if !sealed.contains(&true) { return None; }
    let mut kept = Vec::with_capacity(solids.len());
    for s in solids { if sealed[s.op] { kept.push(s); } }
    let idle_flags = resolve_idle(&mut idle_cache, host, ctx);
    // An open cut discards the attempt, including the idle exclusions.
    let mut done = Vec::with_capacity(openings.len());
    for (&s, &id) in sealed.iter().zip(idle_flags) { done.push(s || id); }
    Some(Split { cavities: SealedCavities(kept, margin), rest: ctx.without(&done), closed_host: close_dropped_slivers(host) })
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn resolve_idle<'a>(cache: &'a mut Option<Vec<bool>>, host: &Mesh, ctx: &VoidContext) -> &'a [bool] {
    cache.get_or_insert_with(|| idle(host, ctx).unwrap_or_else(|| vec![false; ctx.openings.len()]))
}

impl SealedCavities {
    /// Add the cavities to `cut`, the host after its other openings. `None`
    /// when they are not certain to be cavities of that result: it is open, it
    /// has too many triangles to tell them by, or a stage extended an opening
    /// past its authored end and reached one.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(in crate::router::voids) fn rejoin(self, mut cut: Mesh, host_was_cut: bool) -> Option<Mesh> {
        let Self(mut solids, margin) = self;
        if host_was_cut {
            if !indices_in_range(&cut) || !affords_cavities(solids.len(), solids.len(), cut.triangle_count()) { return None; }
            let (triangles, margin) = (triangles_of(&cut), margin.max(contact_margin(&cut)));
            for solid in &mut solids {
                // The kernel may have turned the cut host, so it is asked again.
                if solid.mesh.origin != cut.origin { return None; }
                solid.around = lies_inside(solid, &cut, &triangles, margin)?;
            }
        }
        let mut ranges = Vec::with_capacity(solids.len());
        for solid in solids {
            let start = cut.indices.len();
            cut.merge(&turned_against(solid.mesh, solid.around));
            ranges.push(start..cut.indices.len());
        }
        // Run the real winding pass with every host component and cavity.
        // It swaps corners in place and makes all shells positive on budget
        // exhaustion. Each appended shell must still subtract volume.
        let mut oriented = cut.clone();
        let verdict = orient_mesh_outward_verdict(&mut oriented);
        if !verdict.all_closed || !verdict.all_orientable { return None; }
        let mut tris = Vec::new();
        for range in ranges {
            tris.clear();
            for t in oriented.indices[range].chunks_exact(3) { tris.push(triangle(&oriented, t)); }
            if !(signed_volume6(&tris) < 0.0) { return None; }
        }
        // No longer the shape its representation gives without openings, which
        // is what these two describe.
        cut.instance_meta = None;
        cut.plane_tags = None;
        Some(cut)
    }
}

/// [`CONTACT_MARGIN`], or four f32 steps at the mesh's largest coordinate. Two
/// surfaces authored in contact can be stored one step apart, which is 2 mm at
/// 20 km from the origin.
fn contact_margin(stored: &Mesh) -> f64 { CONTACT_MARGIN.max(rounding(stored)) }

fn vertical_depth(opening: &CutterKind) -> Option<Vector3<f64>> {
    opening.cutter().depth().filter(|d| d.z.abs() >= VERTICAL_COS)
}

/// The closed shells of `opening` in the host's local frame, or its whole mesh
/// when it does not come apart into closed shells.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn shells_of(opening: &CutterKind, origin: V3) -> Vec<Mesh> {
    let mut mesh = match opening {
        CutterKind::Rectangular(min, max, _) | CutterKind::Cavity(min, max, _) => {
            let local = |p: &Point3<f64>| Point3::new(p.x - origin[0], p.y - origin[1], p.z - origin[2]);
            GeometryRouter::make_box_mesh(local(min), local(max))
        }
        CutterKind::DiagonalRectangular(mesh, _) | CutterKind::NonRectangular(mesh, ..) => translate_cutter_mesh(mesh, origin),
    };
    mesh.origin = origin;
    match EdgeLedger::closed_shell_ranges(&mesh) {
        Some(ranges) => {
            let mut out = Vec::with_capacity(ranges.len());
            for range in ranges { out.push(shell(&mesh, &mesh.indices[range])); }
            out
        }
        None => vec![mesh],
    }
}

/// Only candidates carry a depth. Other shells block contact with their
/// world-axis bounds without scanning the host to prepare a prism.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn solids_of(
    op: usize, depth: Option<Vector3<f64>>, shells: Vec<Mesh>,
    host: &Mesh, quality: TessellationQuality, out: &mut Vec<Solid>,
) {
    let first = out.len();
    let mut volume = 0.0;
    for mesh in shells {
        let as_opening = mesh_opening(mesh.clone(), depth);
        let prism = depth.and_then(|_| prepare_prism(&as_opening, host));
        volume += prism.as_ref().map_or(0.0, PrismFrame::volume);
        out.push(Solid {
            op, candidate: depth.is_some(),
            bounds: prism.as_ref().map(edge_obb).or_else(|| opening_aabb_obb(&as_opening, host.origin)),
            centre: prism.as_ref().map_or(Point3::origin(), |pf| {
                let [u, v] = pf.slab_interior[0];
                pf.lift(u, v, (pf.planes[0] + pf.planes[1]) * 0.5).into()
            }),
            sealed: prism.is_some() && is_one_shell(&mesh), around: 0, mesh,
        });
    }
    // The exact path skips a whole opening below this volume.
    if volume < min_opening_volume(quality) || out[first..].iter().any(|s| !s.sealed) {
        for s in &mut out[first..] { s.sealed = false; }
    }
}

fn mesh_opening(mesh: Mesh, depth: Option<Vector3<f64>>) -> CutterKind {
    let (lo, hi) = mesh.bounds();
    let o = Vector3::from(mesh.origin);
    CutterKind::NonRectangular(mesh, lo.cast::<f64>() + o, hi.cast::<f64>() + o, depth)
}

/// A cavity's surface is the solid's own, so it has to be one closed shell. The
/// prism is found on a repaired copy: solids glued into one mesh pass there,
/// and would leave the wall between them standing in the cavity. The ranges
/// follow the triangles' order: two shells in turn read as one, and only their
/// edges tell them apart.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn is_one_shell(mesh: &Mesh) -> bool {
    EdgeLedger::closed_shell_ranges(mesh).is_some_and(|ranges| ranges.len() == 1) && edge_connected(mesh)
}

/// Which way the host's shell around the solid is wound, when the solid is in
/// the host's material with no host face near it.
/// With no face near, one point speaks for the whole solid. Where the two rays
/// from it disagree, the solid is not taken as inside and stays with the stages.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn lies_inside(solid: &Solid, host: &Mesh, triangles: &[[V3; 3]], margin: f64) -> Option<i32> {
    let bounds = solid.bounds.as_ref()?;
    for t in triangles { if near_box(t, bounds, margin) { return None; } }
    enclosing_winding_agreed(host, solid.centre)
}

/// Only proven idle noncandidates may stop blocking contact.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn unseal_touching(
    solids: &mut [Solid], margin: f64, host: &Mesh, ctx: &VoidContext, idle_cache: &mut Option<Vec<bool>>,
) {
    let mut spheres: Vec<(V3, f64)> = Vec::with_capacity(solids.len());
    for s in solids.iter() { spheres.push(s.bounds.as_ref().map_or(([0.0; 3], -1.0), sphere)); }
    let mut touching = vec![false; solids.len()];
    for i in 0..solids.len() {
        if !solids[i].sealed { continue; }
        let Some(box_a) = &solids[i].bounds else { continue };
        let (ca, ra) = spheres[i];
        for j in 0..solids.len() {
            if i == j || (j < i && solids[j].sealed) { continue; }
            let Some(box_b) = &solids[j].bounds else { continue };
            let (cb, rb) = spheres[j];
            let (d, reach) = (sub(ca, cb), ra + rb + margin);
            if dot(d, d) <= reach * reach
                && obb_overlaps(box_a, box_b, margin)
                && (solids[j].candidate || !resolve_idle(idle_cache, host, ctx)[solids[j].op])
            { touching[i] = true; touching[j] = true; }
        }
    }
    for (s, t) in solids.iter_mut().zip(touching) { s.sealed &= !t; }
}

/// Centre and radius of the box's circumscribed sphere.
fn sphere((axes, lo, hi): &Obb) -> (V3, f64) {
    let c0 = scale(axes[0], (lo[0] + hi[0]) * 0.5);
    let c1 = scale(axes[1], (lo[1] + hi[1]) * 0.5);
    let c2 = scale(axes[2], (lo[2] + hi[2]) * 0.5);
    let half = [(hi[0] - lo[0]) * 0.5, (hi[1] - lo[1]) * 0.5, (hi[2] - lo[2]) * 0.5];
    (add(add(c0, c1), c2), dot(half, half).sqrt())
}

/// The box of a prism along its longest profile edge: exact for a rectangular
/// profile at any turn about the depth axis.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn edge_obb(pf: &PrismFrame) -> Obb {
    let (mut longest, mut length) = ([0.0; 2], 0.0);
    for ring in &pf.profiles {
        for (i, a) in ring.iter().enumerate() {
            let b = ring[(i + 1) % ring.len()];
            let e = [b[0] - a[0], b[1] - a[1]];
            let l = e[0] * e[0] + e[1] * e[1];
            if l >= length { (longest, length) = (e, l); }
        }
    }
    let Some(along) = normalize(add(scale(pf.u, longest[0]), scale(pf.v, longest[1]))) else { return pf.obb(); };
    let axes = [along, cross(pf.d, along), pf.d];
    let mut lo = [f64::INFINITY, f64::INFINITY, pf.d0()];
    let mut hi = [f64::NEG_INFINITY, f64::NEG_INFINITY, pf.d1()];
    for ring in &pf.profiles {
        for &[u, v] in ring {
            let p = pf.lift(u, v, pf.d0());
            for k in 0..2 { lo[k] = lo[k].min(dot(p, axes[k])); hi[k] = hi[k].max(dot(p, axes[k])); }
        }
    }
    (axes, lo, hi)
}

/// Whether `t` comes within `margin` of the box. A triangle without
/// a plane has no box of its own and counts as near.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn near_box(t: &[V3; 3], solid: &Obb, margin: f64) -> bool {
    let (axes, lo, hi) = solid;
    let (tlo, thi) = extent(t, axes);
    if tlo[0] > hi[0] + margin || thi[0] < lo[0] - margin || tlo[1] > hi[1] + margin || thi[1] < lo[1] - margin || tlo[2] > hi[2] + margin || thi[2] < lo[2] - margin { return false; }
    let edge = sub(t[1], t[0]);
    let (Some(e), Some(n)) = (normalize(edge), normalize(cross(edge, sub(t[2], t[0])))) else { return true; };
    let axes = [e, cross(n, e), n];
    let (tlo, thi) = extent(t, &axes);
    obb_overlaps(solid, &(axes, tlo, thi), margin)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn extent(t: &[V3; 3], axes: &[V3; 3]) -> (V3, V3) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in t {
        for k in 0..3 { let w = dot(*p, axes[k]); lo[k] = lo[k].min(w); hi[k] = hi[k].max(w); }
    }
    (lo, hi)
}

pub(super) fn indices_in_range(mesh: &Mesh) -> bool {
    let vertices = mesh.positions.len() / 3;
    mesh.indices.iter().all(|&i| (i as usize) < vertices)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn triangles_of(mesh: &Mesh) -> Vec<[V3; 3]> {
    let mut out = Vec::with_capacity(mesh.indices.len() / 3);
    for t in mesh.indices.chunks_exact(3) { out.push(triangle(mesh, t)); }
    out
}

fn triangle(mesh: &Mesh, t: &[u32]) -> [V3; 3] {
    let p = |i: u32| { let b = i as usize * 3; [f64::from(mesh.positions[b]), f64::from(mesh.positions[b + 1]), f64::from(mesh.positions[b + 2])] };
    [p(t[0]), p(t[1]), p(t[2])]
}

/// The surface of the cavity a solid leaves: its own, wound against the shell
/// around it. The winding pass takes one wound the same way for a solid.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn turned_against(mut solid: Mesh, around: i32) -> Mesh {
    // `prepare_prism` accepts a solid of either winding.
    if crate::mesh_check::signed_volume(&solid) * f64::from(around) > 0.0 {
        for t in solid.indices.chunks_exact_mut(3) { t.swap(1, 2); }
        for n in &mut solid.normals { *n = -*n; }
    }
    solid
}

#[cfg(test)]
#[path = "sealed_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "sealed_contact_tests.rs"]
pub(super) mod contact_tests;

#[cfg(test)]
#[path = "sealed_orientation_tests.rs"]
mod orientation_tests;
