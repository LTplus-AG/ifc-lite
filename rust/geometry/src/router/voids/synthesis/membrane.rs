// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deseaming a cutter mesh authored as two (or more) extrusions glued
//! cap-to-cap. Split out of `synthesis.rs` to keep that module under its
//! line budget: #4119's triangle-vs-vertex-count classification fix added
//! comments that pushed `synthesis.rs` over its 955-line allowlist budget.
//! `remove_internal_membrane` was already self-contained (`Mesh`/`Vector3`
//! only, no other state from `synthesis.rs`), so it moves verbatim rather
//! than being rewritten.

use super::super::{GeometryRouter, NORMALIZE_EPSILON};
use crate::math::aabb::Aabb3;
use std::collections::HashMap;
use crate::{Mesh, Vector3};

impl GeometryRouter {
    /// Remove the INTERNAL MEMBRANE left when an opening is authored as two (or
    /// more) extrusions glued cap-to-cap — the AC20 round windows store two
    /// `IfcExtrudedAreaSolid` with the SAME circle profile and the SAME start
    /// point extruding in OPPOSITE directions, so the combined cutter mesh
    /// carries a back-to-back pair of cap disks where the two solids meet (e.g. 28
    /// tris on a shared plane mid-wall). The exact CSG subtract treats that double
    /// cap as a real boundary and leaves a solid plug at the seam — the window
    /// never cuts through.
    ///
    /// We delete the WHOLE interior cap plane (every cap-facing triangle in an
    /// interior bucket that carries faces pointing both along and against the
    /// axis), not just vertex-coincident pairs: the two disks are often
    /// triangulated DIFFERENTLY, so pair-matching leaves a central plug (a square
    /// patch inside the round hole). Removing the full membrane welds the two
    /// solids into one continuous tube whose only caps are the true outer ends, so
    /// the subtract carves a clean through-hole. A no-op for ordinary single-solid
    /// openings (no interior back-to-back cap plane exists).
    ///
    /// A cap triangle goes only when it is COVERED: every sample across it lies
    /// on an opposite-facing cap triangle of the same plane, and both sides give
    /// up the same area (see [`membrane_tris`]). Comparing lateral footprints
    /// is not enough. Centroid boxes made differently triangulated disks (a
    /// centre fan against two diagonals) disagree and left half a membrane.
    /// Vertex boxes plus equal area matched a sheared single solid's TRUE end
    /// caps, whose complementary halves met in one bucket on different planes,
    /// and two stacked prisms with complementary halves of a square.
    ///
    /// `pub(in super::super)` (= `voids`), not `pub(super)`: called from
    /// `prism_cut.rs`, a sibling of `synthesis` under `voids`, not just from
    /// within `synthesis` itself.
    pub(in super::super) fn remove_internal_membrane(
        opening_mesh: &Mesh,
        axis_dir: Vector3<f64>,
    ) -> Mesh {
        let tri_count = opening_mesh.indices.len() / 3;
        // An index past the positions names no vertex: leave such a cutter as
        // it is. Checked once here, so `p` below can neither panic nor wrap.
        let vertex_count = opening_mesh.positions.len() / 3;
        if tri_count < 4 || opening_mesh.indices.iter().any(|&i| i as usize >= vertex_count) {
            return opening_mesh.clone();
        }
        let p = |i: u32| -> [f64; 3] {
            std::array::from_fn(|k| opening_mesh.positions[i as usize * 3 + k] as f64)
        };
        // Penetration axis: the cutter's cylinder/extrusion axis, along which the
        // two glued solids stack and their shared seam caps lie. Prefer the
        // supplied depth direction; fall back to the cutter's longest bbox axis.
        let mut d = axis_dir;
        if d.norm() < NORMALIZE_EPSILON {
            let bounds = Aabb3::from_f32_positions(&opening_mesh.positions);
            let (lo, hi) = (bounds.min, bounds.max);
            let ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
            // Use a total order: non-finite file coords (e.g. `1.E999` → +inf,
            // whose `inf - inf` extent is NaN) would make `partial_cmp` return
            // `None` and panic the `.unwrap()`. `f64::total_cmp` (the idiom used
            // for the sorts in voids/mod.rs) is NaN-safe and deterministic.
            let la = (0..3).max_by(|&i, &j| ext[i].total_cmp(&ext[j])).unwrap();
            d = Vector3::new(
                if la == 0 { 1.0 } else { 0.0 },
                if la == 1 { 1.0 } else { 0.0 },
                if la == 2 { 1.0 } else { 0.0 },
            );
        }
        d /= d.norm();

        // Cutter span along the axis — its extreme ends are the TRUE outer caps,
        // which must be kept.
        let (mut smin, mut smax) = (f64::INFINITY, f64::NEG_INFINITY);
        for c in opening_mesh.positions.chunks_exact(3) {
            let s = c[0] as f64 * d.x + c[1] as f64 * d.y + c[2] as f64 * d.z;
            smin = smin.min(s);
            smax = smax.max(s);
        }
        let span = (smax - smin).abs();
        if span < NORMALIZE_EPSILON {
            return opening_mesh.clone();
        }
        // Bucket cap triangles by their plane offset along the axis (0.5 mm grid,
        // so a flat cap's triangles cluster into one bucket). A bucket touching
        // either extreme is an outer cap and is never removed.
        let cell = (span * 0.005).max(5.0e-4);
        let bucket = |s: f64| (s / cell).round() as i64;
        let (min_b, max_b) = (bucket(smin), bucket(smax));

        // Lateral basis (u, v) ⊥ axis, for the coverage test below.
        let helper = if d.x.abs() < 0.9 {
            Vector3::new(1.0, 0.0, 0.0)
        } else {
            Vector3::new(0.0, 1.0, 0.0)
        };
        let u = d.cross(&helper).normalize();
        let v = d.cross(&u);

        // Two solids glued cap-to-cap leave an outward cap of one and an inward
        // cap of the other on the same plane, covering the same footprint (the
        // shared disk). Direction alone is not enough: two laterally SEPARATE
        // caps (side-by-side cutters abutting at one offset) also carry both
        // directions in a bucket, and welding them would punch through solid
        // material between the holes. Hence the coverage test: a lone cap or a
        // disjoint neighbour sharing the offset is kept, and a genuine two-hole
        // opening is not merged into one. Per interior bucket, the cap
        // triangles facing against (0) and along (1) the axis.
        let mut sides: HashMap<i64, [Vec<usize>; 2]> = HashMap::new();
        let mut caps: Vec<Option<CapTri>> = Vec::with_capacity(tri_count);
        for t in 0..tri_count {
            let tri = &opening_mesh.indices[t * 3..t * 3 + 3];
            let (a, b, c) = (p(tri[0]), p(tri[1]), p(tri[2]));
            let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let n = [
                e1[1] * e2[2] - e1[2] * e2[1],
                e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0],
            ];
            let nl = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            let align = (n[0] * d.x + n[1] * d.y + n[2] * d.z) / nl;
            let cs = (a[0] + b[0] + c[0]) / 3.0 * d.x + (a[1] + b[1] + c[1]) / 3.0 * d.y
                + (a[2] + b[2] + c[2]) / 3.0 * d.z;
            // Written to fail on NaN: `NaN < 1e-12` is false, and a NaN plane
            // offset rounds into interior bucket 0, seeding a membrane there.
            if !(nl >= 1e-12 && align.abs() > 0.9 && cs.is_finite()) {
                caps.push(None); // degenerate, or a tube wall
                continue;
            }
            let unit = n.map(|x| x / nl);
            let lateral = [a, b, c].map(|q| {
                [q[0] * u.x + q[1] * u.y + q[2] * u.z, q[0] * v.x + q[1] * v.y + q[2] * v.z]
            });
            let cap = CapTri {
                bucket: bucket(cs),
                facing: (align > 0.0) as usize,
                area: 0.5 * nl,
                normal: unit,
                offset: unit[0] * a[0] + unit[1] * a[1] + unit[2] * a[2],
                corners: [a, b, c],
                lateral,
            };
            if cap.bucket != min_b && cap.bucket != max_b {
                sides.entry(cap.bucket).or_default()[cap.facing].push(t);
            }
            caps.push(Some(cap));
        }
        // Same plane means within one bucket cell of it.
        let remove = membrane_tris(&caps, &sides, [u, v], cell);
        if !remove.contains(&true) {
            return opening_mesh.clone();
        }
        let mut out = opening_mesh.clone();
        out.indices.clear();
        for t in (0..tri_count).filter(|&t| !remove[t]) {
            out.indices.extend_from_slice(&opening_mesh.indices[t * 3..t * 3 + 3]);
        }
        out
    }
}

