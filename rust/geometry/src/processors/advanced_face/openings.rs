// SPDX-License-Identifier: MPL-2.0
//! Openings that a file gives as filled faces of their own (#14983).
//!
//! Some exporters write a plane face with an opening as two filled faces on top of
//! each other. The edge loops still say which one is the opening: when a solid uses
//! every edge once in each direction, a loop that runs against the loop around it
//! bounds the same place from the other side. Such a loop becomes a hole here, but
//! only between faces that name the same `IfcPlane` and the same sense: the two sides
//! of a thin plate never do.
//!
//! The loop does not say whether a recess starts there or a post stands there, and it
//! need not. Either way the same place is covered twice, once facing each way, and is
//! no border of the solid: a file without this fault gives one face with a hole.
//!
//! A solid is cut as a whole or not at all. One plane without proof, faces that still
//! cover the same place afterwards or a shell without a round face that follows its
//! edges: each leaves every face as it is given.
use super::super::diagnostic_capture;
use super::analytic_plan::PlanarPlan;
use super::bounds::{nest, read_bounds};
use super::plan::{FaceGeometry, FacePlan};
use super::refs::{flag, follow};
use super::shared_steps::{take_finer, takes_finer};
use crate::math::tol;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::triangulation::triangulate_planar_face;
use crate::{Point3, TessellationQuality};
use ifc_lite_core::{slot, EntityDecoder, IfcType};
use nalgebra::Vector3;
use rustc_hash::FxHashMap;

type Ring = Vec<Point3<f64>>;
/// A face of the shell and its id in the file.
pub(in crate::processors) type Named<'a> = (u32, &'a mut FacePlan);

/// Most corners of the faces on one plane. Telling their loops apart compares every
/// corner with every other.
const MAX_CORNERS: usize = 1 << 12;

/// Whether the loops run as the senses of their bounds say, if that way the shell
/// uses every edge once in each direction. Exporters that write openings as faces
/// get those senses wrong; then the loops run as they are written.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn senses_hold(shell: &[Named<'_>], decoder: &mut EntityDecoder) -> Option<bool> {
    // By edge, one bit per direction: with the senses, then without them.
    let mut uses: FxHashMap<u32, u32> = FxHashMap::default();
    let mut twice = 0;
    for (face, _) in shell {
        for bound in decoder.get_entity_ref_list_fast(*face)? {
            let sense = flag(bound, slot::IfcFaceBound::ORIENTATION.index(), decoder)?;
            let edges = follow(bound, slot::IfcFaceBound::BOUND.index(), decoder)?;
            for edge in decoder.get_entity_ref_list_fast(edges)? {
                let forward = flag(edge, slot::IfcOrientedEdge::ORIENTATION.index(), decoder)?;
                let curve = follow(edge, slot::IfcOrientedEdge::EDGE_ELEMENT.index(), decoder)?;
                let bits = 1 << u32::from(forward == sense) | 4 << u32::from(forward);
                let seen = uses.entry(curve).or_default();
                twice |= *seen & bits;
                *seen |= bits;
            }
        }
    }
    let all = uses.values().fold(15, |all, seen| all & seen) & !twice;
    (all & 3 == 3 || all >> 2 == 3).then_some(all & 3 == 3)
}

/// A normal of the ring, as long as twice its area.
fn spread(ring: &Ring) -> Vector3<f64> {
    ring.windows(2).map(|w| (w[0] - ring[0]).cross(&(w[1] - ring[0]))).sum()
}

/// Whether triangles fill the face and nothing else: they all face one way, and the
/// sides they do not share are the edges of its loops. An opening that reaches past the
/// outline or into another opening would need a triangle that faces the other way, and
/// one whose corner no triangle uses would leave the wall beside it open.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn fills(plan: &PlanarPlan) -> bool {
    let points: Ring = plan.outer.iter().chain(plan.hole_points.iter().flatten()).copied().collect();
    let whole = spread(&plan.outer);
    let length = whole.norm();
    // How far rounding can move a corner, and with it a side of a triangle.
    let moved = points.iter().fold(0.0, |most: f64, p| most.max(p.coords.amax())) * tol::PLANE_CORNER_REL;
    if points.len() > MAX_CORNERS || !(length > 0.0 && length.is_finite() && moved.is_finite()) {
        return false;
    }
    // Corners in one place count as one. One that is no number is in no place.
    let place = |p| points.iter().position(|q| p == q).map(|k| k as u32);
    let (Some(places), Ok(indices)) =
        (points.iter().map(place).collect::<Option<Vec<_>>>(), triangulate_planar_face(&plan.outer, &plan.hole_points))
    else {
        return false;
    };
    let way = whole / length;
    for t in indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|k| k as usize);
        let (ab, ac) = (points[b] - points[a], points[c] - points[a]);
        // What is no number faces no way.
        let forward = ab.cross(&ac).dot(&way) >= -(ab.norm() + ac.norm()) * moved;
        if !forward {
            return false;
        }
    }
    let corners: Vec<u32> = indices.iter().map(|&k| places[k as usize]).collect();
    let mut sides = EdgeLedger::build_raw(&[], &corners, VertexKey::Index, Degenerate::SkipEdge);
    // The loops run the other way round, so that they take up what the triangles leave.
    let mut start = 0;
    for ring in [&plan.outer].into_iter().chain(&plan.hole_points) {
        let n = ring.len();
        for k in 0..n {
            let [from, to] = [k, (k + 1) % n].map(|k| [i64::from(places[start + k]), 0, 0]);
            if from != to {
                sides.record_edge(to, from);
            }
        }
        start += n;
    }
    sides.directed_closed()
}

