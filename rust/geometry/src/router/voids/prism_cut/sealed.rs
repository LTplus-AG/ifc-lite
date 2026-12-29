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
//! Every distance is measured along the solids' own edges. The world axes say
//! nothing about a grid that is turned in plan: its bounding boxes overlap
//! where the solids are apart.
//!
//! Only vertical openings qualify. In a wall, an opening that ends short of
//! both faces is read as a window authored too short and is extended through
//! (`synthesis::extend`); that rule keeps every horizontal opening.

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
use crate::kernel::signed_volume::signed_volume6_of;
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
    op: usize,
    mesh: Mesh,
    bounds: Option<Obb>,
    centre: Point3<f64>,
    candidate: bool,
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
pub(in crate::router::voids) fn split(
    host: &Mesh,
    ctx: &VoidContext,
    quality: TessellationQuality,
) -> Option<Split> {
    // As authored: the merged set can hold one box for several openings.
    let openings = &ctx.openings;
    if !super::enabled() || !openings.iter().any(|o| vertical_depth(o).is_some()) || !indices_in_range(host) {
        return None;
    }
    // Most openings go through, and end here before any prism is looked for.
    let (min, max) = host.bounds();
    let within = |shell: &Mesh| {
        let (lo, hi) = shell.bounds();
        (0..3).all(|k| lo[k] > min[k] && hi[k] < max[k])
    };
    // Either every shell is a candidate or none is.
    let groups: Vec<_> = openings.iter().map(|opening| {
        let shells = shells_of(opening, host.origin);
        let depth = vertical_depth(opening).filter(|_| shells.iter().all(within));
        (shells, depth)
    }).collect();
    let candidates: usize = groups.iter().filter(|(_, depth)| depth.is_some()).map(|(shells, _)| shells.len()).sum();
    if candidates == 0
        || !closed_enough_to_emit(host)
        || !affords_cavities(candidates, groups.iter().map(|(s, _)| s.len()).sum(), host.triangle_count())
    {
        return None;
    }
    let mut solids: Vec<Solid> = Vec::new();
    for (op, (shells, depth)) in groups.into_iter().enumerate() {
        solids_of(op, depth, shells, host, quality, &mut solids);
    }
    let stored = openings.iter().filter_map(|o| o.cutter().mesh());
    let (triangles, margin) = (triangles_of(host), stored.fold(contact_margin(host), |m, o| m.max(contact_margin(o))));
    for solid in solids.iter_mut().filter(|s| s.sealed) {
        let around = lies_inside(solid, host, &triangles, margin);
        solid.sealed = around.is_some();
        solid.around = around.unwrap_or(0);
    }
    // A rotated through opening's box can reach a former even when the
    // entire opening lies in a profile hole. Check only on contact or commit.
    let idle = std::cell::LazyCell::new(|| idle(host, ctx).unwrap_or_else(|| vec![false; openings.len()]));
    unseal_touching(&mut solids, margin, |op| idle[op]);

    let mut sealed = vec![false; openings.len()];
    solids.iter().for_each(|s| sealed[s.op] = true);
    solids.iter().for_each(|s| sealed[s.op] &= s.sealed);
    if !sealed.contains(&true) {
        return None;
    }
    solids.retain(|s| sealed[s.op]);
    // An open cut discards the attempt, including the idle exclusions.
    let done: Vec<bool> = sealed.iter().zip(idle.iter()).map(|(&sealed, &idle)| sealed || idle).collect();
    Some(Split { cavities: SealedCavities(solids, margin), rest: ctx.without(&done), closed_host: close_dropped_slivers(host) })
}

