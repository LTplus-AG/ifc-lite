// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for openings in a host whose surface has gaps (#14572).

use super::ClippingProcessor;
use crate::diagnostics::BoolOp;
use crate::kernel::mesh_bridge::subtract_from_capped;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::Mesh;

impl ClippingProcessor {
    /// The cut of `cutters` from `host`, made again with the gaps of the host
    /// capped. `first` is the open cut to improve on, `None` where the accept gates
    /// refused it. `None` where the second one is refused or has no less open edge.
    pub(super) fn recut_open_host(&self, first: Option<&Mesh>, host: &Mesh, cutters: &[&Mesh]) -> Option<Mesh> {
        // The kernel leaves out a triangle that names no vertex; the edge walk over
        // the host's gaps cannot.
        if !self.validate_mesh(host) {
            return None;
        }
        let capped = self.consolidate(subtract_from_capped(host, cutters)?);
        let usable = !capped.is_empty() && self.validate_mesh(&capped) && !self.is_refused(&capped);
        (usable && first.is_none_or(|first| is_less_open(&capped, first))).then_some(capped)
    }

    /// Whether the accept gates refuse `mesh`, without a record of it: it is not
    /// the result yet.
    fn is_refused(&self, mesh: &Mesh) -> bool {
        let failures = self.failure_count();
        let refused = self.accept_gates_reject(BoolOp::Difference, mesh);
        self.truncate_failures(failures);
        refused
    }
}

/// Whether the open edges of `mesh` are surely shorter than those of `other`. Both
/// ends of an edge lie up to 0.87 steps from where they were, and a part of a step is
/// left off, so the length of each is known to 3 steps.
fn is_less_open(mesh: &Mesh, other: &Mesh) -> bool {
    let ((length, edges), (most, others)) = (open_edges(mesh), open_edges(other));
    length.saturating_add(edges.saturating_add(others).saturating_mul(3)) < most
}

/// The length of all open edges, in steps of the grid they are matched on, and their
/// number. Unlike the number, the length hardly depends on where an edge is split.
/// The edges come in no fixed order, so whole numbers are added: their sum has none
/// either.
fn open_edges(mesh: &Mesh) -> (u64, u64) {
    let (mut length, mut edges) = (0u64, 0u64);
    for (a, b, net) in EdgeLedger::build(mesh, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle).unbalanced() {
        let [x, y, z] = [0, 1, 2].map(|k| b[k].abs_diff(a[k]) as f64);
        let net = net.unsigned_abs();
        length = length.saturating_add(((x * x + y * y + z * z).sqrt() as u64).saturating_mul(net));
        edges = edges.saturating_add(net);
    }
    (length, edges)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box from the origin without its far side in x, and a box through it.
    fn tube_and_cutter() -> (Mesh, Mesh) {
        let solid = |lo: [f64; 3], hi: [f64; 3], open: bool| {
            let mut mesh = Mesh::new();
            for t in crate::kernel::arrangement::box_mesh(lo, hi) {
                if open && t.iter().all(|p| p[0] == hi[0]) {
                    continue;
                }
                for p in t {
                    mesh.indices.push(mesh.positions.len() as u32 / 3);
                    mesh.positions.extend(p.map(|c| c as f32));
                    mesh.normals.extend([0.0, 0.0, 1.0]);
                }
            }
            mesh
        };
        (solid([0.0; 3], [4.0, 0.25, 3.0], true), solid([1.0, -0.5, 1.0], [2.0, 0.5, 2.0], false))
    }

    #[test]
    fn an_open_edge_that_is_only_split_is_not_shorter_14572() {
        // One triangle, and the same one with a side split into 32 parts.
        let step = 1.0e-4;
        let at = |k: f64| [k * step, k * step, 0.0];
        let top = [0.0, 320.0 * step, 0.0];
        let mesh = |tris: &[[[f64; 3]; 3]]| {
            let mut mesh = Mesh::new();
            for p in tris.iter().flatten() {
                mesh.indices.push(mesh.positions.len() as u32 / 3);
                mesh.positions.extend(p.map(|c| c as f32));
                mesh.normals.extend([0.0, 0.0, 1.0]);
            }
            mesh
        };
        let whole = mesh(&[[at(0.0), at(32.0), top]]);
        let split = mesh(&(0..32).map(|k| [at(f64::from(k)), at(f64::from(k) + 1.0), top]).collect::<Vec<_>>());
        assert_eq!((open_edges(&whole).1, open_edges(&split).1), (3, 34));
        assert!(!is_less_open(&whole, &split) && !is_less_open(&split, &whole));
        // One that really is shorter counts.
        let long = mesh(&[[at(0.0), at(3200.0), top]]);
        assert!(is_less_open(&whole, &long) && !is_less_open(&long, &whole));
    }

    #[test]
    fn a_host_with_a_triangle_that_names_no_vertex_is_not_cut_again_14572() {
        let (mut host, cutter) = tube_and_cutter();
        let clipper = ClippingProcessor::new();
        let cut = clipper.recut_open_host(None, &host, &[&cutter]);
        if cfg!(feature = "csg_topology_gate") {
            assert!(cut.is_none(), "this gate refuses every open result");
        } else {
            // Seen from its plane the missing side adds nothing, so this is the whole volume.
            let volume = crate::mesh_check::signed_volume_about(&cut.expect("a cut"), &[4.0, 0.0, 0.0]);
            assert!((volume - 2.75).abs() < 1e-3, "{volume}");
        }
        host.indices.extend([0, 1, u32::MAX]);
        assert!(clipper.recut_open_host(None, &host, &[&cutter]).is_none());
        assert_eq!(clipper.failure_count(), 0);
    }
}
