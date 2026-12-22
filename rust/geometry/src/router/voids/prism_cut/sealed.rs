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
use super::super::geom::{enclosing_winding_agreed, topology_defect_count};
use super::super::{translate_cutter_mesh, CutterKind, VoidContext, MIXED_ROUTE_DEFECT_FLOOR};
use super::detect::opening_aabb_obb;
use super::frame::{obb_overlaps, PrismFrame};
use super::kit::{add, cross, dot, normalize, scale, sub, V3};
use super::opening_prism::prepare_prism;
use super::tjunction_close::close_dropped_slivers;
use crate::mesh_check::{closed_enough_to_emit, EdgeLedger};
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
    if !super::enabled() || !openings.iter().any(is_vertical) || !indices_in_range(host) {
        return None;
    }
    // Most openings go through, and end here before any prism is looked for.
    let shells: Vec<Vec<Mesh>> = openings.iter().map(|o| shells_of(o, host.origin)).collect();
    let enclosed = |(opening, shells): &(&CutterKind, &Vec<Mesh>)| {
        is_vertical(opening) && !shells.is_empty() && shells.iter().all(|shell| within_bounds(shell, host))
    };
    // The final winding pass tells a cavity from a solid only up to a size,
    // which also bounds the comparisons below. Past it the stages cut them all.
    let candidates: usize = openings.iter().zip(&shells).filter(enclosed).map(|(_, shells)| shells.len()).sum();
    if candidates == 0
        || !closed_enough_to_emit(host)
        || !affords_cavities(candidates, shells.iter().map(Vec::len).sum(), host.triangle_count())
    {
        return None;
    }
    let mut solids: Vec<Solid> = Vec::new();
    for (op, (opening, shells)) in openings.iter().zip(shells).enumerate() {
        solids_of(op, opening, shells, host, quality, &mut solids);
    }
    let stored = openings.iter().filter_map(|o| o.cutter().mesh());
    let (triangles, margin) = (triangles_of(host), stored.fold(contact_margin(host), |m, o| m.max(contact_margin(o))));
    for solid in solids.iter_mut().filter(|s| s.sealed) {
        let around = lies_inside(solid, host, &triangles, margin);
        solid.sealed = around.is_some();
        solid.around = around.unwrap_or(0);
    }
    unseal_touching(&mut solids, margin);

    let mut sealed = vec![false; openings.len()];
    solids.iter().for_each(|s| sealed[s.op] = true);
    solids.iter().for_each(|s| sealed[s.op] &= s.sealed);
    if !sealed.contains(&true) {
        return None;
    }
    solids.retain(|s| sealed[s.op]);
    let rest: Vec<CutterKind> =
        openings.iter().zip(&sealed).filter(|(_, sealed)| !**sealed).map(|(opening, _)| opening.clone()).collect();
    let rest = VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&rest),
        openings: rest,
        param: None,
        bool2d: None,
    };
    Some(Split { cavities: SealedCavities(solids, margin), rest, closed_host: close_dropped_slivers(host) })
}

