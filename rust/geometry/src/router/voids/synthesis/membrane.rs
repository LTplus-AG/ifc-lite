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
use crate::math::tol::{BARYCENTRIC_SLACK, MEMBRANE_AREA_REL};
use crate::union_find::UnionFind;
use crate::{Mesh, Vector3};
use std::collections::HashMap;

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
    /// A cap triangle goes only when it is COVERED: it repeats an
    /// opposite-facing triangle exactly, or every sample across it (corners
    /// included, inset by a bucket cell) lies on an opposite-facing cap triangle
    /// of the same plane. Covering links caps into regions, and a region goes
    /// only when all of it is covered and both facings give up the same area
    /// (see [`membrane_tris`]). Comparing lateral footprints is not enough.
    /// Centroid boxes made differently triangulated disks (a centre fan against
    /// two diagonals) disagree and left half a membrane. Vertex boxes plus equal
    /// area matched a sheared single solid's TRUE end caps (complementary halves
    /// on different planes), two stacked prisms on complementary halves of a
    /// square, congruent caps shifted against each other, and two mirrored steps
    /// whose imbalances cancelled across one bucket.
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
        // it is. Checked once here, so the position reads below can neither panic
        // nor wrap.
        let vertex_count = opening_mesh.positions.len() / 3;
        if tri_count < 4 || opening_mesh.indices.iter().any(|&i| i as usize >= vertex_count) {
            return opening_mesh.clone();
        }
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

        // First pass, as cheap as it can be: each cap triangle's bucket and
        // facing (0 against the axis, 1 along it). A single solid has no
        // interior bucket carrying both facings and stops here.
        let mut class: Vec<Option<(i64, usize)>> = Vec::with_capacity(tri_count);
        let mut facings: HashMap<i64, [bool; 2]> = HashMap::new();
        for tri in opening_mesh.indices.chunks_exact(3) {
            let ([a, b, c], n, nl) = tri_geometry(opening_mesh, tri);
            let align = (n[0] * d.x + n[1] * d.y + n[2] * d.z) / nl;
            let cs = (a[0] + b[0] + c[0]) / 3.0 * d.x + (a[1] + b[1] + c[1]) / 3.0 * d.y
                + (a[2] + b[2] + c[2]) / 3.0 * d.z;
            // Written to fail on NaN: `NaN < 1e-12` is false, and a NaN plane
            // offset rounds into interior bucket 0, seeding a membrane there.
            if !(nl >= 1e-12 && align.abs() > 0.9 && cs.is_finite()) {
                class.push(None); // degenerate, or a tube wall
                continue;
            }
            let (bk, facing) = (bucket(cs), (align > 0.0) as usize);
            class.push(Some((bk, facing)));
            if bk != min_b && bk != max_b {
                facings.entry(bk).or_insert([false; 2])[facing] = true;
            }
        }
        if !facings.values().any(|f| f[0] && f[1]) {
            return opening_mesh.clone();
        }

        // Lateral basis (u, v) ⊥ axis, for the coverage test below.
        let helper = if d.x.abs() < 0.9 {
            Vector3::new(1.0, 0.0, 0.0)
        } else {
            Vector3::new(0.0, 1.0, 0.0)
        };
        let u = d.cross(&helper).normalize();
        let v = d.cross(&u);
        let lateral = |q: [f64; 3]| {
            [q[0] * u.x + q[1] * u.y + q[2] * u.z, q[0] * v.x + q[1] * v.y + q[2] * v.z]
        };

        // Two solids glued cap-to-cap leave an outward cap of one and an inward
        // cap of the other on the same plane, covering the same footprint (the
        // shared disk). Direction alone is not enough: two laterally SEPARATE
        // caps (side-by-side cutters abutting at one offset) also carry both
        // directions in a bucket, and welding them would punch through solid
        // material between the holes. Hence the coverage test: a lone cap or a
        // disjoint neighbour sharing the offset is kept, and a genuine two-hole
        // opening is not merged into one. Only the buckets carrying both
        // facings are described in full.
        let mut sides: HashMap<i64, [Vec<usize>; 2]> = HashMap::new();
        let mut caps: Vec<Option<CapTri>> = Vec::with_capacity(tri_count);
        for (t, tri) in opening_mesh.indices.chunks_exact(3).enumerate() {
            let Some((bk, facing)) = class[t].filter(|(bk, _)| facings.get(bk).is_some_and(|f| f[0] && f[1]))
            else {
                caps.push(None);
                continue;
            };
            let (corners, n, nl) = tri_geometry(opening_mesh, tri);
            let unit = n.map(|x| x / nl);
            let mut key = [tri[0], tri[1], tri[2]].map(|i| {
                std::array::from_fn(|k| opening_mesh.positions[i as usize * 3 + k].to_bits())
            });
            key.sort_unstable();
            sides.entry(bk).or_default()[facing].push(t);
            caps.push(Some(CapTri {
                bucket: bk,
                facing,
                area: 0.5 * nl,
                normal: unit,
                offset: unit[0] * corners[0][0] + unit[1] * corners[0][1] + unit[2] * corners[0][2],
                corners,
                lateral: corners.map(lateral),
                key,
            }));
        }
        // Same plane means within one bucket cell of it, and corners are
        // sampled one cell in.
        let remove = membrane_tris(&caps, &sides, &lateral, cell);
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

/// A triangle's corners, its (unnormalised) normal and that normal's length.
/// The caller has checked every index against the positions.
fn tri_geometry(m: &Mesh, tri: &[u32]) -> ([[f64; 3]; 3], [f64; 3], f64) {
    let p = |i: u32| -> [f64; 3] { std::array::from_fn(|k| m.positions[i as usize * 3 + k] as f64) };
    let (a, b, c) = (p(tri[0]), p(tri[1]), p(tri[2]));
    let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
    ];
    ([a, b, c], n, (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt())
}

