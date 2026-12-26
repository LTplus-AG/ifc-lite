// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Close the hairline T-junction seams an accepted analytic cut can keep (#5739).
//!
//! The emit gate accepts a cut whose unmatched edges are covered collinearly by
//! reverse edges: two faces subdividing one boundary line differently. On a
//! plan-rotated wall stored in a per-element local frame, up to 64 such edges
//! survived: vertices a few world f32 ulps apart that the cut's weld, sized by
//! the small stored coordinates, left unmerged, plus T-junctions along the
//! seam. This pass re-welds at the world quantum, then splits each open edge
//! at the open-edge endpoints that lie on it, which makes the two subdivisions
//! agree. For a material interface (#11604), keep the original positions and
//! require balanced edges at f32 precision and on the 1 mm grid.
//! A cut whose only defect is such a split is closed the same way (#14552).

use super::super::frame_snap::closed_and_consistently_wound;
use super::super::geom::mesh_signed_volume;
use super::vertex_dedup::{dedup_cut_vertices_within, weld_tolerance};
use super::Mesh;
use crate::mesh_check::{Degenerate, surface_area, EdgeLedger, Key3, VertexKey};

/// The 0.1 mm lattice the closure audits key on.
const LATTICE: VertexKey = VertexKey::GridMul(1.0e4);

/// The most pairs of open edge and split point [`close_split_seams`] compares:
/// about a thousand of each. A cut with more stays as it is.
const MAX_SPLIT_PAIRS: usize = 1 << 20;

/// Split hairline seams when the boundary checks for the host frame pass.
pub(super) fn close_seams(cut: &Mesh, host: &Mesh) -> Option<Mesh> {
    let closed = if host.origin == [0.0; 3] {
        close_material_seams(cut, host)
    } else {
        // The welded pass wants each edge used once each way. Two layers that share
        // an interface never pass that, whichever frame they are stored in (#14569).
        close_welded_seams(cut, host).or_else(|| close_material_seams(cut, host))
    };
    closed.or_else(|| close_split_seams(cut, host))
}

/// A cut with no surplus edge use, whose faces only split shared lines at
/// different points: give both sides the same points (#14552). Consolidation
/// can leave this around round openings. Accepted only if every edge is then
/// paired, at f32 precision and on the audit lattice.
fn close_split_seams(cut: &Mesh, host: &Mesh) -> Option<Mesh> {
    let ledgers = |mesh: &Mesh| {
        [VertexKey::BitsZeroFolded, LATTICE].map(|key| EdgeLedger::build(mesh, key, Degenerate::SkipTriangle))
    };
    if !ledgers(cut).iter().all(|ledger| ledger.multiplicity_defects().is_clean()) {
        return None;
    }
    let mut closed = close_t_junctions(cut, crate::kernel::mesh_bridge::SNAP_GRID, VertexKey::BitsZeroFolded, None, MAX_SPLIT_PAIRS)?;
    // Two of the points can lie closer together than the kernel's grid.
    if closed.needs_degenerate_cleanup() {
        closed = super::stored_seam::collapse_short_edge(closed, host)?;
    }
    ledgers(&closed).iter().all(EdgeLedger::strictly_paired).then_some(closed)
}

fn close_welded_seams(cut: &Mesh, host: &Mesh) -> Option<Mesh> {
    let welded = dedup_cut_vertices_within(cut, host, true);
    let tol = weld_tolerance(&welded, host, &vec![true; welded.positions.len() / 3], true);
    let closed = close_t_junctions(&welded, tol, LATTICE, None, usize::MAX)?;
    if !closed_and_consistently_wound(&closed) { return None; }
    // The split moves nothing; the weld moves each vertex by at most `tol`, so
    // the enclosed volume can move by at most `tol` times the surface area.
    let (before, after) = (mesh_signed_volume(cut), mesh_signed_volume(&closed));
    ((after - before).abs() <= tol * surface_area(cut)?).then_some(closed)
}

/// A multi-shell cut can have four uses of existing material-interface edges.
/// Split a T-junction without moving its endpoints or introducing additional
/// uses of any shared edge. Audit both the actual output and the millimetre grid.
fn close_material_seams(cut: &Mesh, host: &Mesh) -> Option<Mesh> {
    let exact = VertexKey::BitsZeroFolded;
    let grid = VertexKey::GridMul(1e3);
    let before = EdgeLedger::build(cut, grid, Degenerate::SkipTriangle);
    if before.directed_closed() || before.multiplicity_defects().over_used == 0
        || EdgeLedger::closed_shell_ranges(host)?.len() < 2 {
        return None;
    }
    let mut fans = Vec::new();
    let mut repaired = close_t_junctions(cut, crate::kernel::mesh_bridge::SNAP_GRID, exact, Some(&mut fans), usize::MAX)?;
    let before_exact = EdgeLedger::build(cut, exact, Degenerate::SkipTriangle);
    let conflicts = |mesh: &Mesh| {
        super::seam_face::Conflicts::between(mesh, [(exact, &before_exact), (grid, &before)])
    };
    let surplus = conflicts(&repaired)?;
    if !surplus.is_empty() {
        repaired = surplus.retriangulate(repaired, &fans)?;
        if !conflicts(&repaired)?.is_empty() { return None; }
    }
    if !repaired.needs_degenerate_cleanup() { return Some(repaired); }
    let finished = super::stored_seam::finish(repaired, host)?;
    conflicts(&finished)?.is_empty().then_some(finished)
}