impl SealedCavities {
    /// Add the cavities to `cut`, the host after its other openings. `None`
    /// when they are not certain to be cavities of that result: it is open, it
    /// has too many triangles to tell them by, or a stage extended an opening
    /// past its authored end and reached one.
    ///
    /// With `a_cut_failed`, a few open seams pass, as many as `staged` allows a
    /// planar cut's residual. That opening fails among all of them as well, and
    /// the seams it leaves are no reason to cut the enclosed ones too.
    pub(in crate::router::voids) fn rejoin(self, mut cut: Mesh, host_was_cut: bool, a_cut_failed: bool) -> Option<Mesh> {
        let Self(mut solids, margin) = self;
        // Closed as the final winding pass sees it: it knows no cavity of an
        // open shell.
        let verdict = orient_mesh_outward_verdict(&mut cut.clone());
        let closed = verdict.all_closed && verdict.all_orientable;
        let few_seams = a_cut_failed && topology_defect_count(&cut) <= MIXED_ROUTE_DEFECT_FLOOR;
        if !(closed || few_seams) {
            return None;
        }
        if host_was_cut {
            if !affords_cavities(solids.len(), solids.len(), cut.triangle_count()) {
                return None;
            }
            let (triangles, margin) = (triangles_of(&cut), margin.max(contact_margin(&cut)));
            for solid in &mut solids {
                // The kernel may have turned the cut host, so it is asked again.
                let same_frame = solid.mesh.origin == cut.origin;
                solid.around = same_frame.then(|| lies_inside(solid, &cut, &triangles, margin))??;
            }
        }
        for solid in solids {
            cut.merge(&turned_against(solid.mesh, solid.around));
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
    let (lo, hi) = stored.bounds();
    let reach = lo.iter().chain(hi.iter()).fold(0.0_f64, |far, &c| far.max(f64::from(c).abs()));
    CONTACT_MARGIN.max(4.0 * reach * f64::from(f32::EPSILON))
}

fn is_vertical(opening: &CutterKind) -> bool {
    opening.cutter().depth().is_some_and(|d| d.z.abs() >= VERTICAL_COS)
}

/// The closed shells of `opening` in the host's local frame, or its whole mesh
/// when it does not come apart into closed shells.
fn shells_of(opening: &CutterKind, origin: V3) -> Vec<Mesh> {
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

/// Append the solids of one opening. A shell that is no prism stays unsealed
/// and keeps its neighbours clear of its world-axis bounds.
fn solids_of(
    op: usize,
    opening: &CutterKind,
    shells: Vec<Mesh>,
    host: &Mesh,
    quality: TessellationQuality,
    out: &mut Vec<Solid>,
) {
    let depth = opening.cutter().depth();
    let first = out.len();
    let mut volume = 0.0;
    for mesh in shells {
        let as_opening = mesh_opening(mesh.clone(), depth);
        let prism = prepare_prism(&as_opening, host);
        volume += prism.as_ref().map_or(0.0, PrismFrame::volume);
        out.push(Solid {
            op,
            bounds: prism.as_ref().map(edge_obb).or_else(|| opening_aabb_obb(&as_opening, host.origin)),
            centre: prism.as_ref().map_or(Point3::origin(), |pf| {
                let [u, v] = pf.slab_interior[0];
                pf.lift(u, v, (pf.planes[0] + pf.planes[1]) * 0.5).into()
            }),
            sealed: prism.is_some() && is_vertical(opening) && within_bounds(&mesh, host) && is_one_shell(&mesh),
            around: 0,
            mesh,
        });
    }
    // The exact path skips a whole opening below this volume.
    if volume < min_opening_volume(quality) {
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
/// and would leave the wall between them standing in the cavity.
fn is_one_shell(mesh: &Mesh) -> bool {
    EdgeLedger::closed_shell_ranges(mesh).is_some_and(|ranges| ranges.len() == 1)
}

/// Whether the solid's box lies strictly inside the host's: cheap, and false
/// for every opening that goes through.
fn within_bounds(solid: &Mesh, host: &Mesh) -> bool {
    let ((lo, hi), (min, max)) = (solid.bounds(), host.bounds());
    (0..3).all(|k| lo[k] > min[k] && hi[k] < max[k])
}

/// Which way the host's shell around the solid is wound, when the solid is in
/// the host's material with no host face near it.
/// With no face near, one point speaks for the whole solid. Where the two rays
/// from it disagree, the solid is not taken as inside and stays with the stages.
fn lies_inside(solid: &Solid, host: &Mesh, triangles: &[[V3; 3]], margin: f64) -> Option<i32> {
    let bounds = solid.bounds.as_ref()?;
    if triangles.iter().any(|t| near_box(t, bounds, margin)) {
        return None;
    }
    enclosing_winding_agreed(host, solid.centre)
}

/// Unseal every solid that touches another one, sealed or not.
fn unseal_touching(solids: &mut [Solid], margin: f64) {
    let spheres: Vec<Option<(V3, f64)>> = solids.iter().map(|s| s.bounds.as_ref().map(sphere)).collect();
    let mut touching = vec![false; solids.len()];
    for i in 0..solids.len() {
        for j in i + 1..solids.len() {
            if !solids[i].sealed && !solids[j].sealed {
                continue;
            }
            let (Some(a), Some(b)) = (&solids[i].bounds, &solids[j].bounds) else { continue };
            let (Some((ca, ra)), Some((cb, rb))) = (spheres[i], spheres[j]) else { continue };
            let (d, reach) = (sub(ca, cb), ra + rb + margin);
            if dot(d, d) <= reach * reach && obb_overlaps(a, b, margin) {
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
    let edges = pf.profiles.iter().flat_map(|ring| {
        ring.iter().zip(ring.iter().cycle().skip(1)).map(|(a, b)| [b[0] - a[0], b[1] - a[1]])
    });
    let length = |e: &[f64; 2]| e[0] * e[0] + e[1] * e[1];
    let longest = edges.max_by(|a, b| length(a).total_cmp(&length(b)));
    let Some(along) = longest.and_then(|e| normalize(add(scale(pf.u, e[0]), scale(pf.v, e[1])))) else {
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

fn indices_in_range(mesh: &Mesh) -> bool {
    let vertices = mesh.positions.len() / 3;
    mesh.indices.iter().all(|&i| (i as usize) < vertices)
}

fn triangles_of(mesh: &Mesh) -> Vec<[V3; 3]> {
    let at = |i: u32| std::array::from_fn(|k| f64::from(mesh.positions[i as usize * 3 + k]));
    mesh.indices.chunks_exact(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect()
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
mod contact_tests;

#[cfg(test)]
#[path = "sealed_orientation_tests.rs"]
mod orientation_tests;
