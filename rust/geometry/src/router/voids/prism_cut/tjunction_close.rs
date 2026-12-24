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
//! agree. For a world-frame material interface (#11604), keep the original
//! positions and require balanced edges at f32 precision and on the 1 mm grid.

use super::super::frame_snap::closed_and_consistently_wound;
use super::super::geom::mesh_signed_volume;
use super::vertex_dedup::{dedup_cut_vertices_within, weld_tolerance};
use super::Mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh_check::{
    closed_enough_to_emit, signed_volume_about, surface_area, volume_reference, Degenerate, EdgeLedger, Key3, VertexKey,
};
use std::borrow::Cow;

/// The 0.1 mm lattice the closure audits key on.
const LATTICE: VertexKey = VertexKey::GridMul(1.0e4);

/// Most unmatched edges of a host that are closed: each is compared with every
/// corner on another one. A slab with 576 holes in its outline has 2,168.
const MAX_HOST_SEAMS: usize = 1 << 12;

/// Split hairline seams when the boundary checks for the host frame pass.
pub(super) fn close_seams(cut: &Mesh, host: &Mesh) -> Option<Mesh> {
    if host.origin == [0.0; 3] {
        return close_material_seams(cut, host);
    }
    close_welded_seams(cut, host)
}

fn close_welded_seams(cut: &Mesh, host: &Mesh) -> Option<Mesh> {
    let welded = dedup_cut_vertices_within(cut, host, true);
    let tol = weld_tolerance(&welded, host, &vec![true; welded.positions.len() / 3], true);
    let closed = close_t_junctions(&welded, tol, LATTICE, None)?;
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
    let mut repaired = close_t_junctions(cut, SNAP_GRID, exact, Some(&mut fans))?;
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

/// Close the seams the boolean-operand hygiene leaves in a host: it drops a
/// cap sliver at a nearly collinear outline point the side faces keep, so the
/// cap spans two side edges with one (#14136). No vertex moves: an edge is
/// split at a corner that lies on it to one step of the kernel's grid. `None`
/// when the mesh has no such seam, would stay open anywhere, or would enclose
/// another volume.
fn close_dropped_slivers(mesh: &Mesh) -> Option<Mesh> {
    let exact = VertexKey::BitsZeroFolded;
    let seams = EdgeLedger::build(mesh, exact, Degenerate::SkipEdge).unbalanced().count();
    if seams == 0 || seams > MAX_HOST_SEAMS {
        return None;
    }
    let closed = close_t_junctions(mesh, SNAP_GRID, exact, None)?;
    // Each split bends the surface by at most a grid step.
    let about = volume_reference(mesh);
    let change = signed_volume_about(&closed, &about) - signed_volume_about(mesh, &about);
    (EdgeLedger::build(&closed, exact, Degenerate::SkipTriangle).directed_closed()
        && change.abs() <= SNAP_GRID * surface_area(mesh)?)
    .then_some(closed)
}

/// `host` with those seams closed, or as it is when they are few enough to
/// count as closed. `None` when it is open. Many holes in one outline leave
/// more seams than the closure check lets pass, in a slab without any tear.
/// The indices must be in range.
pub(super) fn closed_host(host: &Mesh) -> Option<Cow<'_, Mesh>> {
    let host = close_dropped_slivers(host).map_or(Cow::Borrowed(host), Cow::Owned);
    closed_enough_to_emit(&host).then_some(host)
}

