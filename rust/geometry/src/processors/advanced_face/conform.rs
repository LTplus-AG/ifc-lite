// SPDX-License-Identifier: MPL-2.0
//! Shell-local agreement for partial cylinders with mixed or point rims.
//! Identify neighbours by shared IfcEdgeCurve references. Commit all edits together.
use self::flat::{Edits, Rims, Step};
use super::{curves::extract_vertex_coords, plan::FaceGeometry, FacePlan};
use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, Key3, VertexKey};
use crate::{math::tol, Point3};
use ifc_lite_core::{slot, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Vector3};

mod cylinder;
mod flat;
mod neighbours;

type Buffers = (Vec<f32>, Vec<u32>);
type P = Point3<f64>;
const MAX_POINTS: usize = 4096;
const MAX_EDGES: usize = 16384;

#[derive(Debug, Clone)]
pub(in crate::processors) struct Shell(Vec<Patch>);

#[derive(Debug, Clone)]
struct Patch {
    index: usize,
    point_rims: bool,
    world: Matrix4<f64>,
    local: Matrix4<f64>,
    radius: f64,
    start: f64,
    span: f64,
    reverse: bool,
    edges: Vec<Edge>,
}

#[derive(Debug, Clone)]
struct Edge {
    mate: usize,
    from: P,
    to: P,
    circle: bool,
    planar: bool,
}

fn eligible(plan: &FacePlan) -> bool {
    let FaceGeometry::Cylinder(c) = &plan.geometry else {
        return false;
    };
    !c.full_turn
        && c.bottom_rim.len() == 2
        && c.top_rim.len() > 2
        && c.bottom_rim[1].0 <= tol::EDGE_SEGMENT_ANGLE
        && !c.start_mid_heights.is_empty()
        && !c.end_mid_heights.is_empty()
        && c.interior_heights.is_empty()
}

// Only the tall, six-step synthetic strip from refine_point_rims. The two
// heights are global extrema, not complete constant-height boundary arcs.
fn point_strip(plan: &FacePlan) -> bool {
    let FaceGeometry::Cylinder(c) = &plan.geometry else {
        return false;
    };
    !c.full_turn
        && !c.interior_heights.is_empty()
        && !c.start_mid_heights.is_empty()
        && !c.end_mid_heights.is_empty()
        && c.bottom_rim.len() == 7
        && c.bottom_rim == c.top_rim
        && c.bottom_rim[6].0 <= tol::EDGE_SEGMENT_ANGLE
}

