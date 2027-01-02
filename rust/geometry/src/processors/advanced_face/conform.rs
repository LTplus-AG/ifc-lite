// SPDX-License-Identifier: MPL-2.0
//! Shell-local agreement for partial cylinders with mixed or point rims.
//! Identify neighbours by shared IfcEdgeCurve references. Commit all edits together.
use self::flat::{Edits, Rims, Step};
use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, Key3, VertexKey};
use crate::Point3;
use nalgebra::Matrix4;

mod cylinder;
mod flat;
mod neighbours;
mod topology;
pub(in crate::processors) use topology::prepare;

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

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn key(p: &P) -> Key3 {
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
    let mut pts = Vec::with_capacity(buf.0.len() / 3);
    for p in buf.0.chunks_exact(3) {
        pts.push(P::new(p[0] as f64, p[1] as f64, p[2] as f64));
    }
    Some(pts)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn pack(pts: &[P], indices: Vec<u32>) -> Buffers {
    let mut positions = Vec::with_capacity(3 * pts.len());
    for p in pts {
        positions.extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
    }
    (positions, indices)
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
    // A plain loop. `collect` would compile the table walk twice.
    let mut steps = Vec::new();
    for (a, b, _) in ledger.unbalanced() {
        steps.push([a, b]);
    }
    drop(ledger);
    Some(flat::ordered_steps(steps))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn path(buf: &Buffers, from: &P, to: &P) -> Option<Vec<P>> {
    trace(&boundary(buf)?, from, to)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn trace(steps: &[Step], from: &P, to: &P) -> Option<Vec<P>> {
    if steps.windows(2).any(|w| w[0][0] == w[1][0]) {
        return None;
    }
    let mut walk = vec![*from];
    let mut current = key(from);
    let end = key(to);
    while current != end {
        // Each source has just one successor. More hops than edges
        // would repeat a source without ever reaching the destination.
        if walk.len() > steps.len() {
            return None;
        }
        let i = flat::search(steps.len(), &|i| &steps[i][0], &current).ok()?;
        current = steps[i][1];
        walk.push(P::from(current.map(|x| f32::from_bits(x as u32) as f64)));
    }
    (walk.len() >= 2).then_some(walk)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn aspect(a: &P, b: &P, c: &P) -> f64 {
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

/// Whether the mesh's outer boundary walks every step of `chains` backwards.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn mates(buf: &Buffers, chains: &[Vec<P>]) -> bool {
    let Some(outside) = boundary(buf) else {
        return false;
    };
    chains.iter().all(|chain| {
        chain.windows(2).all(|w| {
            let step = [key(&w[1]), key(&w[0])];
            flat::search(
                outside.len(),
                &|i| outside[i].as_flattened(),
                step.as_flattened(),
            )
            .is_ok()
        })
    })
}

/// One transaction's replacements, held back until every shared chain agrees.
#[derive(Default)]
struct Staged {
    edits: Edits,
    caps: Rims,
    flat_rims: Rims,
    pairs: Rims,
}

impl Patch {
    /// Read one trim from the face across it, and stage that face's share.
    /// `ends` counts the generators and the cap arcs met so far.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn trim(
        &self,
        edge: &Edge,
        faces: &[Option<Buffers>],
        staged: &mut Staged,
        ends: &mut [usize; 2],
    ) -> Option<Vec<P>> {
        let mate = faces[edge.mate].as_ref()?;
        if edge.circle && edge.planar {
            ends[1] += 1;
            let chain = self.arc(edge, mate)?;
            flat::add_rim(&mut staged.caps, edge.mate, &chain);
            return Some(chain);
        }
        if self.generator(edge) {
            ends[0] += 1;
            // Keep only the authored interval of a point rim. Its
            // generator must already pair with the unmodified mate.
            let chain = path(faces[self.index].as_ref()?, &edge.from, &edge.to)?;
            if !self.point_rims && edge.planar && chain.len() > 2 {
                if mate.0.len() > 3 * MAX_POINTS || mate.1.len() > 6 * MAX_POINTS {
                    return None;
                }
                let buf = flat::split_target(&mut staged.edits, edge.mate, mate)?;
                neighbours::split(buf, &chain)?;
            }
            return Some(chain);
        }
        let mut chain = path(mate, &edge.to, &edge.from)?;
        if self.point_rims && edge.planar {
            flat::add_rim(&mut staged.flat_rims, edge.mate, &chain);
        }
        chain.reverse();
        Some(chain)
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn stage(&self, faces: &[Option<Buffers>], staged: &mut Staged) -> Option<()> {
        let mut paths = Vec::new();
        let mut ends = [0; 2];
        for edge in &self.edges {
            let chain = self.trim(edge, faces, staged, &mut ends)?;
            flat::add_rim(&mut staged.pairs, edge.mate, &chain);
            paths.push(chain);
        }
        let expected_circles = if self.point_rims { 0 } else { 2 };
        if ends != [2, expected_circles] {
            return None;
        }
        flat::stage(&mut staged.edits, self.index, self.mesh(&paths)?)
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

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn build(&self, faces: &[Option<Buffers>]) -> Option<Edits> {
        let mut staged = Staged::default();
        for patch in &self.0 {
            patch.stage(faces, &mut staged)?;
        }
        for (i, rims) in &staged.flat_rims {
            if let [a, b] = rims.as_slice() {
                let mate = faces[*i].as_ref()?;
                if neighbours::rim_ear(mate, a)? || neighbours::rim_ear(mate, b)? {
                    let strip = neighbours::flat_strip(mate, a, b)?;
                    flat::stage(&mut staged.edits, *i, strip)?;
                }
            }
        }
        for (i, arcs) in &staged.caps {
            let cap = neighbours::cap(faces[*i].as_ref()?, arcs)?;
            flat::stage(&mut staged.edits, *i, cap)?;
        }
        for (i, chains) in &staged.pairs {
            let buf = match flat::slot(&staged.edits, *i) {
                Ok(at) => &staged.edits[at].1,
                Err(_) => faces[*i].as_ref()?,
            };
            if !mates(buf, chains) {
                return None;
            }
        }
        Some(staged.edits)
    }
}

#[cfg(test)]
#[path = "conform/transaction_tests.rs"]
mod transaction_tests;
