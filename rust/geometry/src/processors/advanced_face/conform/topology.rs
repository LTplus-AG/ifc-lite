// SPDX-License-Identifier: MPL-2.0
//! Find the target cylinders of one shell and the faces across their edges.
//! Read the references once, before any face is tessellated.
use super::super::{curves::extract_vertex_coords, plan::FaceGeometry, FacePlan};
use super::{flat, Edge, Patch, Shell, MAX_EDGES, P};
use crate::math::tol;
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Vector3;

/// Whether a cylinder is a target, and which: `Some(true)` for only the tall,
/// six-step synthetic strip from refine_point_rims, whose two heights are
/// global extrema and not complete constant-height boundary arcs, and
/// `Some(false)` for a strip between a rim without edge points, or of one step,
/// and a rim with them.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn target_kind(plan: &FacePlan) -> Option<bool> {
    let FaceGeometry::Cylinder(c) = &plan.geometry else {
        return None;
    };
    if c.full_turn || c.start_mid_heights.is_empty() || c.end_mid_heights.is_empty() {
        return None;
    }
    let (bottom, top) = (&c.bottom_rim, &c.top_rim);
    let point_rims = !c.interior_heights.is_empty();
    let stepped = if point_rims {
        bottom.len() == 7 && bottom == top
    } else {
        c.awaits_edges || bottom.len() == 2 && top.len() > 2
    };
    (stepped && bottom[bottom.len() - 1].0 <= tol::EDGE_SEGMENT_ANGLE).then_some(point_rims)
}

// Each hop shares one copy of the decode, its error drop and the null check.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn decode(id: Option<u32>, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
    decoder.decode_by_id(id?).ok()
}

/// The entity at `slot` of `entity`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn follow(
    entity: &DecodedEntity,
    slot: usize,
    decoder: &mut EntityDecoder,
) -> Option<DecodedEntity> {
    decode(entity.get_ref(slot), decoder)
}

/// The loop of one face bound.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn bound_loop(bound: &AttributeValue, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
    let bound = decode(bound.as_entity_ref(), decoder)?;
    follow(&bound, slot::IfcFaceBound::BOUND.index(), decoder)
}

/// One oriented edge's curve, and whether it runs forward when that is stated.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_use(entry: &AttributeValue, decoder: &mut EntityDecoder) -> Option<(u32, Option<bool>)> {
    let oe = decode(entry.as_entity_ref(), decoder)?;
    let curve = oe.get_ref(slot::IfcOrientedEdge::EDGE_ELEMENT.index())?;
    Some((
        curve,
        oe.get_bool(slot::IfcOrientedEdge::ORIENTATION.index()),
    ))
}

/// Every use of an edge curve as (curve, face, face is planar without holes).
struct Topology {
    uses: Vec<(u32, usize, bool)>,
    room: usize,
}

impl Topology {
    /// Record one face's edges. A target also returns its own directed edges.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn read(
        &mut self,
        (index, id, plan): (usize, u32, &FacePlan),
        target: bool,
        decoder: &mut EntityDecoder,
    ) -> Option<Vec<(u32, bool)>> {
        self.room = self.room.checked_sub(1)?;
        let planar = matches!(&plan.geometry, FaceGeometry::Planar(p) if p.hole_points.is_empty());
        let face = decode(Some(id), decoder)?;
        let bounds = face.get_list(slot::IfcFace::BOUNDS.index())?;
        if target && bounds.len() != 1 {
            return None;
        }
        let mut edges = Vec::new();
        for bound in bounds {
            self.room = self.room.checked_sub(1)?;
            let ring = bound_loop(bound, decoder)?;
            if ring.ifc_type != IfcType::IfcEdgeLoop {
                continue;
            }
            let list = ring.get(slot::IfcEdgeLoop::EDGE_LIST.index())?.as_list()?;
            self.room = self.room.checked_sub(list.len())?;
            for entry in list {
                let (ec, forward) = edge_use(entry, decoder)?;
                self.uses.push((ec, index, planar));
                if target {
                    edges.push((ec, forward?));
                }
            }
        }
        Some(edges)
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn vertex(
    ec: &DecodedEntity,
    slot: usize,
    rtc: Vector3<f64>,
    decoder: &mut EntityDecoder,
) -> Option<P> {
    let v = follow(ec, slot, decoder)?;
    Some(extract_vertex_coords(&v, decoder)? - rtc)
}

/// Whether an edge curve is a circle, and its two ends. A point rim needs splines.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn curve(
    edge: u32,
    point_rims: bool,
    rtc: Vector3<f64>,
    decoder: &mut EntityDecoder,
) -> Option<(bool, P, P)> {
    let ec = decode(Some(edge), decoder)?;
    let geom = follow(&ec, slot::IfcEdgeCurve::EDGE_GEOMETRY.index(), decoder)?.ifc_type;
    if point_rims && geom != IfcType::IfcBSplineCurveWithKnots {
        return None;
    }
    let a = vertex(&ec, slot::IfcEdge::EDGE_START.index(), rtc, decoder)?;
    let b = vertex(&ec, slot::IfcEdge::EDGE_END.index(), rtc, decoder)?;
    Some((geom == IfcType::IfcCircle, a, b))
}