#[inline]
fn vertex_pos(cut: &Mesh, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [cut.positions[b] as f64, cut.positions[b + 1] as f64, cut.positions[b + 2] as f64]
}

/// The lattice cell of vertex `i` (`vertex_pos` is the exact f32 widening).
#[inline]
fn vertex_key(cut: &Mesh, lattice: VertexKey, i: u32) -> Key3 {
    let b = i as usize * 3;
    lattice.point([cut.positions[b], cut.positions[b + 1], cut.positions[b + 2]]).unwrap_or_default()
}

/// Candidate split points on open edge `(a, b)`, ordered along `a -> b`.
fn edge_split_hits(
    cut: &Mesh,
    a: u32,
    b: u32,
    candidates: &[u32],
    tol: f64,
    end_tol: f64,
    lattice: VertexKey,
) -> Vec<(f64, u32)> {
    let (pa, pb) = (vertex_pos(cut, a), vertex_pos(cut, b));
    let (ka, kb) = (vertex_key(cut, lattice, a), vertex_key(cut, lattice, b));
    let ab = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    let len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    let len = len2.sqrt();
    let mut hits: Vec<(f64, u32)> = Vec::new();
    for &q in candidates {
        let pq = vertex_pos(cut, q);
        let kq = vertex_key(cut, lattice, q);
        if kq == ka || kq == kb {
            continue;
        }
        let aq = [pq[0] - pa[0], pq[1] - pa[1], pq[2] - pa[2]];
        let s = (aq[0] * ab[0] + aq[1] * ab[1] + aq[2] * ab[2]) / len2;
        if s * len <= end_tol || (1.0 - s) * len <= end_tol {
            continue;
        }
        let off = [pa[0] + s * ab[0] - pq[0], pa[1] + s * ab[1] - pq[1], pa[2] + s * ab[2] - pq[2]];
        if off[0] * off[0] + off[1] * off[1] + off[2] * off[2] > tol * tol {
            continue;
        }
        hits.push((s, q));
    }
    // Deterministic: by position along the edge, then by index.
    hits.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.cmp(&y.1)));
    hits.dedup_by(|x, y| vertex_key(cut, lattice, x.1) == vertex_key(cut, lattice, y.1));
    hits
}

/// A point within the distance tolerance can still turn a sliver inside out.
/// Every subdivision must face forward.
fn subdivision_faces_forward(
    cut: &Mesh,
    a: u32,
    b: u32,
    apex_idx: u32,
    hits: &[(f64, u32)],
) -> bool {
    use crate::math::v3::{cross, dot, sub};
    let (pa, pb, apex) = (vertex_pos(cut, a), vertex_pos(cut, b), vertex_pos(cut, apex_idx));
    let face = cross(sub(pa, apex), sub(pb, apex));
    let mut prev = pa;
    for next in hits.iter().map(|&(_, q)| vertex_pos(cut, q)).chain([pb]) {
        if dot(cross(sub(prev, apex), sub(next, apex)), face) <= 0.0 {
            return false;
        }
        prev = next;
    }
    true
}

fn append_split_attributes(closed: &mut Mesh, cut: &Mesh, attributes: Vec<(u32, u32, u32, f64)>) {
    let normal = |i: u32| [0, 1, 2].map(|k| f64::from(cut.normals[3 * i as usize + k]));
    for (q, a, b, fraction) in attributes {
        let (na, nb) = (normal(a), normal(b));
        let mixed = [0, 1, 2].map(|k| na[k] + fraction * (nb[k] - na[k]));
        let n = crate::math::v3::normalize(mixed, crate::math::tol::DIRECTION_MIN_LEN).unwrap_or(na);
        closed.positions.extend_from_slice(&cut.positions[3 * q as usize..3 * q as usize + 3]);
        closed.normals.extend(n.map(|v| v as f32));
    }
}