impl SealedCavities {
    /// Add the cavities to `cut`, the host after its other openings. `None`
    /// when they are not certain to be cavities of that result: it is open, it
    /// has too many triangles to tell them by, or a stage extended an opening
    /// past its authored end and reached one.
    pub(in crate::router::voids) fn rejoin(self, mut cut: Mesh, host_was_cut: bool) -> Option<Mesh> {
        let Self(mut solids, margin) = self;
        if host_was_cut {
            if !indices_in_range(&cut) || !affords_cavities(solids.len(), solids.len(), cut.triangle_count()) {
                return None;
            }
            let (triangles, margin) = (triangles_of(&cut), margin.max(contact_margin(&cut)));
            for solid in &mut solids {
                // The kernel may have turned the cut host, so it is asked again.
                let same_frame = solid.mesh.origin == cut.origin;
                solid.around = same_frame.then(|| lies_inside(solid, &cut, &triangles, margin))??;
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
        if !verdict.all_closed || !verdict.all_orientable {
            return None;
        }
        let inward = |range: std::ops::Range<usize>| {
            signed_volume6_of(oriented.indices[range].chunks_exact(3).map(|t| triangle(&oriented, t))) < 0.0
        };
        if !ranges.into_iter().all(inward) {
            return None;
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
fn contact_margin(stored: &Mesh) -> f64 {
    CONTACT_MARGIN.max(rounding(stored))
}

fn vertical_depth(opening: &CutterKind) -> Option<Vector3<f64>> {
    opening.cutter().depth().filter(|d| d.z.abs() >= VERTICAL_COS)
}

/// The closed shells of `opening` in the host's local frame, or its whole mesh
/// when it does not come apart into closed shells.
pub(super) fn shells_of(opening: &CutterKind, origin: V3) -> Vec<Mesh> {
    let mut mesh = match opening {
        CutterKind::Rectangular(min, max, _) => {
            let local = |p: &Point3<f64>| Point3::new(p.x - origin[0], p.y - origin[1], p.z - origin[2]);
            GeometryRouter::make_box_mesh(local(min), local(max))
        }
        CutterKind::DiagonalRectangular(mesh, _) | CutterKind::NonRectangular(mesh, ..) => {
            translate_cutter_mesh(mesh, origin)
        }
    };
    mesh.origin = origin;
    match EdgeLedger::closed_shell_ranges(&mesh) {
        Some(ranges) => ranges.into_iter().map(|range| shell(&mesh, &mesh.indices[range])).collect(),
        None => vec![mesh],
    }
}

/// Only candidates carry a depth. Other shells block contact with their
/// world-axis bounds without scanning the host to prepare a prism.
fn solids_of(
    op: usize,
    depth: Option<Vector3<f64>>,
    shells: Vec<Mesh>,
    host: &Mesh,
    quality: TessellationQuality,
    out: &mut Vec<Solid>,
) {
    let first = out.len();
    let mut volume = 0.0;
    for mesh in shells {
        let as_opening = mesh_opening(mesh.clone(), depth);
        let prism = depth.and_then(|_| prepare_prism(&as_opening, host));
        volume += prism.as_ref().map_or(0.0, PrismFrame::volume);
        out.push(Solid {
            op,
            candidate: depth.is_some(),
            bounds: prism.as_ref().map(edge_obb).or_else(|| opening_aabb_obb(&as_opening, host.origin)),
            centre: prism.as_ref().map_or(Point3::origin(), |pf| {
                let [u, v] = pf.slab_interior[0];
                pf.lift(u, v, (pf.planes[0] + pf.planes[1]) * 0.5).into()
            }),
            sealed: prism.is_some() && is_one_shell(&mesh),
            around: 0,
            mesh,
        });
    }
    // The exact path skips a whole opening below this volume.
    if volume < min_opening_volume(quality) || out[first..].iter().any(|s| !s.sealed) {
        out[first..].iter_mut().for_each(|s| s.sealed = false);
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
pub(super) fn is_one_shell(mesh: &Mesh) -> bool {
    EdgeLedger::closed_shell_ranges(mesh).is_some_and(|ranges| ranges.len() == 1) && edge_connected(mesh)
}

/// Which way the host's shell around the solid is wound, when the solid is in
/// the host's material with no host face near it.
/// With no face near, one point speaks for the whole solid. Where the two rays
/// from it disagree, the solid is not taken as inside and stays with the stages.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn lies_inside(solid: &Solid, host: &Mesh, triangles: &[[V3; 3]], margin: f64) -> Option<i32> {
    let bounds = solid.bounds.as_ref()?;
    if triangles.iter().any(|t| near_box(t, bounds, margin)) {
        return None;
    }
    enclosing_winding_agreed(host, solid.centre)
}

/// Only proven idle noncandidates may stop blocking contact.
fn unseal_touching(solids: &mut [Solid], margin: f64, idle: impl Fn(usize) -> bool) {
    let spheres: Vec<Option<(V3, f64)>> = solids.iter().map(|s| s.bounds.as_ref().map(sphere)).collect();
    let mut touching = vec![false; solids.len()];
    for (i, a) in solids.iter().enumerate().filter(|(_, s)| s.sealed) {
        for (j, b) in solids.iter().enumerate() {
            if i == j || (j < i && b.sealed) {
                continue;
            }
            let (Some(box_a), Some(box_b)) = (&a.bounds, &b.bounds) else { continue };
            let (Some((ca, ra)), Some((cb, rb))) = (spheres[i], spheres[j]) else { continue };
            let (d, reach) = (sub(ca, cb), ra + rb + margin);
            if dot(d, d) <= reach * reach && obb_overlaps(box_a, box_b, margin) && (b.candidate || !idle(b.op)) {
                touching[i] = true;
                touching[j] = true;
            }
        }
    }
    for (solid, touching) in solids.iter_mut().zip(touching) {
        solid.sealed &= !touching;
    }
}

/// Centre and radius of the box's circumscribed sphere.
fn sphere((axes, lo, hi): &Obb) -> (V3, f64) {
    let along = |k: usize| scale(axes[k], (lo[k] + hi[k]) * 0.5);
    let half: V3 = std::array::from_fn(|k| (hi[k] - lo[k]) * 0.5);
    (add(add(along(0), along(1)), along(2)), dot(half, half).sqrt())
}

/// The box of a prism along its longest profile edge: exact for a rectangular
/// profile at any turn about the depth axis.
fn edge_obb(pf: &PrismFrame) -> Obb {
    let (mut longest, mut length) = ([0.0; 2], 0.0);
    for ring in &pf.profiles {
        for (i, a) in ring.iter().enumerate() {
            let b = ring[(i + 1) % ring.len()];
            let e = [b[0] - a[0], b[1] - a[1]];
            let l = e[0] * e[0] + e[1] * e[1];
            if l >= length {
                (longest, length) = (e, l);
            }
        }
    }
    let Some(along) = normalize(add(scale(pf.u, longest[0]), scale(pf.v, longest[1]))) else {
        return pf.obb();
    };
    let axes = [along, cross(pf.d, along), pf.d];
    let mut lo = [f64::INFINITY, f64::INFINITY, pf.d0()];
    let mut hi = [f64::NEG_INFINITY, f64::NEG_INFINITY, pf.d1()];
    for &[u, v] in pf.profiles.iter().flatten() {
        let p = pf.lift(u, v, pf.d0());
        for k in 0..2 {
            lo[k] = lo[k].min(dot(p, axes[k]));
            hi[k] = hi[k].max(dot(p, axes[k]));
        }
    }
    (axes, lo, hi)
}

/// Whether `t` comes within `margin` of the box. A triangle without
/// a plane has no box of its own and counts as near.
fn near_box(t: &[V3; 3], solid: &Obb, margin: f64) -> bool {
    let (axes, lo, hi) = solid;
    let (tlo, thi) = extent(t, axes);
    if (0..3).any(|k| tlo[k] > hi[k] + margin || thi[k] < lo[k] - margin) {
        return false;
    }
    let edge = sub(t[1], t[0]);
    let (Some(e), Some(n)) = (normalize(edge), normalize(cross(edge, sub(t[2], t[0])))) else {
        return true;
    };
    let axes = [e, cross(n, e), n];
    let (tlo, thi) = extent(t, &axes);
    obb_overlaps(solid, &(axes, tlo, thi), margin)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn extent(t: &[V3; 3], axes: &[V3; 3]) -> (V3, V3) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in t {
        for k in 0..3 {
            let w = dot(*p, axes[k]);
            lo[k] = lo[k].min(w);
            hi[k] = hi[k].max(w);
        }
    }
    (lo, hi)
}

pub(super) fn indices_in_range(mesh: &Mesh) -> bool {
    let vertices = mesh.positions.len() / 3;
    mesh.indices.iter().all(|&i| (i as usize) < vertices)
}

pub(super) fn triangles_of(mesh: &Mesh) -> Vec<[V3; 3]> {
    mesh.indices.chunks_exact(3).map(|t| triangle(mesh, t)).collect()
}

fn triangle(mesh: &Mesh, t: &[u32]) -> [V3; 3] {
    std::array::from_fn(|i| std::array::from_fn(|k| f64::from(mesh.positions[t[i] as usize * 3 + k])))
}

/// The surface of the cavity a solid leaves: its own, wound against the shell
/// around it. The winding pass takes one wound the same way for a solid.
fn turned_against(mut solid: Mesh, around: i32) -> Mesh {
    // `prepare_prism` accepts a solid of either winding.
    if crate::mesh_check::signed_volume(&solid) * f64::from(around) > 0.0 {
        solid.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        solid.normals.iter_mut().for_each(|n| *n = -*n);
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