/// Split open edges at existing endpoints within `tol`. After a weld, ignore
/// its endpoint band; on the exact keys even a very short sub-edge is real.
/// Callers certify the resulting boundary in its original frame.
fn close_t_junctions(
    cut: &Mesh,
    tol: f64,
    lattice: VertexKey,
    mut fans: Option<&mut Vec<std::ops::Range<usize>>>,
) -> Option<Mesh> {
    let exact = lattice == VertexKey::BitsZeroFolded;
    let end_tol = if exact { 0.0 } else { tol };
    let vc = cut.positions.len() / 3;
    let pos = |i: u32| -> [f64; 3] {
        let b = i as usize * 3;
        [cut.positions[b] as f64, cut.positions[b + 1] as f64, cut.positions[b + 2] as f64]
    };
    // The lattice cell of vertex `i` (`pos` is the exact f32 widening).
    let key = |i: u32| -> Key3 {
        let b = i as usize * 3;
        lattice.point([cut.positions[b], cut.positions[b + 1], cut.positions[b + 2]]).unwrap_or_default()
    };
    if cut.indices.iter().any(|&i| i as usize >= vc) {
        return None;
    }
    // Only a zero-length edge is skipped; its triangle's other edges still count.
    let ledger = EdgeLedger::build(cut, lattice, Degenerate::SkipEdge);
    let open = |a: u32, b: u32| {
        let (ka, kb) = (key(a), key(b));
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
    if candidates.is_empty() {
        return None;
    }
    candidates.sort_unstable();
    candidates.dedup();

    let mut indices = Vec::with_capacity(cut.indices.len() + 16);
    let mut changed = false;
    let mut attributes = Vec::new();
    for t in cut.indices.chunks_exact(3) {
        let mut ring: Vec<u32> = Vec::with_capacity(6);
        let mut split_edges = [false; 3];
        for (e, (a, b)) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])].into_iter().enumerate() {
            ring.push(a);
            if !open(a, b) {
                continue;
            }
            let (pa, pb) = (pos(a), pos(b));
            let (ka, kb) = (key(a), key(b));
            let ab = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
            let len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
            let len = len2.sqrt();
            let mut hits: Vec<(f64, u32)> = Vec::new();
            for &q in &candidates {
                let pq = pos(q);
                let kq = key(q);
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
            hits.dedup_by(|x, y| key(x.1) == key(y.1));
            if !hits.is_empty() {
                if exact {
                    // A point within the distance tolerance can still turn a
                    // sliver inside out. Every subdivision must face forward.
                    use crate::math::v3::{cross, dot, sub};
                    let apex = pos(t[(e + 2) % 3]);
                    let face = cross(sub(pa, apex), sub(pb, apex));
                    let mut prev = pa;
                    for next in hits.iter().map(|&(_, q)| pos(q)).chain([pb]) {
                        if dot(cross(sub(prev, apex), sub(next, apex)), face) <= 0.0 {
                            return None;
                        }
                        prev = next;
                    }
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
        if let Some(fans) = &mut fans {
            fans.push(start..indices.len());
        }
        changed = true;
    }
    if !changed {
        return None;
    }
    let mut closed = cut.clone();
    for (q, a, b, fraction) in attributes {
        let normal = |i: u32| [0, 1, 2].map(|k| f64::from(cut.normals[3 * i as usize + k]));
        let (na, nb) = (normal(a), normal(b));
        let mixed = [0, 1, 2].map(|k| na[k] + fraction * (nb[k] - na[k]));
        let n = crate::math::v3::normalize(mixed, crate::math::tol::DIRECTION_MIN_LEN).unwrap_or(na);
        closed.positions.extend_from_slice(&cut.positions[3 * q as usize..3 * q as usize + 3]);
        closed.normals.extend(n.map(|v| v as f32));
    }
    closed.indices = indices;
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
    }

    /// The top of a slab is one rectangle, its sides are in 40 pieces, and
    /// every second corner of theirs lies `off` beside the edge of the top.
    fn slab_with_seams(off: f64) -> Mesh {
        const PIECES: u32 = 40;
        let mut mesh = Mesh::new();
        let normal = Vector3::zeros();
        // Along y = 0 and y = 4, at the bottom and at the top.
        for (y, z) in [(0.0, 0.0), (0.0, 0.5), (4.0, 0.0), (4.0, 0.5)] {
            for i in 0..=PIECES {
                let beside = if i % 2 == 1 { off } else { 0.0 };
                mesh.add_vertex(Point3::new(0.1 * f64::from(i), y + beside, z), normal);
            }
        }
        let at = |row: u32, i: u32| row * (PIECES + 1) + i;
        let mut quad = |a: u32, b: u32, c: u32, d: u32| {
            mesh.add_triangle(a, b, c);
            mesh.add_triangle(a, c, d);
        };
        for i in 0..PIECES {
            quad(at(0, i), at(0, i + 1), at(1, i + 1), at(1, i));
            quad(at(2, i + 1), at(2, i), at(3, i), at(3, i + 1));
            quad(at(0, i + 1), at(0, i), at(2, i), at(2, i + 1));
        }
        quad(at(0, PIECES), at(2, PIECES), at(3, PIECES), at(1, PIECES));
        quad(at(2, 0), at(0, 0), at(1, 0), at(3, 0));
        quad(at(1, 0), at(1, PIECES), at(3, PIECES), at(3, 0));
        mesh
    }

    #[test]
    fn a_host_with_many_seams_is_closed_and_keeps_its_volume_14136() {
        for off in [0.0, 5.0e-6] {
            let host = slab_with_seams(off);
            assert!(!closed_enough_to_emit(&host), "premise: too many seams for the closure check");
            let closed = closed_host(&host).expect("every seam closes");
            assert!(EdgeLedger::build(&closed, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle).directed_closed());
            assert!(closed.positions.starts_with(&host.positions), "no vertex moves");
            assert!((mesh_signed_volume(&closed) - 8.0).abs() < 1.0e-4, "{off}: volume {}", mesh_signed_volume(&closed));
        }
    }

    #[test]
    fn an_open_host_is_not_closed_14136() {
        assert!(closed_host(&slab_with_seams(4.0e-5)).is_none(), "corners 40 um beside the edge");
        let mut torn = slab_with_seams(0.0);
        torn.indices.truncate(torn.indices.len() - 3);
        assert!(closed_host(&torn).is_none(), "half of the top is missing");
        torn = slab_with_seams(0.0);
        torn.indices.drain(..3);
        assert!(closed_host(&torn).is_none(), "a piece of a side is missing");
    }

    #[test]
    fn a_closed_host_is_passed_on_as_it_is_14136() {
        let closed = closed_host(&slab_with_seams(0.0)).unwrap().into_owned();
        assert!(matches!(closed_host(&closed), Some(Cow::Borrowed(_))));
    }
}