/// The regions that the loops on one side of one plane bound, each an outer loop and
/// its openings, and the largest loop. `None` if an opening runs like the loop around it
/// or a region like an opening.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn regions(rings: &[Ring]) -> Option<(Vec<(usize, Vec<usize>)>, usize)> {
    if rings.iter().map(Vec::len).sum::<usize>() > MAX_CORNERS {
        return None;
    }
    let regions = nest(&rings.iter().collect::<Vec<_>>())?;
    let spreads: Vec<_> = rings.iter().map(spread).collect();
    let largest = (0..rings.len()).fold(0, |best, i| if spreads[i].norm() > spreads[best].norm() { i } else { best });
    let along = |i: usize| spreads[i].dot(&spreads[largest]);
    let holds = regions.iter().all(|(outer, holes)| along(*outer) > 0.0 && holes.iter().all(|&hole| along(hole) < 0.0));
    holds.then_some((regions, largest))
}

/// A face of the shell, by its place, with its openings cut.
type Cut = (u32, FaceGeometry);

/// The faces on one side of one plane with the openings among them cut, if their
/// loops prove them.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cut_side(
    faces: &[u32],
    with_senses: bool,
    shell: &[Named<'_>],
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    cuts: &mut Vec<Cut>,
) -> Option<()> {
    let (mut owners, mut rings) = (Vec::new(), Vec::new());
    for &k in faces {
        let id = shell[k as usize].0;
        let bounds = decoder.get_entity_ref_list_fast(id)?;
        let face = decoder.decode_by_id(id).ok()?;
        let read = read_bounds(&face, decoder, quality).ok()?;
        // A loop of under three points is left out.
        if read.len() != bounds.len() {
            return None;
        }
        for ((_, mut ring), bound) in read.into_iter().zip(bounds) {
            if !with_senses && !flag(bound, slot::IfcFaceBound::ORIENTATION.index(), decoder)? {
                ring.reverse();
            }
            owners.push(k);
            rings.push(ring);
        }
    }
    let (regions, largest) = regions(&rings)?;
    // The face with the largest loop keeps the way it was drawn.
    let was = match &shell[owners[largest] as usize].1.geometry {
        FaceGeometry::Planar(plan) => plan,
        FaceGeometry::PlanarRegions(plans) => plans.first()?,
        _ => return None,
    };
    let rtc = was.rtc;
    if spread(&was.outer).dot(&spread(&rings[largest])) < 0.0 {
        rings.iter_mut().for_each(|ring| ring.reverse());
    }
    for &face in faces {
        let (mut plans, mut changes) = (Vec::new(), false);
        for (outer, holes) in &regions {
            let own = owners[*outer] == face;
            changes |= holes.iter().any(|&hole| own != (owners[hole] == face));
            if own {
                let hole_points = holes.iter().map(|&hole| rings[hole].clone()).collect();
                plans.push(PlanarPlan { outer: rings[*outer].clone(), hole_points, rtc });
            }
        }
        if changes {
            // An opening that crosses itself would add area in one of its parts.
            let alone = |hole: &Ring| fills(&PlanarPlan { outer: hole.clone(), hole_points: Vec::new(), rtc });
            if !plans.iter().all(|plan| fills(plan) && plan.hole_points.iter().all(alone)) {
                return None;
            }
            let geometry = if plans.is_empty() { FaceGeometry::Opening } else { FaceGeometry::of_plane(plans) };
            cuts.push((face, geometry));
        }
    }
    Some(())
}

/// Give the plane faces of a shell that lie on top of each other their openings,
/// while the shell takes the finer steps. Without proof every face stays as it is.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn cut_openings(shell: &mut [Named<'_>], decoder: &mut EntityDecoder, quality: TessellationQuality) {
    if takes_finer() {
        // The edges that are read again have left their reports already.
        diagnostic_capture::capture(|| cut(shell, decoder, quality));
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cut(shell: &mut [Named<'_>], decoder: &mut EntityDecoder, quality: TessellationQuality) -> Option<()> {
    let mut sides: FxHashMap<(u32, bool), Vec<u32>> = FxHashMap::default();
    let mut shared = Vec::new();
    for (k, (id, plan)) in shell.iter().enumerate() {
        if matches!(plan.geometry, FaceGeometry::Planar(_) | FaceGeometry::PlanarRegions(_)) {
            let surface = follow(*id, slot::IfcFaceSurface::FACE_SURFACE.index(), decoder)?;
            let side = (surface, flag(*id, slot::IfcFaceSurface::SAME_SENSE.index(), decoder)?);
            let faces = sides.entry(side).or_default();
            faces.push(k as u32);
            // Faces on other surfaces can come out flat as well.
            if faces.len() == 2 && decoder.decode_by_id(surface).ok()?.ifc_type == IfcType::IfcPlane {
                shared.push(side);
            }
        }
    }
    if shared.is_empty() {
        return None;
    }
    let with_senses = senses_hold(shell, decoder)?;
    // All of them or none: a solid is not cut in part.
    let mut cuts = Vec::new();
    for side in shared {
        cut_side(&sides[&side], with_senses, shell, decoder, quality, &mut cuts)?;
    }
    for (face, geometry) in cuts {
        shell[face as usize].1.geometry = geometry;
        // The shell is lowered again without this if no round face follows its edges.
        take_finer();
    }
    Some(())
}

#[cfg(test)]
#[path = "openings_tests.rs"]
mod tests;