/// A cap triangle: plane bucket, facing (1 along the axis, 0 against it),
/// area, unit normal and plane offset, its corners in 3D and laterally, and
/// its corner positions as sorted bit patterns (equal for a repeated triangle).
struct CapTri {
    bucket: i64,
    facing: usize,
    area: f64,
    normal: [f64; 3],
    offset: f64,
    corners: [[f64; 3]; 3],
    lateral: [[f64; 2]; 3],
    key: [[u32; 3]; 3],
}

/// Past this many opposite-facing pairs in one bucket, triangles that do not
/// repeat an opposite one exactly are not sampled (they stay). Identical
/// glued caps of any size are matched without it.
const PAIR_BUDGET: usize = 1 << 20;

/// Which cap triangles are membrane. A triangle is COVERED when it repeats an
/// opposite-facing triangle of its bucket exactly, or when every sample across
/// it lies on an opposite-facing triangle of its bucket in the same plane
/// (within `tol`). Covering links triangles into regions, and a region goes
/// only when every triangle in it is covered and both facings give up the same
/// area. A stepped cutter's wide cap is not split where the narrow cap above
/// it ends: the narrow side is covered and the wide one is not, so the step
/// face stays. Judged per region, two mirrored steps sharing a bucket cannot
/// cancel each other's imbalance.
fn membrane_tris(
    caps: &[Option<CapTri>],
    sides: &HashMap<i64, [Vec<usize>; 2]>,
    lateral: &dyn Fn([f64; 3]) -> [f64; 2],
    tol: f64,
) -> Vec<bool> {
    let mut exact: HashMap<(i64, usize, [[u32; 3]; 3]), usize> = HashMap::new();
    for (t, c) in caps.iter().enumerate() {
        if let Some(c) = c {
            exact.entry((c.bucket, c.facing, c.key)).or_insert(t);
        }
    }
    let mut regions = UnionFind::new(caps.len());
    let mut covered = vec![false; caps.len()];
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap else { continue };
        let Some(side) = sides.get(&c.bucket) else { continue };
        if let Some(&o) = exact.get(&(c.bucket, 1 - c.facing, c.key)) {
            covered[t] = true;
            regions.union(o as u32, t as u32);
            continue;
        }
        if side[0].len().saturating_mul(side[1].len()) > PAIR_BUDGET {
            continue;
        }
        // Every sample is tried, so a triangle that is only partly covered
        // still joins the region of the caps it overlaps.
        let mut all = true;
        for s in samples(&c.corners, tol) {
            let at = lateral(s);
            let hit = side[1 - c.facing].iter().copied().find(|&o| {
                caps[o].as_ref().is_some_and(|o| {
                    let off = o.normal[0] * s[0] + o.normal[1] * s[1] + o.normal[2] * s[2];
                    (off - o.offset).abs() <= tol && inside(&o.lateral, at)
                })
            });
            match hit {
                Some(o) => {
                    regions.union(o as u32, t as u32);
                }
                None => all = false,
            }
        }
        covered[t] = all;
    }
    // Summed in triangle order, so the totals do not depend on map order.
    let mut verdict: HashMap<u32, ([f64; 2], bool)> = HashMap::new();
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap else { continue };
        let entry = verdict.entry(regions.find(t as u32)).or_insert(([0.0; 2], true));
        entry.0[c.facing] += c.area;
        entry.1 &= covered[t];
    }
    (0..caps.len())
        .map(|t| {
            caps[t].is_some() && {
                let ([neg, pos], all) = verdict[&regions.find(t as u32)];
                // Written to fail on NaN, which keeps the region.
                all && (neg - pos).abs() <= MEMBRANE_AREA_REL * neg.max(pos)
            }
        })
        .collect()
}

/// Points spread across a triangle: its corners pulled `inset` toward the
/// centroid (at most halfway), the centroid, and the points halfway from the
/// centroid to each corner and to each edge midpoint. The corners catch a cap
/// that overhangs its partner by more than the inset.
fn samples(q: &[[f64; 3]; 3], inset: f64) -> [[f64; 3]; 10] {
    let lerp = |a: [f64; 3], b: [f64; 3], t: f64| std::array::from_fn(|k| a[k] + (b[k] - a[k]) * t);
    let mid = |a: [f64; 3], b: [f64; 3]| lerp(a, b, 0.5);
    let g: [f64; 3] = std::array::from_fn(|k| (q[0][k] + q[1][k] + q[2][k]) / 3.0);
    let corner = |a: [f64; 3]| {
        let len = ((g[0] - a[0]).powi(2) + (g[1] - a[1]).powi(2) + (g[2] - a[2]).powi(2)).sqrt();
        lerp(a, g, (inset / len).min(0.5))
    };
    [corner(q[0]), corner(q[1]), corner(q[2]), g, mid(g, q[0]), mid(g, q[1]), mid(g, q[2]),
        mid(g, mid(q[0], q[1])), mid(g, mid(q[1], q[2])), mid(g, mid(q[2], q[0]))]
}

/// Whether `p` lies in the lateral triangle `t`, edges included (a sample on
/// an edge two triangles share belongs to both).
fn inside(t: &[[f64; 2]; 3], p: [f64; 2]) -> bool {
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let area = cross(t[0], t[1], t[2]);
    // Written to fail on NaN; a zero-area triangle holds nothing.
    if !(area.abs() > 0.0) {
        return false;
    }
    let w = [cross(t[0], t[1], p), cross(t[1], t[2], p), cross(t[2], t[0], p)];
    w.iter().all(|x| x / area >= -BARYCENTRIC_SLACK)
}