/// Split open edges at existing endpoints within `tol`. After a weld, ignore
/// its endpoint band; on the exact keys even a very short sub-edge is real.
/// Callers certify the resulting boundary in its original frame. Every open edge
/// is compared with every endpoint; above `max_pairs` nothing is done.
fn close_t_junctions(
    cut: &Mesh,
    tol: f64,
    lattice: VertexKey,
    mut fans: Option<&mut Vec<std::ops::Range<usize>>>,
    max_pairs: usize,
) -> Option<Mesh> {
    let exact = lattice == VertexKey::BitsZeroFolded;
    let end_tol = if exact { 0.0 } else { tol };
    let vc = cut.positions.len() / 3;
    if cut.indices.iter().any(|&i| i as usize >= vc) {
        return None;
    }
    // Only a zero-length edge is skipped; its triangle's other edges still count.
    let ledger = EdgeLedger::build(cut, lattice, Degenerate::SkipEdge);
    let open = |a: u32, b: u32| {
        let (ka, kb) = (vertex_key(cut, lattice, a), vertex_key(cut, lattice, b));
        ka != kb && ledger.net(ka, kb) != 0
    };
    // Candidate split points: every endpoint of an open edge, in index order.
    let mut candidates: Vec<u32> = Vec::new();
    for t in cut.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            if open(a, b) {
                candidates.extend([a, b]);
            }
        }
    }
    let open_edges = candidates.len() / 2;
    candidates.sort_unstable();
    candidates.dedup();
    if candidates.is_empty() || open_edges.saturating_mul(candidates.len()) > max_pairs {
        return None;
    }

    let restored_set = cut.restored_index_set();
    let mut new_restored = Vec::new();
    let mut indices = Vec::with_capacity(cut.indices.len() + 16);
    let mut changed = false;
    let mut attributes = Vec::new();
    for (tri_idx, t) in cut.indices.chunks_exact(3).enumerate() {
        let mut ring: Vec<u32> = Vec::with_capacity(6);
        let mut split_edges = [false; 3];
        for (e, (a, b)) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])].into_iter().enumerate() {
            ring.push(a);
            if !open(a, b) {
                continue;
            }
            let hits = edge_split_hits(cut, a, b, &candidates, tol, end_tol, lattice);
            if !hits.is_empty() {
                if exact && !subdivision_faces_forward(cut, a, b, t[(e + 2) % 3], &hits) {
                    return None;
                }
                split_edges[e] = true;
                for (fraction, q) in hits {
                    if !exact || cut.normals.len() != cut.positions.len() {
                        ring.push(q);
                    } else {
                        // The opposite face can have a different normal at q.
                        // Keep its position but shade this face along its own edge.
                        ring.push(u32::try_from(vc + attributes.len()).ok()?);
                        attributes.push((q, a, b, fraction));
                    }
                }
            }
        }
        if !split_edges.contains(&true) {
            if let Some(ref set) = restored_set {
                if set.contains(&(tri_idx as u32)) {
                    new_restored.push((indices.len() / 3) as u32);
                }
            }
            indices.extend_from_slice(t);
            continue;
        }
        // Fan from the corner whose two incident edges are both unsplit: every
        // fan triangle then spans a split edge's sub-segment and that corner, so
        // none is degenerate. Two or more split edges have no such corner.
        let apex_corner = (0..3).find(|&c| !split_edges[c] && !split_edges[(c + 2) % 3])?;
        let apex = ring.iter().position(|&v| v == t[apex_corner])?;
        let start = indices.len();
        let n = ring.len();
        for k in 1..n - 1 {
            indices.extend_from_slice(&[ring[apex], ring[(apex + k) % n], ring[(apex + k + 1) % n]]);
        }
        if let Some(ref set) = restored_set {
            if set.contains(&(tri_idx as u32)) {
                new_restored.extend((start / 3) as u32..(indices.len() / 3) as u32);
            }
        }
        if let Some(fans) = &mut fans {
            fans.push(start..indices.len());
        }
        changed = true;
    }
    if !changed {
        return None;
    }
    let mut closed = cut.clone();
    append_split_attributes(&mut closed, cut, attributes);
    closed.indices = indices;
    if restored_set.is_some() {
        closed.restored_needles = new_restored;
    }
    // Per-triangle plane tags no longer line up with the new index buffer.
    closed.plane_tags = None;
    Some(closed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nalgebra::{Point3, Vector3};

    /// A tetrahedron whose face A-B-D is split at M, the midpoint of A-B, while
    /// the face across A-B is not: one T-junction, 2 open directed edges.
    fn t_junction_tetrahedron(far: f64) -> Mesh {
        let mut mesh = Mesh::new();
        let (a, b, c, d) = ([far, 0.0, 0.0], [far + 1.0, 0.0, 0.0], [far, 1.0, 0.0], [far, 0.0, 1.0]);
        let m = [far + 0.5, 0.0, 0.0];
        for p in [a, b, c, d, m] {
            mesh.add_vertex(Point3::new(p[0], p[1], p[2]), Vector3::zeros());
        }
        let (a, b, c, d, m) = (0, 1, 2, 3, 4);
        for t in [[a, c, b], [a, m, d], [m, b, d], [b, c, d], [a, d, c]] {
            mesh.add_triangle(t[0], t[1], t[2]);
        }
        mesh
    }

    #[test]
    fn t_junction_is_split_and_the_cut_closes_5739() {
        let cut = t_junction_tetrahedron(0.0);
        assert!(!closed_and_consistently_wound(&cut), "premise: the T-junction leaves it open");
        let closed = close_welded_seams(&cut, &cut).expect("the seam closes");
        assert!(closed_and_consistently_wound(&closed));
        assert_eq!(closed.positions, cut.positions, "no vertex moves or is added");
        assert_eq!(closed.triangle_count(), cut.triangle_count() + 1);
    }

    #[test]
    fn a_missing_face_is_not_papered_over_5739() {
        let mut cut = t_junction_tetrahedron(0.0);
        cut.indices.truncate(cut.indices.len() - 3);
        assert!(close_welded_seams(&cut, &cut).is_none(), "a hole is not a seam");
        assert!(close_split_seams(&cut, &cut).is_none(), "a hole is not a seam");
    }

    #[test]
    fn a_split_edge_of_a_single_body_in_world_coordinates_is_closed_14552() {
        let cut = t_junction_tetrahedron(3.0);
        assert!(close_material_seams(&cut, &cut).is_none(), "premise: not a seam between two bodies");
        let closed = close_seams(&cut, &cut).expect("the split edge closes");
        assert!(closed_and_consistently_wound(&closed));
        assert_eq!(closed.positions[..cut.positions.len()], cut.positions, "no vertex moves");
        assert_eq!(closed.triangle_count(), cut.triangle_count() + 1);
    }

    #[test]
    fn a_split_edge_beside_a_doubled_face_is_left_alone_14552() {
        let mut cut = t_junction_tetrahedron(0.0);
        cut.indices.extend_from_within(9..12);
        assert!(close_split_seams(&cut, &cut).is_none(), "a doubled face is not a split seam");
    }

    /// One closed shell, an `n`-sided prism, whose side faces split each top edge at its
    /// midpoint while the top does not: `n` split seams.
    fn prism_with_split_rim(n: u32) -> Mesh {
        let mut mesh = Mesh::new();
        let at = |i: f64| (i * std::f64::consts::TAU / f64::from(n)).sin_cos();
        let mut add = |x: f64, y: f64, z: f64| mesh.add_vertex(Point3::new(x, y, z), Vector3::zeros());
        for i in 0..n {
            let ((s, c), (sn, cn)) = (at(f64::from(i)), at(f64::from(i + 1)));
            add(20.0 * c, 20.0 * s, 0.0);
            add(20.0 * c, 20.0 * s, 1.0);
            add(10.0 * (c + cn), 10.0 * (s + sn), 1.0);
        }
        add(0.0, 0.0, 0.0);
        add(0.0, 0.0, 1.0);
        let (low, high) = (3 * n, 3 * n + 1);
        for i in 0..n {
            let (a, b) = (3 * i, 3 * ((i + 1) % n));
            for t in [[a, b, b + 1], [a, b + 1, a + 2], [a, a + 2, a + 1], [high, a + 1, b + 1], [low, b, a]] {
                mesh.add_triangle(t[0], t[1], t[2]);
            }
        }
        mesh
    }

    #[test]
    fn a_cut_with_very_many_split_seams_is_left_alone_14552() {
        let few = prism_with_split_rim(64);
        assert!(!closed_and_consistently_wound(&few), "premise: the rim is split on one side only");
        let closed = close_seams(&few, &few).expect("64 seams close");
        assert!(closed_and_consistently_wound(&closed));
        assert_eq!(closed.triangle_count(), few.triangle_count() + 64);
        // 3 open edges and 2 points per side: above the limit from 419 sides.
        assert!(close_split_seams(&prism_with_split_rim(418), &few).is_some());
        assert!(close_split_seams(&prism_with_split_rim(419), &few).is_none());
    }

    #[test]
    fn t_junction_split_remaps_restored_needles() {
        let mut cut = t_junction_tetrahedron(0.0);
        cut.restored_needles = vec![4];
        let closed = close_welded_seams(&cut, &cut).expect("the seam closes");
        assert_eq!(closed.restored_needles, vec![5], "splitting face 0 shifts face 4 to 5");

        let mut cut_split = t_junction_tetrahedron(0.0);
        cut_split.restored_needles = vec![0, 4];
        let closed_split = close_welded_seams(&cut_split, &cut_split).expect("the seam closes");
        assert_eq!(closed_split.restored_needles, vec![0, 1, 5], "split face fans to [0, 1] and shifts 4 -> 5");
    }
}