/// A cap triangle: plane bucket, facing (1 along the axis, 0 against it),
/// area, unit normal and plane offset, and its corners in 3D and laterally.
struct CapTri {
    bucket: i64,
    facing: usize,
    area: f64,
    normal: [f64; 3],
    offset: f64,
    corners: [[f64; 3]; 3],
    lateral: [[f64; 2]; 3],
}

/// Past this many opposite-facing pairs in one bucket the bucket is left
/// alone rather than compared pair by pair.
const PAIR_BUDGET: usize = 1 << 20;

/// Which cap triangles are membrane. A triangle is when every sample across
/// it lies on an opposite-facing cap triangle of its bucket in the same plane
/// (within `tol`), and a bucket's are only when both facings give up the same
/// area. Removing one side and not the other opens the cutter: a stepped
/// cutter's wide cap is not split where the narrow cap above it ends, so only
/// the narrow side is covered, and that is a real step face, not a membrane.
fn membrane_tris(
    caps: &[Option<CapTri>],
    sides: &HashMap<i64, [Vec<usize>; 2]>,
    uv: [Vector3<f64>; 2],
    tol: f64,
) -> Vec<bool> {
    let mut remove = vec![false; caps.len()];
    // Summed in triangle order, so the totals do not depend on map order.
    let mut given_up: HashMap<i64, [f64; 2]> = HashMap::new();
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap else { continue };
        let Some(side) = sides.get(&c.bucket) else { continue }; // an outer cap
        let opposite = &side[1 - c.facing];
        if opposite.is_empty() || side[0].len().saturating_mul(side[1].len()) > PAIR_BUDGET {
            continue;
        }
        let covered = samples(&c.corners).iter().all(|s| {
            let at = [s[0] * uv[0].x + s[1] * uv[0].y + s[2] * uv[0].z,
                s[0] * uv[1].x + s[1] * uv[1].y + s[2] * uv[1].z];
            opposite.iter().filter_map(|&o| caps[o].as_ref()).any(|o| {
                let off = o.normal[0] * s[0] + o.normal[1] * s[1] + o.normal[2] * s[2];
                (off - o.offset).abs() <= tol && inside(&o.lateral, at)
            })
        });
        if covered {
            remove[t] = true;
            given_up.entry(c.bucket).or_insert([0.0; 2])[c.facing] += c.area;
        }
    }
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap.as_ref().filter(|_| remove[t]) else { continue };
        let [neg, pos] = given_up.get(&c.bucket).copied().unwrap_or([0.0; 2]);
        // Written to fail on NaN, which keeps the triangle.
        remove[t] = (neg - pos).abs() <= 1.0e-3 * neg.max(pos);
    }
    remove
}

/// Points spread across a triangle: its centroid, and the points halfway from
/// the centroid to each corner and to each edge midpoint.
fn samples(q: &[[f64; 3]; 3]) -> [[f64; 3]; 7] {
    let mid = |a: [f64; 3], b: [f64; 3]| std::array::from_fn(|k| (a[k] + b[k]) * 0.5);
    let g: [f64; 3] = std::array::from_fn(|k| (q[0][k] + q[1][k] + q[2][k]) / 3.0);
    [g, mid(g, q[0]), mid(g, q[1]), mid(g, q[2]),
        mid(g, mid(q[0], q[1])), mid(g, mid(q[1], q[2])), mid(g, mid(q[2], q[0]))]
}

/// Whether `p` lies in the lateral triangle `t`, edges included (a sample on
/// an edge two triangles share belongs to both).
fn inside(t: &[[f64; 2]; 3], p: [f64; 2]) -> bool {
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let area = cross(t[0], t[1], t[2]);
    if !(area.abs() > 1e-18) {
        return false;
    }
    let w = [cross(t[0], t[1], p), cross(t[1], t[2], p), cross(t[2], t[0], p)];
    w.iter().all(|x| x / area >= -1.0e-9)
}
