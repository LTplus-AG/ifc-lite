// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Post-cut hygiene for void subtraction (#1788): which subtract result the
//! host continues as, and the stray-shard sweep against the original (pre-cut)
//! host.

use super::geom::{mesh_is_closed_exact, mesh_point, point_outside_mesh_agreed, retessellation_degrades_multiplicity};
use crate::csg::GroupCut;
use crate::math::aabb::Aabb3f32;
use crate::{Mesh, Point3};

/// The mesh the host continues as after a subtract, or `None` when it stays as
/// it is and the caller's fallbacks decide.
///
/// Whether a cut happened comes from the kernel (#4692): a `Cut` is kept
/// however little it removed. That used to be guessed from the triangle count
/// and a 0.1 % volume change, which read a real same-count cut under 0.1 % of
/// the host as no cut.
///
/// A `Retessellated` host (the cutter never reached the solid) is kept only
/// when the arrangement changed its triangle count. That is not a verdict on
/// the cut; it keeps the tessellation the router has always continued with.
/// The old guess took exactly these re-tessellations as "changed", which also
/// skipped the #635 fallback for them. The watertightness census depends on
/// it: later cuts run on the consolidated host, and a miss sent to the
/// fallback can box-cut. Changing either is a census decision, not part of
/// telling a cut from a miss.
pub(super) fn mesh_to_keep(outcome: GroupCut, host: &Mesh) -> Option<Mesh> {
    match outcome {
        GroupCut::Cut(cut) => Some(cut),
        GroupCut::Retessellated(m)
            if m.triangle_count() != host.triangle_count()
                && !retessellation_degrades_multiplicity(&m, host) => Some(m),
        GroupCut::Retessellated(_) | GroupCut::Rejected(_) => None,
    }
}

/// Cap on `result_triangles x host_triangles` for the shard sweep. Every swept
/// face costs up to five parity/distance queries (a parity query casts two
/// rays), each a linear scan of the reference host, so the sweep is
/// O(result·host); this cap bounds it to ~20M ray-triangle tests (a few ms)
/// so a high-tessellation closed host can
/// never stall the geometry stream on an already-expensive cut (codex P1 on
/// #1802). Over budget the sweep is skipped — the pre-#1788 behaviour — which
/// degrades to "shard stays", never to a wrong drop. The observed shard class
/// lives on simple extrusion hosts (12..~200 reference triangles), far below
/// the cap. Deterministic: a pure function of the two triangle counts.
const SWEEP_COST_BUDGET: usize = 2_000_000;

/// `true` iff `p` is farther than `tol` from EVERY triangle of `mesh`
/// (point-to-triangle distance, plain f64). Early-outs on the first triangle
/// within `tol`.
pub(in crate::router) fn point_mesh_distance_exceeds(mesh: &Mesh, p: &Point3<f64>, tol: f64) -> bool {
    let tol2 = tol * tol;
    for tri in mesh.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) = (
            mesh_point(mesh, tri[0]),
            mesh_point(mesh, tri[1]),
            mesh_point(mesh, tri[2]),
        ) else {
            continue;
        };
        // Closest point on triangle (Ericson, Real-Time Collision Detection).
        let ab = b - a;
        let ac = c - a;
        let ap = p - a;
        let d1 = ab.dot(&ap);
        let d2 = ac.dot(&ap);
        let q = if d1 <= 0.0 && d2 <= 0.0 {
            a
        } else {
            let bp = p - b;
            let d3 = ab.dot(&bp);
            let d4 = ac.dot(&bp);
            if d3 >= 0.0 && d4 <= d3 {
                b
            } else {
                let vc = d1 * d4 - d3 * d2;
                if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
                    a + ab * (d1 / (d1 - d3))
                } else {
                    let cp = p - c;
                    let d5 = ab.dot(&cp);
                    let d6 = ac.dot(&cp);
                    if d6 >= 0.0 && d5 <= d6 {
                        c
                    } else {
                        let vb = d5 * d2 - d1 * d6;
                        if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
                            a + ac * (d2 / (d2 - d6))
                        } else {
                            let va = d3 * d6 - d5 * d4;
                            if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
                                b + (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)))
                            } else {
                                let denom = 1.0 / (va + vb + vc);
                                a + ab * (vb * denom) + ac * (vc * denom)
                            }
                        }
                    }
                }
            }
        };
        if (p - q).norm_squared() <= tol2 {
            return false;
        }
    }
    true
}

