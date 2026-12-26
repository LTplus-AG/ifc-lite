// SPDX-License-Identifier: MPL-2.0
//! Carry an accepted material seam through the final void cleanup (#11604).
use super::Mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3::{cross, dot, sub};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::hygiene::clean_void_output;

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
    clean_void_output(&mut repaired);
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
