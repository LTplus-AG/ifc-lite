// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deseaming a cutter mesh authored as two (or more) extrusions glued
//! cap-to-cap. Split out of `synthesis.rs` (#4119) to keep that module under
//! its line budget; it needs no other state from there.

use super::super::{GeometryRouter, NORMALIZE_EPSILON};
use crate::math::aabb::Aabb3;
use crate::union_find::UnionFind;
use crate::{Mesh, Vector3};
use rustc_hash::FxHashMap;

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
    /// opposite-facing triangle (to [`KEY_CELLS`]), or every sample across it (corners
    /// included, inset by [`lateral_inset`]) lies on an opposite-facing cap
    /// triangle of the same plane, and no opposite cap reaches past its edges
    /// where its own facing does not. Covering links caps into regions, and a
    /// region goes only when all of it is covered and both facings give up the
    /// same area (see [`membrane_tris`]). Comparing lateral footprints is not enough.
    /// Centroid boxes made differently triangulated disks (a centre fan against
    /// two diagonals) disagree and left half a membrane. Vertex boxes plus equal
    /// area matched a sheared single solid's TRUE end caps (complementary halves
    /// on different planes), two stacked prisms on complementary halves of a
    /// square, congruent caps shifted against each other, two mirrored steps
    /// whose imbalances cancelled across one bucket, and two squares notched on
    /// opposite edges, whose interior samples all landed on the other side.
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
        let mut facings: FxHashMap<i64, [bool; 2]> = FxHashMap::default();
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
        let helper = if d.x.abs() < 0.9 { Vector3::x() } else { Vector3::y() };
        let u = d.cross(&helper).normalize();
        let v = d.cross(&u);
        let uv = [[u.x, u.y, u.z], [v.x, v.y, v.z]];

        // Two solids glued cap-to-cap leave an outward cap of one and an inward
        // cap of the other on the same plane, covering the same footprint (the
        // shared disk). Direction alone is not enough: two laterally SEPARATE
        // caps (side-by-side cutters abutting at one offset) also carry both
        // directions in a bucket, and welding them would punch through solid
        // material between the holes. Hence the coverage test: a lone cap or a
        // disjoint neighbour sharing the offset is kept, and a genuine two-hole
        // opening is not merged into one. Only the buckets carrying both
        // facings are described in full.
        let mut sides: FxHashMap<i64, [Vec<usize>; 2]> = FxHashMap::default();
        let mut caps: Vec<Option<CapTri>> = Vec::with_capacity(tri_count);
        for (t, tri) in opening_mesh.indices.chunks_exact(3).enumerate() {
            let Some((bk, facing)) = class[t].filter(|(bk, _)| facings.get(bk).is_some_and(|f| f[0] && f[1]))
            else {
                caps.push(None);
                continue;
            };
            let (corners, n, nl) = tri_geometry(opening_mesh, tri);
            let unit = n.map(|x| x / nl);
            let quantum = cell / KEY_CELLS;
            let mut key = corners.map(|q| q.map(|x| (x / quantum).round() as i64));
            key.sort_unstable();
            sides.entry(bk).or_default()[facing].push(t);
            let lateral = corners.map(|q| project(&uv, q));
            caps.push(Some(CapTri {
                bucket: bk,
                facing,
                area: 0.5 * nl,
                normal: unit,
                offset: unit[0] * corners[0][0] + unit[1] * corners[0][1] + unit[2] * corners[0][2],
                corners,
                inv_area: 1.0 / signed_area(&lateral),
                lateral,
                key,
            }));
        }
        // Same plane means within one bucket cell of it.
        let remove = membrane_tris(&caps, &sides, &uv, cell, lateral_inset(opening_mesh, cell));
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
/// its corners on a grid of `cell / KEY_CELLS`, sorted (equal for a repeated
/// triangle, also when the two solids' placements round its corners apart).
struct CapTri {
    bucket: i64,
    facing: usize,
    area: f64,
    normal: [f64; 3],
    offset: f64,
    corners: [[f64; 3]; 3],
    lateral: [[f64; 2]; 3],
    inv_area: f64,
    key: [[i64; 3]; 3],
}

/// A repeated triangle is found by its corners on a grid this many times
/// finer than a bucket cell (0.5 µm at the smallest cell). One straddling a
/// grid line is not found, and is sampled instead.
const KEY_CELLS: f64 = 1024.0;