/// Bound the additional topology lookup independently of tessellation.
pub(in crate::processors) fn prepare<'a>(
    faces: impl Iterator<Item = (usize, u32, &'a FacePlan)> + Clone,
    decoder: &mut EntityDecoder,
) -> Option<Shell> {
    // Leave the existing mixed-shell transaction independent of this case.
    let point_rims = !faces.clone().any(|(_, _, p)| eligible(p));
    if point_rims && !faces.clone().any(|(_, _, p)| point_strip(p)) {
        return None;
    }
    let mut uses = Vec::new();
    let mut targets = Vec::new();
    let mut room = MAX_EDGES;
    for (index, id, plan) in faces {
        room = room.checked_sub(1)?;
        let target = if point_rims {
            point_strip(plan)
        } else {
            eligible(plan)
        };
        let planar = matches!(&plan.geometry, FaceGeometry::Planar(p) if p.hole_points.is_empty());
        let face = decoder.decode_by_id(id).ok()?;
        let bounds = face.get_list(slot::IfcFace::BOUNDS.index())?;
        if target && bounds.len() != 1 {
            return None;
        }
        let mut edges = Vec::new();
        for bound in bounds {
            room = room.checked_sub(1)?;
            let bound = decoder.resolve_ref(bound).ok()??;
            let ring = decoder
                .resolve_ref(bound.get(slot::IfcFaceBound::BOUND.index())?)
                .ok()??;
            if ring.ifc_type != IfcType::IfcEdgeLoop {
                continue;
            }
            let list = ring.get(slot::IfcEdgeLoop::EDGE_LIST.index())?.as_list()?;
            room = room.checked_sub(list.len())?;
            for entry in list {
                let oe = decoder.resolve_ref(entry).ok()??;
                let ec = oe
                    .get(slot::IfcOrientedEdge::EDGE_ELEMENT.index())?
                    .as_entity_ref()?;
                uses.push((ec, index, planar));
                if target {
                    edges.push((ec, oe.get_bool(slot::IfcOrientedEdge::ORIENTATION.index())?));
                }
            }
        }
        if target {
            let expected = if point_rims { 5 } else { 6 };
            if edges.len() != expected || targets.len() >= 16 {
                return None;
            }
            targets.push((index, plan, edges));
        }
    }
    // Equal edge IDs retain their original face traversal order.
    let order = flat::order(uses.len(), &|i, j| {
        uses[i].0.cmp(&uses[j].0).then(i.cmp(&j))
    });
    let mut patches = Vec::new();
    for (index, plan, steps) in targets {
        let FaceGeometry::Cylinder(c) = &plan.geometry else {
            return None;
        };
        let rtc = Vector3::new(c.rtc.0, c.rtc.1, c.rtc.2);
        let mut world = c.axis_transform;
        for j in 0..3 {
            world[(j, 3)] -= rtc[j];
        }
        let mut edges = Vec::new();
        for (edge, forward) in steps {
            let start = order.partition_point(|&i| uses[i].0 < edge);
            let end = order.partition_point(|&i| uses[i].0 <= edge);
            let [a, b] = order[start..end] else {
                return None;
            };
            let (_, mate, planar) = uses[if uses[a].1 == index { b } else { a }];
            if mate == index {
                return None;
            }
            let ec = decoder.decode_by_id(edge).ok()?;
            let geom = decoder
                .resolve_ref(ec.get(slot::IfcEdgeCurve::EDGE_GEOMETRY.index())?)
                .ok()??;
            if point_rims && geom.ifc_type != IfcType::IfcBSplineCurveWithKnots {
                return None;
            }
            let mut vertex = |slot: usize| {
                let v = decoder.resolve_ref(ec.get(slot)?).ok()??;
                Some(extract_vertex_coords(&v, decoder)? - rtc)
            };
            let a = vertex(slot::IfcEdge::EDGE_START.index())?;
            let b = vertex(slot::IfcEdge::EDGE_END.index())?;
            let (from, to) = if forward { (a, b) } else { (b, a) };
            edges.push(Edge {
                mate,
                from,
                to,
                planar,
                circle: geom.ifc_type == IfcType::IfcCircle,
            });
        }
        patches.push(Patch {
            index,
            point_rims,
            world,
            local: world.try_inverse()?,
            radius: c.radius,
            start: c.bottom_rim[0].1,
            span: c.bottom_rim.last()?.0,
            reverse: plan.reverse,
            edges,
        });
    }
    Some(Shell(patches))
}

fn key(p: P) -> Key3 {
    bits_zero_folded([p.x as f32, p.y as f32, p.z as f32])
}

