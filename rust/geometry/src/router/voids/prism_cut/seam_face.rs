// SPDX-License-Identifier: MPL-2.0
//! Keep the diagonal of a subdivided face off existing material-interface edges.
use super::Mesh;
use crate::kernel::{predicates::orient3d_explicit, Sign};
use crate::math::v3::{cross, dot, normalize, sub};
use crate::mesh_check::{Degenerate, EdgeLedger, Key3, VertexKey};
use rustc_hash::FxHashSet;
use std::ops::Range;

type Edges = FxHashSet<(Key3, Key3)>;

pub(super) struct Conflicts([(VertexKey, Edges); 2]);

impl Conflicts {
    /// An open boundary cannot be fixed by changing an interior diagonal.
    pub(super) fn between(mesh: &Mesh, prior: [(VertexKey, &EdgeLedger); 2]) -> Option<Self> {
        let excess = |(key, before)| {
            let after = EdgeLedger::build(mesh, key, Degenerate::SkipTriangle);
            (!after.is_empty() && after.directed_closed())
                .then(|| (key, after.increased_overuse_edges(before).collect()))
        };
        Some(Self([excess(prior[0])?, excess(prior[1])?]))
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.iter().all(|(_, edges)| edges.is_empty())
    }

    fn contains(&self, a: [f32; 3], b: [f32; 3]) -> bool {
        self.0.iter().any(|(key, edges)| {
            let (Some(a), Some(b)) = (key.point(a), key.point(b)) else {
                return false;
            };
            edges.contains(&(a.min(b), a.max(b)))
        })
    }

    pub(super) fn retriangulate(&self, mut mesh: Mesh, fans: &[Range<usize>]) -> Option<Mesh> {
        let previous = std::mem::take(&mut mesh.indices);
        let mut next = Vec::with_capacity(previous.len());
        let mut cursor = 0;
        for range in fans {
            let fan = &previous[range.clone()];
            let apex = triple(&mesh.positions, fan[0]);
            // The first and last spokes are boundary edges. Each other spoke
            // occurs as the second index of a child after the first child.
            if !fan
                .chunks_exact(3)
                .skip(1)
                .any(|t| self.contains(apex, triple(&mesh.positions, t[1])))
            {
                continue;
            }
            next.extend_from_slice(&previous[cursor..range.start]);
            interior_fan(&mut mesh, fan, &mut next)?;
            cursor = range.end;
        }
        if cursor == 0 {
            return None;
        }
        next.extend_from_slice(&previous[cursor..]);
        mesh.indices = next;
        Some(mesh)
    }
}

fn triple(values: &[f32], i: u32) -> [f32; 3] {
    let start = i as usize * 3;
    [values[start], values[start + 1], values[start + 2]]
}

/// Prefer the existing planar subdivision. An inclined rim needs a centre
/// rounded towards the material side of both incident facets.
fn interior_fan(mesh: &mut Mesh, fan: &[u32], indices: &mut Vec<u32>) -> Option<()> {
    let corners = [fan[0], fan[1], *fan.last()?];
    let pos = |i| triple(&mesh.positions, i).map(f64::from);
    let [a, b, c] = corners.map(pos);
    let center = [0, 1, 2].map(|k| ((a[k] + b[k] + c[k]) / 3.0) as f32);
    let planar = |q| orient3d_explicit(a, b, c, q) == Sign::Zero;
    let (center, normal_corners) = if fan.chunks_exact(3).all(|t| planar(pos(t[2]))) {
        if !planar(center.map(f64::from)) { return None; }
        (center, corners)
    } else {
        // One interior rim point makes a two-facet crease with a shared apex.
        if fan.len() != 6 { return None; }
        let rim = [corners[0], corners[1], fan[2], corners[2]];
        let (p, sample) = super::inclined_seam::center(rim.map(pos))?;
        (p, sample.map(|j| rim[j]))
    };
    let p = center.map(f64::from);
    let face = cross(sub(b, a), sub(c, a));
    let index = u32::try_from(mesh.vertex_count()).ok()?;
    let mut left = corners[0];
    for right in [corners[1]]
        .into_iter()
        .chain(fan.chunks_exact(3).map(|t| t[2]))
        .chain([corners[0]])
    {
        let (u, v) = (pos(left), pos(right));
        if dot(cross(sub(u, p), sub(v, p)), face) <= 0.0 {
            return None;
        }
        indices.extend([index, left, right]);
        left = right;
    }
    if mesh.normals.len() == mesh.positions.len() {
        let [a, b, c] = normal_corners.map(|i| triple(&mesh.normals, i).map(f64::from));
        let n = normalize(
            [0, 1, 2].map(|k| a[k] + b[k] + c[k]),
            crate::math::tol::DIRECTION_MIN_LEN,
        );
        mesh.normals.extend(n.unwrap_or(a).map(|v| v as f32));
    }
    mesh.positions.extend(center);
    Some(())
}