/// `true` when `mesh` decomposes into 2+ vertex-connected components whose
/// AABBs overlap. `process_element` builds hosts by CONCATENATING
/// representation items, so a multi-solid element can be several closed
/// shells occupying shared space; odd/even parity across overlapping shells
/// classifies overlap-interior points as OUTSIDE, which would let the sweep
/// delete legitimate faces (codex P2 on #1802). Disjoint-AABB shells keep
/// parity sound (a point is interior to at most one shell) and stay eligible.
/// Components by bit-exact vertex position (the mesh is pre-welded).
fn overlapping_components(mesh: &Mesh) -> bool {
    use rustc_hash::FxHashMap;
    let nverts = mesh.positions.len() / 3;
    let mut parent: Vec<u32> = (0..nverts as u32).collect();
    fn find(parent: &mut [u32], mut x: u32) -> u32 {
        while parent[x as usize] != x {
            parent[x as usize] = parent[parent[x as usize] as usize];
            x = parent[x as usize];
        }
        x
    }
    // Merge bit-identical positions (welded mesh; belt-and-braces), then
    // merge each triangle's vertices.
    let mut by_pos: FxHashMap<(u32, u32, u32), u32> = FxHashMap::default();
    for i in 0..nverts {
        let b = i * 3;
        let key = (
            mesh.positions[b].to_bits(),
            mesh.positions[b + 1].to_bits(),
            mesh.positions[b + 2].to_bits(),
        );
        match by_pos.get(&key) {
            Some(&j) => {
                let (a, b2) = (find(&mut parent, i as u32), find(&mut parent, j));
                parent[a as usize] = b2;
            }
            None => {
                by_pos.insert(key, i as u32);
            }
        }
    }
    for tri in mesh.indices.chunks_exact(3) {
        let a = find(&mut parent, tri[0]);
        let b = find(&mut parent, tri[1]);
        parent[a as usize] = b;
        let b = find(&mut parent, tri[1]);
        let c = find(&mut parent, tri[2]);
        parent[b as usize] = c;
    }
    // Per-component AABB over triangle vertices.
    let mut boxes: FxHashMap<u32, ([f32; 3], [f32; 3])> = FxHashMap::default();
    for tri in mesh.indices.chunks_exact(3) {
        let root = find(&mut parent, tri[0]);
        let entry = boxes
            .entry(root)
            .or_insert(([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]));
        for &vi in tri {
            let b = vi as usize * 3;
            let mut bounds = Aabb3f32 {
                min: entry.0,
                max: entry.1,
            };
            bounds.extend([
                mesh.positions[b],
                mesh.positions[b + 1],
                mesh.positions[b + 2],
            ]);
            *entry = (bounds.min, bounds.max);
        }
    }
    if boxes.len() < 2 {
        return false;
    }
    // The pairwise test below is O(C^2) in the component count, which the
    // result x host budget does not bound: one result triangle against 50k
    // disjoint tetrahedra passes it and then compares 1.25e9 pairs. Past the
    // same budget, report overlap, which skips the sweep ("shard stays").
    let components = boxes.len();
    if components.saturating_mul(components - 1) / 2 > SWEEP_COST_BUDGET {
        return true;
    }
    let list: Vec<&([f32; 3], [f32; 3])> = boxes.values().collect();
    for i in 0..list.len() {
        for j in (i + 1)..list.len() {
            let (amn, amx) = list[i];
            let (bmn, bmx) = list[j];
            if (0..3).all(|k| amn[k] <= bmx[k] && bmn[k] <= amx[k]) {
                return true;
            }
        }
    }
    false
}

