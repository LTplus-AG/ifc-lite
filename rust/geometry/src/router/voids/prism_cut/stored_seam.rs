// SPDX-License-Identifier: MPL-2.0
//! Carry an accepted material seam through the final void cleanup (#11604).
use super::Mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3::{cross, dot, sub};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::hygiene::clean_cut_candidate;

fn point(mesh: &Mesh, index: u32) -> [f32; 3] {
    let i = index as usize * 3;
    [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]
}

/// Find the one sub-grid edge shared by the slivers. Ambiguous repairs stay
/// on the established route; unrelated small features must not be welded.
fn short_edge(mesh: &Mesh) -> Option<[[f32; 3]; 2]> {
    let mut found = None;
    for t in mesh.indices.chunks_exact(3) {
        for (i, j) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (point(mesh, i), point(mesh, j));
            let delta = sub(a.map(f64::from), b.map(f64::from));
            if a == b || dot(delta, delta) >= SNAP_GRID * SNAP_GRID { continue; }
            let edge = if a < b { [a, b] } else { [b, a] };
            if found.is_some_and(|previous| previous != edge) { return None; }
            found = Some(edge);
        }
    }
    found
}

pub(super) fn finish(mut repaired: Mesh, host: &Mesh) -> Option<Mesh> {
    let edge = short_edge(&repaired);
    clean_cut_candidate(&mut repaired);
    let ledger = EdgeLedger::build(&repaired, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    if ledger.directed_closed() {
        return (!repaired.needs_degenerate_cleanup()).then_some(repaired);
    }
    merge_ends(repaired, edge?, host)
}

/// Remove the slivers on the one sub-grid edge of a closed mesh and merge its
/// ends, which keeps it closed (#14552).
pub(super) fn collapse_short_edge(mut mesh: Mesh, host: &Mesh) -> Option<Mesh> {
    let edge = short_edge(&mesh)?;
    let marked = mesh.restored_index_set().unwrap_or_default();
    let (mut kept, mut restored) = (Vec::with_capacity(mesh.indices.len()), Vec::new());
    for (n, t) in mesh.indices.chunks_exact(3).enumerate() {
        if edge.iter().all(|end| t.iter().any(|&i| point(&mesh, i) == *end)) { continue; }
        if marked.contains(&(n as u32)) { restored.push((kept.len() / 3) as u32); }
        kept.extend_from_slice(t);
    }
    (mesh.indices, mesh.restored_needles, mesh.plane_tags) = (kept, restored, None);
    merge_ends(mesh, edge, host)
}

/// Move one end of `edge` onto the other, keeping an end that is a host vertex.
fn merge_ends(mut repaired: Mesh, [a, b]: [[f32; 3]; 2], host: &Mesh) -> Option<Mesh> {
    let anchored = |p: [f32; 3]| host.positions.chunks_exact(3).any(|v| v == p);
    let (keep, drop) = match (anchored(a), anchored(b)) {
        (true, true) => return None,
        (false, true) => (b, a),
        _ => (a, b),
    };
    // A collapsed or reversed retained triangle is a real change of surface.
    for t in repaired.indices.chunks_exact(3) {
        let p = [t[0], t[1], t[2]].map(|i| point(&repaired, i));
        if !p.contains(&drop) { continue; }
        let normal = |p: [[f32; 3]; 3]| {
            let [a, b, c] = p.map(|v| v.map(f64::from));
            cross(sub(b, a), sub(c, a))
        };
        if dot(normal(p), normal(p.map(|v| if v == drop { keep } else { v }))) <= 0. {
            return None;
        }
    }
    for p in repaired.positions.chunks_exact_mut(3) {
        if p == drop { p.copy_from_slice(&keep); }
    }
    (!repaired.needs_degenerate_cleanup()).then_some(repaired)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Three closed parts, the first and second thinner than the cleanup's grid
    /// near A-B. Dropping their slivers without the split at M and then welding
    /// B to A would fold the first part flat and look closed.
    #[test]
    fn a_thin_part_is_not_folded_flat_14343() {
        let mut parts = Mesh::new();
        parts.positions = [
            [0.0, 0.0, 0.0], [10e-6, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
            [10e-6, 0.5, 0.0], [12.5e-6, -0.25, -5e-6], [1.0, 1.0, 0.0], [1.0, 1.0, 1.0f32],
        ].concat();
        parts.indices = [
            [0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3], [1, 4, 2], [1, 2, 5],
            [1, 5, 4], [2, 4, 5], [2, 6, 4], [2, 4, 7], [2, 7, 6], [4, 6, 7u32],
        ].concat();
        let balances = |mesh: &Mesh| {
            EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle).directed_closed()
        };
        assert!(balances(&parts), "premise: every part is closed");
        // The caller refuses a result whose edges don't balance.
        assert!(!finish(parts, &Mesh::new()).is_some_and(|mesh| balances(&mesh)));
    }
}