/// `q` in the lateral basis `uv`.
fn project(uv: &[[f64; 3]; 2], q: [f64; 3]) -> [f64; 2] {
    [q[0] * uv[0][0] + q[1] * uv[0][1] + q[2] * uv[0][2], q[0] * uv[1][0] + q[1] * uv[1][1] + q[2] * uv[1][2]]
}

/// Slack on a normalised barycentric weight: a point this far outside a
/// triangle's edge still lies on it, so a point on an edge two triangles
/// share belongs to both. Unit: dimensionless.
const BARYCENTRIC_SLACK: f64 = 1.0e-9;

/// Two sides of a membrane region give up the same area when they differ by
/// at most this fraction of the larger. Unit: dimensionless.
const MEMBRANE_AREA_REL: f64 = 1.0e-4;

/// Past this many opposite-facing pairs, summed over the buckets that need
/// sampling, triangles that do not repeat an opposite one (to [`KEY_CELLS`])
/// are not sampled (they stay, a closed double layer). Identical glued caps of
/// any size are matched without it.
const PAIR_BUDGET: usize = 1 << 20;

/// Upper bound on [`lateral_inset`] where f32 spacing allows it, so the
/// coverage test does not widen with the cutter's depth. Unit: model units (m).
const LATERAL_INSET_MAX: f64 = 1.0e-3;

/// How far in a triangle's corners are sampled; edges are probed twice as far
/// out. At most a bucket cell and [`LATERAL_INSET_MAX`], but never under
/// eight f32 steps at the mesh's largest coordinate, so rounding apart the
/// two solids' positions is not read as an overhang.
fn lateral_inset(m: &Mesh, cell: f64) -> f64 {
    let far = m.positions.iter().fold(0.0_f64, |a, &x| a.max((x as f64).abs()));
    cell.min(LATERAL_INSET_MAX.max(far * f32::EPSILON as f64 * 8.0))
}

/// Which cap triangles are membrane. A triangle is COVERED when it repeats an
/// opposite-facing triangle of its bucket (to [`KEY_CELLS`]), or when every sample across
/// it lies on an opposite-facing triangle of its bucket in the same plane
/// (within `tol`). Covering links triangles into regions, and a region goes
/// only when every triangle in it is covered, both facings give up the same
/// area, and no opposite cap reaches past its edges where its own facing
/// does not (the two outlines differ there). A
/// stepped cutter's step face stays, and two mirrored steps sharing a bucket
/// cannot cancel each other's imbalance.
fn membrane_tris(
    caps: &[Option<CapTri>],
    sides: &FxHashMap<i64, [Vec<usize>; 2]>,
    uv: &[[f64; 3]; 2],
    tol: f64,
    inset: f64,
) -> Vec<bool> {
    let mut exact: FxHashMap<(i64, usize, [[i64; 3]; 3]), usize> = FxHashMap::default();
    for (t, c) in caps.iter().enumerate().filter_map(|(t, c)| c.as_ref().map(|c| (t, c))) {
        exact.entry((c.bucket, c.facing, c.key)).or_insert(t);
    }
    // A repeated pair cancels exactly. Buckets where any triangle repeats none
    // are sampled, within one budget for the whole mesh.
    let mut regions = UnionFind::new(caps.len());
    let (mut covered, mut matched) = (vec![false; caps.len()], vec![false; caps.len()]);
    let mut mixed = FxHashMap::<i64, ()>::default();
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap else { continue };
        match exact.get(&(c.bucket, 1 - c.facing, c.key)) {
            Some(&o) => {
                (covered[t], matched[t]) = (true, true);
                regions.union(o as u32, t as u32);
            }
            None => _ = mixed.insert(c.bucket, ()),
        }
    }
    let pairs = sides.iter().filter(|(b, _)| mixed.contains_key(b));
    let pairs = pairs.fold(0_usize, |n, (_, s)| n.saturating_add(s[0].len().saturating_mul(s[1].len())));
    let lies_on = |o: usize, s: [f64; 3]| caps[o].as_ref().is_some_and(|o| on_cap(o, s, project(uv, s), tol));
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap.as_ref().filter(|_| pairs <= PAIR_BUDGET && !matched[t]) else { continue };
        let Some(side) = sides.get(&c.bucket) else { continue };
        // Every sample is tried, so a triangle that is only partly covered
        // still joins the region of the caps it overlaps. Neighbouring
        // samples usually land on the same partner: try it first.
        let (mut all, mut last) = (true, usize::MAX);
        for s in samples(&c.corners, inset) {
            if last != usize::MAX && lies_on(last, s) {
                continue;
            }
            match side[1 - c.facing].iter().copied().find(|&o| lies_on(o, s)) {
                Some(o) => {
                    regions.union(o as u32, t as u32);
                    last = o;
                }
                None => all = false,
            }
        }
        covered[t] = all;
    }
    // Per region, summed in triangle order (so the totals do not depend on map
    // order): area per facing, all covered, and any triangle sampled.
    let mut verdict = vec![([0.0; 2], true, false); caps.len()];
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap else { continue };
        let entry = &mut verdict[regions.find(t as u32) as usize];
        entry.0[c.facing] += c.area;
        entry.1 &= covered[t];
        entry.2 |= !matched[t];
    }
    // Written to fail on NaN, which keeps the region.
    let goes = |&([neg, pos], all, _): &([f64; 2], bool, bool)| all && (neg - pos).abs() <= MEMBRANE_AREA_REL * neg.max(pos);
    // A sampled region about to go is probed at every edge: an opposite cap
    // past it, where no cap of its own facing is, means the outlines differ,
    // and both regions stay. Repeated pairs alone have equal outlines.
    let mut keep = vec![false; caps.len()];
    for (t, cap) in caps.iter().enumerate() {
        let Some(c) = cap else { continue };
        let root = regions.find(t as u32) as usize;
        let Some(side) = sides.get(&c.bucket).filter(|_| verdict[root].2 && goes(&verdict[root])) else { continue };
        for s in edge_probes(&c.corners, 2.0 * inset) {
            if side[c.facing].iter().any(|&o| lies_on(o, s)) { continue; }
            if let Some(o) = side[1 - c.facing].iter().copied().find(|&o| lies_on(o, s)) {
                keep[root] = true;
                keep[regions.find(o as u32) as usize] = true;
            }
        }
    }
    let mut root = |t: usize| regions.find(t as u32) as usize;
    (0..caps.len()).map(|t| caps[t].is_some() && goes(&verdict[root(t)]) && !keep[root(t)]).collect()
}

