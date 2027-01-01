// SPDX-License-Identifier: MPL-2.0
//! Which way the loops of a cut shell say that its flat faces look (#16094).
use super::openings::{loops_of, regions, spread, Found, Loop, Named, Reading, Ring};
use super::plan::FaceGeometry;
use super::refs::{flag, follow};
use crate::math::tol;
use crate::{TessellationQuality, UnionFind};
use ifc_lite_core::{slot, EntityDecoder};
use nalgebra::Vector3;

/// What the loops say of a face.
#[derive(Debug, Clone)]
pub(in crate::processors) struct Faced {
    /// The part of the shell that it is in. Within one the normals point all out or all in.
    pub(super) part: u32,
    /// If it is flat and has not become an opening.
    pub(super) normal: Option<Vector3<f64>>,
    /// No loop of the shell reaches beyond its plane, in the numbers of the file.
    pub(super) outermost: bool,
}
pub(in crate::processors) type Facing = Vec<Faced>;

/// `None` if an edge of the face starts at another vertex than the one before it ends at.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn joined(face: u32, decoder: &mut EntityDecoder) -> Option<()> {
    for bound in decoder.get_entity_ref_list_fast(face)? {
        let edges = follow(bound, slot::IfcFaceBound::BOUND.index(), decoder)?;
        let mut ends = Vec::new();
        for edge in decoder.get_entity_ref_list_fast(edges)? {
            let curve = follow(edge, slot::IfcOrientedEdge::EDGE_ELEMENT.index(), decoder)?;
            let [start, end] = [slot::IfcEdge::EDGE_START, slot::IfcEdge::EDGE_END].map(|end| follow(curve, end.index(), decoder));
            ends.push(if flag(edge, slot::IfcOrientedEdge::ORIENTATION.index(), decoder)? { (start?, end?) } else { (end?, start?) });
        }
        if (0..ends.len()).any(|k| ends[k].1 != ends[(k + 1) % ends.len()].0) {
            return None;
        }
    }
    Some(())
}

/// What the loops say of each face of a shell that was cut. `None` if they do not tell: each
/// flat face needs one region with its openings running against its outline. A curved face
/// of several loops or a face of several regions does not say how these hang together, and
/// a loop that is left out or torn says nothing.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn facing(
    shell: &[Named<'_>],
    (reading, edges): (Reading, Vec<[Loop; 2]>),
    Found { moved, mut normals, left_out }: Found,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Option<Facing> {
    (!left_out).then_some(())?;
    let nowhere = [Vector3::repeat(f64::INFINITY), Vector3::repeat(f64::NEG_INFINITY)];
    let round = |[low, high]: [Vector3<f64>; 2], ring: &Ring| ring.iter().fold([low, high], |[low, high], p| [low.inf(&p.coords), high.sup(&p.coords)]);
    let mut boxes = Vec::with_capacity(shell.len());
    for (k, (id, plan)) in shell.iter().enumerate() {
        joined(*id, decoder)?;
        boxes.push(match &plan.geometry {
            FaceGeometry::Empty => nowhere,
            FaceGeometry::PlanarRegions(_) => return None,
            FaceGeometry::Planar(plan) => {
                if normals[k].is_none() {
                    let (_, rings) = loops_of(&[k as u32], reading, shell, decoder, quality)?;
                    let (regions, largest) = regions(&rings)?;
                    if regions.len() != 1 || regions[0].1.len() + 1 != rings.len() {
                        return None;
                    }
                    normals[k] = Some(spread(&rings[largest]));
                }
                plan.hole_points.iter().fold(round(nowhere, &plan.outer), round)
            }
            _ => match &loops_of(&[k as u32], reading, shell, decoder, quality)?.1[..] {
                [ring] => round(nowhere, ring),
                _ => return None,
            },
        });
    }
    let [low, high] = boxes.iter().fold(nowhere, |[low, high], [from, to]| [low.inf(from), high.sup(to)]);
    let mut parts = UnionFind::new(shell.len());
    let owner = |at: Loop| moved.get(&at).copied().unwrap_or(at.0);
    for [one, other] in edges {
        parts.union(owner(one), owner(other));
    }
    // As near as rounding can move a level of the file there. The other axes have no say.
    let at = |level: f64, side: f64| (level - side).abs() <= side.abs() * tol::PLANE_CORNER_REL;
    let faced = |(k, [from, to]): (usize, [Vector3<f64>; 2])| Faced {
        part: parts.find(k as u32),
        normal: normals[k],
        outermost: shell[k].1.plane.is_some() && (0..3).any(|axis| at(to[axis], low[axis]) || at(from[axis], high[axis])),
    };
    Some(boxes.into_iter().enumerate().map(faced).collect())
}