/// Drop cut-result faces that have NO original-host material on either side.
///
/// A subtract can only remove material, so every legitimate face of the cut
/// result — host skin or cutter reveal — bounds kept material that lies inside
/// the ORIGINAL (pre-cut) host solid. A face whose both sides sit outside that
/// solid is provably an artifact: the sequential exact subtract on an
/// already-cut host can misclassify and keep a stray extended-cutter cap
/// fragment ~1 m off the wall plane (the ISSUE_098 Poroton family, #1788 —
/// invisible to the volume gates, but it inflates the hull/AABB and renders as
/// a floating shard). Probes `centroid ± ε·normal` (ε = 50 µm) by ray parity;
/// a real face's kept side is inside by ~a wall thickness, orders beyond ε.
/// A point counts as outside only when two independent rays agree: one ray
/// through a host vertex or edge counts every incident facet, so an interior
/// point whose ray grazes a corner of even valence read as outside and its
/// legitimate face was dropped.
///
/// GATES (all bail out to the un-swept result, the pre-#1788 behaviour):
///  * the (1 µm-welded) reference host must be bit-exact CLOSED — a closed
///    reference makes the parity test sound, so every both-sides-outside face
///    is provably an artifact and there is no drop cap; an open reference
///    would risk eating legitimate faces. The SAME welded mesh is then used
///    for every parity/distance query, so sub-µm seams in the raw original
///    can't pass the gate and still misclassify (CodeRabbit on #1802);
///  * no overlapping vertex-connected components (see
///    [`overlapping_components`]) — parity across overlapping closed shells
///    reads overlap-interior points as outside;
///  * `result x host` triangle product within [`SWEEP_COST_BUDGET`];
///  * every result index in bounds (a malformed triangle would panic in the
///    compaction slice below).
///
/// DETERMINISM: plain FMA-free f64, fixed probe direction and iteration order
/// ⇒ byte-identical native==wasm.
pub(super) fn drop_faces_outside_host(result: Mesh, original_host: &Mesh) -> Mesh {
    if result.indices.is_empty() || original_host.indices.is_empty() {
        return result;
    }
    let tri_count = result.indices.len() / 3;
    let vert_count = result.positions.len() / 3;
    if result.indices.iter().any(|&i| i as usize >= vert_count) {
        return result;
    }
    if tri_count.saturating_mul(original_host.indices.len() / 3) > SWEEP_COST_BUDGET {
        return result;
    }
    let reference_host = original_host.welded_by_position(1.0e-6);
    if !mesh_is_closed_exact(&reference_host) || overlapping_components(&reference_host) {
        return result;
    }
    let reference_host = &reference_host;
    const EPS: f64 = 5.0e-5;
    let mut keep: Vec<bool> = Vec::with_capacity(tri_count);
    let mut dropped = 0usize;
    for tri in result.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) = (
            mesh_point(&result, tri[0]),
            mesh_point(&result, tri[1]),
            mesh_point(&result, tri[2]),
        ) else {
            keep.push(true);
            continue;
        };
        let centroid = Point3::new(
            (a.x + b.x + c.x) / 3.0,
            (a.y + b.y + c.y) / 3.0,
            (a.z + b.z + c.z) / 3.0,
        );
        let n = (b - a).cross(&(c - a));
        let len = n.norm();
        if len <= 0.0 {
            keep.push(true); // degenerate; other hygiene passes own these
            continue;
        }
        let off = n * (EPS / len);
        // A face is an artifact when (a) BOTH sides of its centroid are
        // outside the host, or (b) any of its vertices sits STRICTLY outside
        // the host with real clearance — a needle that PIERCES the host keeps
        // its centroid inside while a far vertex hangs ~1 m out, so (a) alone
        // misses it. The 1 mm clearance keeps host-surface vertices (distance
        // ~0) and corner-grazing parity noise safe.
        //
        // (a) carries the SAME clearance (#5127). A flush cap grazing the host
        // by a few µm leaves a sub-0.1 mm sliver strip along the host's edge,
        // with both ±50 µm probes outside the reference solid — and that strip
        // is a connected part of a closed skin, not a shard: dropping it tore
        // ISSUE_068 #1401204 (0 -> 6 open edges) on a host whose result was
        // exactly watertight before the sweep. A shard is far from the host
        // by construction (the #1788 cap fragments sit ~1 m off the wall
        // plane), so a centroid within 1 mm of the reference surface is never
        // one. Parity noise at a corner is bounded the same way (b) bounds it.
        const VERTEX_CLEARANCE: f64 = 1.0e-3;
        //
        // Clearance is tested first: most result vertices lie ON the host
        // surface, where it fails at the first nearby facet, and a parity ray
        // there is both the costlier test and the unreliable one. Both are
        // pure, so the order does not change the answer.
        let outside = |p: Point3<f64>| point_outside_mesh_agreed(reference_host, p);
        let clear = |p: &Point3<f64>| point_mesh_distance_exceeds(reference_host, p, VERTEX_CLEARANCE);
        let centroid_out = clear(&centroid) && outside(centroid + off) && outside(centroid - off);
        let vertex_out = [a, b, c].iter().any(|v| clear(v) && outside(*v));
        let kept = !(centroid_out || vertex_out);
        if !kept {
            dropped += 1;
        }
        keep.push(kept);
    }
    if dropped == 0 || dropped == tri_count {
        return result;
    }
    // Rebuild with COMPACTED vertex arrays: bounds/hull consumers read the
    // position array directly, so an orphaned shard vertex would keep
    // inflating them even with its faces gone.
    let restored_set = result.restored_index_set();
    let mut remap: Vec<u32> = vec![u32::MAX; vert_count];
    let mut out = result.clone();
    out.positions.clear();
    out.normals.clear();
    out.indices.clear();
    out.restored_needles.clear();
    let has_normals = result.normals.len() == result.positions.len();
    for (i, tri) in result.indices.chunks_exact(3).enumerate() {
        if !keep[i] {
            continue;
        }
        if let Some(ref set) = restored_set {
            if set.contains(&(i as u32)) {
                out.restored_needles.push((out.indices.len() / 3) as u32);
            }
        }
        for &vi in tri {
            let v = vi as usize;
            if remap[v] == u32::MAX {
                remap[v] = (out.positions.len() / 3) as u32;
                out.positions
                    .extend_from_slice(&result.positions[v * 3..v * 3 + 3]);
                if has_normals {
                    out.normals
                        .extend_from_slice(&result.normals[v * 3..v * 3 + 3]);
                }
            }
            out.indices.push(remap[v]);
        }
    }
    out
}