/// Whether `s` (lateral `at`) is within `tol` of cap `o`'s plane and inside it.
fn on_cap(o: &CapTri, s: [f64; 3], at: [f64; 2], tol: f64) -> bool {
    let off = o.normal[0] * s[0] + o.normal[1] * s[1] + o.normal[2] * s[2];
    (off - o.offset).abs() <= tol && inside(o, at)
}

/// Each edge's midpoint pushed `reach` outward, in the triangle's plane. A
/// needle edge gives a NaN point, which lies on no cap.
fn edge_probes(q: &[[f64; 3]; 3], reach: f64) -> [[f64; 3]; 3] {
    std::array::from_fn(|e| {
        let (p, r, w) = (q[e], q[(e + 1) % 3], q[(e + 2) % 3]);
        let edge: [f64; 3] = std::array::from_fn(|k| r[k] - p[k]);
        let to_w: [f64; 3] = std::array::from_fn(|k| w[k] - p[k]);
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let along = dot(to_w, edge) / dot(edge, edge);
        let inward: [f64; 3] = std::array::from_fn(|k| to_w[k] - edge[k] * along);
        let scale = reach / dot(inward, inward).sqrt();
        std::array::from_fn(|k| (p[k] + r[k]) * 0.5 - inward[k] * scale)
    })
}

/// Points spread across a triangle: its corners pulled `inset` toward the
/// centroid (at most halfway), the centroid, and the points halfway from the
/// centroid to each corner and to each edge midpoint. The corners catch a cap
/// that overhangs its partner by more than the inset at a corner.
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

/// Twice the signed area of a lateral triangle.
fn signed_area(t: &[[f64; 2]; 3]) -> f64 {
    (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])
}

/// Whether `p` lies in the cap's lateral triangle, edges included (a sample on
/// an edge two triangles share belongs to both). A zero-area triangle has an
/// infinite or NaN `inv_area` and holds nothing.
fn inside(c: &CapTri, p: [f64; 2]) -> bool {
    let t = &c.lateral;
    let cross = |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    c.inv_area.is_finite()
        && [cross(t[0], t[1]), cross(t[1], t[2]), cross(t[2], t[0])]
            .iter()
            .all(|x| x * c.inv_area >= -BARYCENTRIC_SLACK)
}