// EdgeLedger assumes valid indices. Reject malformed or oversized buffers
// before looking up positions or allocating a ledger.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn validate(buf: &Buffers) -> Option<()> {
    let n = buf.0.len() / 3;
    (n <= MAX_POINTS
        && buf.1.len() <= 6 * MAX_POINTS
        && buf.0.len().is_multiple_of(3)
        && buf.1.len().is_multiple_of(3)
        && buf.0.iter().all(|x| x.is_finite())
        && buf.1.iter().all(|&i| (i as usize) < n))
    .then_some(())
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn points(buf: &Buffers) -> Option<Vec<P>> {
    validate(buf)?;
    Some(
        buf.0
            .chunks_exact(3)
            .map(|p| P::new(p[0] as f64, p[1] as f64, p[2] as f64))
            .collect(),
    )
}
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn pack(pts: &[P], indices: Vec<u32>) -> Buffers {
    (
        pts.iter()
            .flat_map(|p| [p.x as f32, p.y as f32, p.z as f32])
            .collect(),
        indices,
    )
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn boundary(buf: &Buffers) -> Option<Vec<Step>> {
    validate(buf)?;
    let ledger = EdgeLedger::build_raw(
        &buf.0,
        &buf.1,
        VertexKey::BitsZeroFolded,
        Degenerate::Reject,
    );
    if ledger.rejected() || !ledger.each_direction_once() {
        return None;
    }
    let steps = ledger.unbalanced().map(|(a, b, _)| (a, b)).collect();
    drop(ledger);
    Some(flat::ordered_steps(steps))
}

fn path(buf: &Buffers, from: P, to: P) -> Option<Vec<P>> {
    trace(&boundary(buf)?, from, to)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn trace(steps: &[Step], from: P, to: P) -> Option<Vec<P>> {
    if steps.windows(2).any(|w| w[0].0 == w[1].0) {
        return None;
    }
    let mut walk = vec![from];
    let mut current = key(from);
    while current != key(to) {
        // Each source has just one successor. More hops than edges
        // would repeat a source without ever reaching the destination.
        if walk.len() > steps.len() {
            return None;
        }
        let i = steps.binary_search_by_key(&current, |s| s.0).ok()?;
        current = steps[i].1;
        walk.push(P::from(current.map(|x| f32::from_bits(x as u32) as f64)));
    }
    (walk.len() >= 2).then_some(walk)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn aspect(a: P, b: P, c: P) -> f64 {
    let l = (a - b)
        .norm_squared()
        .max((a - c).norm_squared())
        .max((b - c).norm_squared());
    let area = (b - a).cross(&(c - a)).norm();
    if area > 0. && area.is_finite() {
        l / area
    } else {
        f64::INFINITY
    }
}

impl Shell {
    pub(in crate::processors) fn apply(self, faces: &mut [Option<Buffers>]) {
        // Never change a cap or neighbour alone if a
        // trim path is ambiguous or any candidate fails its geometry checks.
        if let Some(edits) = self.build(faces) {
            for (i, mesh) in edits {
                faces[i] = Some(mesh);
            }
        }
    }

    fn build(&self, faces: &[Option<Buffers>]) -> Option<Edits> {
        let mut edits = Edits::new();
        let mut caps = Rims::new();
        let mut flat_rims = Rims::new();
        let mut pairs = Vec::new();
        for patch in &self.0 {
            let mut paths = Vec::new();
            let mut generators = 0;
            let mut circles = 0;
            for edge in &patch.edges {
                let mate = faces[edge.mate].as_ref()?;
                let mut chain;
                if edge.circle && edge.planar {
                    circles += 1;
                    chain = patch.arc(edge, mate)?;
                    flat::add_rim(&mut caps, edge.mate, &chain);
                } else if patch.generator(edge) {
                    generators += 1;
                    // Keep only the authored interval of a point rim. Its
                    // generator must already pair with the unmodified mate.
                    chain = path(faces[patch.index].as_ref()?, edge.from, edge.to)?;
                    if !patch.point_rims && edge.planar && chain.len() > 2 {
                        if mate.0.len() > 3 * MAX_POINTS || mate.1.len() > 6 * MAX_POINTS {
                            return None;
                        }
                        let buf = flat::split_target(&mut edits, edge.mate, mate);
                        neighbours::split(buf, &chain)?;
                    }
                } else {
                    chain = path(mate, edge.to, edge.from)?;
                    if patch.point_rims && edge.planar {
                        flat::add_rim(&mut flat_rims, edge.mate, &chain);
                    }
                    chain.reverse();
                }
                pairs.push((edge.mate, chain.clone()));
                paths.push(chain);
            }
            let expected_circles = if patch.point_rims { 0 } else { 2 };
            if generators != 2 || circles != expected_circles {
                return None;
            }
            flat::stage(&mut edits, patch.index, patch.mesh(&paths)?)?;
        }
        for (i, rims) in flat_rims {
            if let [a, b] = rims.as_slice() {
                let mate = faces[i].as_ref()?;
                if neighbours::rim_ear(mate, a)? || neighbours::rim_ear(mate, b)? {
                    let strip = neighbours::flat_strip(mate, a, b)?;
                    flat::stage(&mut edits, i, strip)?;
                }
            }
        }
        for (i, arcs) in caps {
            let slot = edits.binary_search_by_key(&i, |e| e.0).err()?;
            edits.insert(slot, (i, neighbours::cap(faces[i].as_ref()?, &arcs)?));
        }
        for (i, chain) in pairs {
            let buf = match edits.binary_search_by_key(&i, |e| e.0) {
                Ok(slot) => &edits[slot].1,
                Err(_) => faces[i].as_ref()?,
            };
            let outside = boundary(buf)?;
            if !chain
                .windows(2)
                .all(|w| outside.binary_search(&(key(w[1]), key(w[0]))).is_ok())
            {
                return None;
            }
        }
        Some(edits)
    }
}

#[cfg(test)]
#[path = "conform/transaction_tests.rs"]
mod transaction_tests;