#[cfg(test)]
mod restored_marker_tests {
    use super::*;
    use crate::{mesh::Mesh, Vector3};

    #[test]
    fn sweep_drops_removed_marker_and_remaps_surviving_marker() {
        let corners = [
            Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0), Point3::new(0.0, 1.0, 0.0),
            Point3::new(0.0, 0.0, 1.0), Point3::new(1.0, 0.0, 1.0),
            Point3::new(1.0, 1.0, 1.0), Point3::new(0.0, 1.0, 1.0),
        ];
        let mut host = Mesh::with_capacity(24, 36);
        for f in [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [0, 4, 7, 3], [1, 2, 6, 5]] {
            let n = (corners[f[1]] - corners[f[0]]).cross(&(corners[f[2]] - corners[f[0]])).normalize();
            let b = host.vertex_count() as u32;
            for &i in &f { host.add_vertex(corners[i], n); }
            host.add_triangle(b, b + 1, b + 2);
            host.add_triangle(b, b + 2, b + 3);
        }
        let build = |markers: Vec<u32>| {
            let mut m = Mesh::with_capacity(6, 6);
            let n = Vector3::z();
            for p in [
                Point3::new(0.5, 0.5, 0.5), Point3::new(0.5, 0.5, 0.6), Point3::new(1.0011, 0.5, 0.5),
                Point3::new(0.2, 0.2, 0.2), Point3::new(0.3, 0.2, 0.2), Point3::new(0.2, 0.3, 0.2),
            ] { m.add_vertex(p, n); }
            m.add_triangle(0, 1, 2);
            m.add_triangle(3, 4, 5);
            m.restored_needles = markers;
            m
        };
        let out_dropped = drop_faces_outside_host(build(vec![0]), &host);
        assert_eq!(out_dropped.triangle_count(), 1);
        assert!(out_dropped.restored_needles.is_empty(), "removed marker must not land on anchor");
        let out_kept = drop_faces_outside_host(build(vec![1]), &host);
        assert_eq!(out_kept.triangle_count(), 1);
        assert_eq!(out_kept.restored_needles, vec![0], "surviving marker must remap 1 -> 0");
    }
}

#[cfg(test)]
#[path = "sweep_tests.rs"]
mod tests;