/// Where the uses of edges from `edge` up begin in `order`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn first_use(uses: &[(u32, usize, bool)], order: &[usize], edge: u64) -> usize {
    order.partition_point(|&i| u64::from(uses[i].0) < edge)
}

/// One target face, its plan and its directed edges.
type Target<'a> = (usize, &'a FacePlan, Vec<(u32, bool)>);

/// Place one target and pair each of its edges with the face across it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn patch(
    (index, plan, steps): &Target<'_>,
    point_rims: bool,
    uses: &[(u32, usize, bool)],
    order: &[usize],
    decoder: &mut EntityDecoder,
) -> Option<Patch> {
    let FaceGeometry::Cylinder(c) = &plan.geometry else {
        return None;
    };
    let rtc = Vector3::new(c.rtc.0, c.rtc.1, c.rtc.2);
    let mut world = c.axis_transform;
    for j in 0..3 {
        world[(j, 3)] -= rtc[j];
    }
    let mut edges = Vec::new();
    for &(edge, forward) in steps {
        let edge_id = u64::from(edge);
        let shared = first_use(uses, order, edge_id)..first_use(uses, order, edge_id + 1);
        let [a, b] = order[shared] else {
            return None;
        };
        let (_, mate, planar) = uses[if uses[a].1 == *index { b } else { a }];
        if mate == *index {
            return None;
        }
        let (circle, a, b) = curve(edge, point_rims, rtc, decoder)?;
        let (from, to) = if forward { (a, b) } else { (b, a) };
        edges.push(Edge {
            mate,
            from,
            to,
            circle,
            planar,
        });
    }
    Some(Patch {
        index: *index,
        point_rims,
        world,
        local: world.try_inverse()?,
        radius: c.radius,
        start: c.bottom_rim[0].1,
        span: c.bottom_rim.last()?.0,
        reverse: plan.reverse,
        edges,
    })
}

/// Bound the additional topology lookup independently of tessellation.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn prepare(
    faces: &[(usize, u32, &FacePlan)],
    decoder: &mut EntityDecoder,
) -> Option<Shell> {
    // Leave the existing mixed-shell transaction independent of this case.
    let mut kinds = [false; 2];
    for face in faces {
        if let Some(point_rims) = target_kind(face.2) {
            kinds[usize::from(point_rims)] = true;
        }
    }
    let point_rims = !kinds[0];
    if point_rims && !kinds[1] {
        return None;
    }
    let mut topology = Topology {
        uses: Vec::new(),
        room: MAX_EDGES,
    };
    let mut targets: Vec<Target<'_>> = Vec::new();
    for &face in faces {
        let target = target_kind(face.2) == Some(point_rims);
        let edges = topology.read(face, target, decoder)?;
        if target {
            let expected = if point_rims { 5 } else { 6 };
            if edges.len() != expected || targets.len() >= 16 {
                return None;
            }
            targets.push((face.0, face.2, edges));
        }
    }
    let uses = topology.uses;
    // Equal edge IDs retain their original face traversal order.
    let order = flat::order(uses.len(), &|i, j| {
        uses[i].0.cmp(&uses[j].0).then(i.cmp(&j))
    });
    let mut patches = Vec::new();
    for target in &targets {
        patches.push(patch(target, point_rims, &uses, &order, decoder)?);
    }
    Some(Shell(patches))
}
