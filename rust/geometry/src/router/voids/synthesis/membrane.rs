// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Remove the overlapping interior caps of extrusions joined end to end.

use super::super::{GeometryRouter, NORMALIZE_EPSILON};
use crate::math::aabb::Aabb3;
use crate::union_find::UnionFind;
use crate::{Mesh, Vector3};
use geom::{
    edge_probes, lateral_inset, project, rounding_slack, samples, tri_geometry, CapFace, CapTri,
    Region, TriGeometry,
};
use rustc_hash::FxHashMap;
use std::cell::LazyCell;

fn penetration_axis(opening_mesh: &Mesh, axis_dir: Vector3<f64>) -> Vector3<f64> {
    // Penetration axis: the cutter's cylinder/extrusion axis, along which the
    // two glued solids stack and their shared seam caps lie. Prefer the
    // supplied depth direction; fall back to the cutter's longest bbox axis.
    let mut d = axis_dir;
    if d.norm() < NORMALIZE_EPSILON {
        let bounds = Aabb3::from_f32_positions(&opening_mesh.positions);
        let (lo, hi) = (bounds.min, bounds.max);
        let ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
        // A non-finite extent still has a total order. As in max_by,
        // the last axis wins an exact tie.
        let la = (1..3).fold(0, |best, i| {
            if ext[i].total_cmp(&ext[best]).is_lt() {
                best
            } else {
                i
            }
        });
        d = Vector3::new(
            if la == 0 { 1.0 } else { 0.0 },
            if la == 1 { 1.0 } else { 0.0 },
            if la == 2 { 1.0 } else { 0.0 },
        );
    }
    d /= d.norm();
    d
}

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
    /// We delete the WHOLE shared region of an interior plane that carries cap
    /// faces pointing both along and against the axis, not just
    /// vertex-coincident pairs: the two disks are often
    /// triangulated DIFFERENTLY, so pair-matching leaves a central plug (a square
    /// patch inside the round hole). Removing the full membrane welds the two
    /// solids into one continuous tube whose only caps are the true outer ends, so
    /// the subtract carves a clean through-hole. A no-op for ordinary single-solid
    /// openings (no interior back-to-back cap plane exists).
    ///
    /// A cap triangle goes only when it is COVERED: it repeats an
    /// opposite-facing triangle (to `KEY_CELLS`), or every sample across it
    /// (corners included, inset by `lateral_inset`) lies on an opposite-facing
    /// cap triangle of the same plane. Covering links caps into regions, and a
    /// region goes only when all of it is covered, both facings give up the
    /// same area, and its two facings have the same outline: where their
    /// outline edges differ, no opposite cap may reach past one where its own
    /// facing does not (see [`membrane_tris`]). Areas and outlines may differ by
    /// what a few f32 steps move them ([`rounding_slack`]), since the two solids
    /// can be written, placed or rounded apart. Comparing lateral footprints is not enough.
    /// Centroid boxes made differently triangulated disks (a centre fan against
    /// two diagonals) disagree and left half a membrane. Vertex boxes plus equal
    /// area matched a sheared single solid's TRUE end caps (complementary halves
    /// on different planes), two stacked prisms on complementary halves of a
    /// square, congruent caps shifted against each other, two mirrored steps
    /// whose imbalances cancelled across one bucket, two squares notched on
    /// opposite edges, whose interior samples all landed on the other side,
    /// and notches whose opposite corners the two caps fill.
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
        // it is. The first pass checks the triangles' indices as it reads them,
        // so only those of a trailing partial triple are checked here.
        let vertex_count = opening_mesh.positions.len() / 3;
        let trailing = &opening_mesh.indices[tri_count * 3..];
        if tri_count < 4 || trailing.iter().any(|&i| i as usize >= vertex_count) {
            return opening_mesh.clone();
        }
        let d = penetration_axis(opening_mesh, axis_dir);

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

        // A cap triangle's bucket and facing (0 against the axis, 1 along it).
        let class = |([a, b, c], n, nl): &TriGeometry| -> Option<(i64, usize)> {
            let align = (n[0] * d.x + n[1] * d.y + n[2] * d.z) / nl;
            // Written to fail on NaN: `NaN < 1e-12` is false, and a NaN plane
            // offset rounds into interior bucket 0, seeding a membrane there.
            if !(*nl >= 1e-12 && align.abs() > 0.9) {
                return None; // degenerate, or a tube wall
            }
            let cs = (a[0] + b[0] + c[0]) / 3.0 * d.x
                + (a[1] + b[1] + c[1]) / 3.0 * d.y
                + (a[2] + b[2] + c[2]) / 3.0 * d.z;
            cs.is_finite().then(|| (bucket(cs), (align > 0.0) as usize))
        };
        // First pass, as cheap as it can be: the interior caps. A plain prism
        // has none, so nothing is stored for it, and a single solid without an
        // interior bucket carrying both facings stops here.
        let mut interior: Vec<(usize, i64, usize)> = Vec::new();
        let mut facings: FxHashMap<i64, [bool; 2]> = FxHashMap::default();
        for (t, tri) in opening_mesh.indices.chunks_exact(3).enumerate() {
            let Some(geometry) = tri_geometry(opening_mesh, tri) else {
                return opening_mesh.clone();
            };
            let Some((bk, facing)) = class(&geometry) else {
                continue;
            };
            if bk != min_b && bk != max_b {
                interior.push((t, bk, facing));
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
        let mut caps: Vec<CapTri> = Vec::new();
        interior.retain(|(_, bk, _)| facings.get(bk).is_some_and(|f| f[0] && f[1]));
        for (t, bk, facing) in interior {
            let Some(geometry) =
                tri_geometry(opening_mesh, &opening_mesh.indices[t * 3..t * 3 + 3])
            else {
                continue;
            };
            sides.entry(bk).or_default()[facing].push(caps.len());
            caps.push(CapTri::new(t, bk, facing, geometry, cell));
        }
        // Same plane means within one bucket cell of it.
        let remove = membrane_tris(&caps, &sides, &opening_mesh.positions, &uv, cell);
        if !remove.contains(&true) {
            return opening_mesh.clone();
        }
        let mut out = opening_mesh.clone();
        out.indices.clear();
        // The caps are in triangle order.
        let mut gone = caps
            .iter()
            .zip(&remove)
            .filter(|(_, &goes)| goes)
            .map(|(c, _)| c.tri)
            .peekable();
        for (t, tri) in opening_mesh.indices.chunks_exact(3).enumerate() {
            if gone.next_if_eq(&t).is_none() {
                out.indices.extend_from_slice(tri);
            }
        }
        out
    }
}

#[path = "membrane_geom.rs"]
mod geom;

/// Past this many opposite-facing pairs, summed over the buckets that need
/// sampling, triangles that do not repeat an opposite one (to `KEY_CELLS`)
/// are not sampled (they stay, a closed double layer). Identical glued caps of
/// any size are matched without it. What sampling leaves of it bounds the
/// outline probes; a region whose probes would pass it stays.
const PAIR_BUDGET: usize = 1 << 20;

/// Which cap triangles are membrane. A triangle is COVERED when it repeats an
/// opposite-facing triangle of its bucket (to `KEY_CELLS`), or when every sample across
/// it lies on an opposite-facing triangle of its bucket in the same plane
/// (within `tol`). Covering links triangles into regions, and a region goes
/// only when every triangle in it is covered, both facings give up the same
/// area, and the two facings have the same outline, both up to
/// [`rounding_slack`], the distance rounding may have moved an outline by. A
/// stepped cutter's step face stays, and two mirrored steps sharing a bucket
/// cannot cancel each other's imbalance.
fn membrane_tris(
    caps: &[CapTri],
    sides: &FxHashMap<i64, [Vec<usize>; 2]>,
    positions: &[f32],
    uv: &[[f64; 3]; 2],
    tol: f64,
) -> Vec<bool> {
    // Reads every position; a seam of exactly repeated pairs does not need it.
    let slack = LazyCell::new(|| rounding_slack(positions, tol));
    let mut exact: FxHashMap<(i64, usize, [[i64; 3]; 3]), usize> = FxHashMap::default();
    for (t, c) in caps.iter().enumerate() {
        exact.entry((c.bucket, c.facing, c.key)).or_insert(t);
    }
    // A repeated pair cancels exactly. Buckets where any triangle repeats none
    // are sampled, within one budget for the whole mesh.
    let mut regions = UnionFind::new(caps.len());
    let (mut covered, mut matched) = (vec![false; caps.len()], vec![false; caps.len()]);
    let mut mixed = FxHashMap::<i64, ()>::default();
    for (t, c) in caps.iter().enumerate() {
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
    let sampled = |c: &CapTri| pairs <= PAIR_BUDGET && mixed.contains_key(&c.bucket);
    let faces: Vec<Option<CapFace>> = caps
        .iter()
        .map(|c| sampled(c).then(|| CapFace::new(&c.corners, uv, tol)))
        .collect();
    let lies_on = |o: usize, s: [f64; 3], at: [f64; 2]| {
        faces[o].as_ref().is_some_and(|o| o.holds(s, at, tol))
    };
    for (t, c) in caps.iter().enumerate() {
        let Some(side) = sides.get(&c.bucket).filter(|_| sampled(c) && !matched[t]) else {
            continue;
        };
        // Every sample is tried, so a triangle that is only partly covered
        // still joins the region of the caps it overlaps. Neighbouring
        // samples usually land on the same partner: try it first.
        let (mut all, mut last) = (true, usize::MAX);
        for s in samples(&c.corners, lateral_inset(&c.corners, tol)) {
            let at = project(uv, s);
            if last != usize::MAX && lies_on(last, s, at) {
                continue;
            }
            match side[1 - c.facing].iter().copied().find(|&o| lies_on(o, s, at)) {
                Some(o) => {
                    regions.union(o as u32, t as u32);
                    last = o;
                }
                None => all = false,
            }
        }
        covered[t] = all;
    }
    let roots: Vec<usize> = (0..caps.len())
        .map(|t| regions.find(t as u32) as usize)
        .collect();
    // Per region, summed in triangle order (so the totals do not depend on map
    // order): area per facing, all covered, and any triangle sampled.
    let mut verdict = vec![
        Region {
            area: [0.0; 2],
            covered: true,
            sampled: false,
            rounding: 0.0
        };
        caps.len()
    ];
    for (t, c) in caps.iter().enumerate() {
        let region = &mut verdict[roots[t]];
        region.area[c.facing] += c.area;
        region.covered &= covered[t];
        region.sampled |= !matched[t];
    }
    // Moving an outline by `slack` changes its area by at most about `slack`
    // times its length, which the triangles' perimeters bound: half their sum,
    // as both facings add theirs. Only a region the area rule alone would keep
    // needs it, and adding stops once it goes.
    for (t, c) in caps.iter().enumerate() {
        let region = &mut verdict[roots[t]];
        if region.covered && !region.goes() {
            region.rounding += 0.5 * *slack * c.perimeter();
        }
    }
    // Repeated pairs alone have the same outline on both facings.
    let outlined = |r: &Region| r.sampled && r.goes();
    // A sampled region about to go: each facing's outline is its edges used
    // once (corner keys to `KEY_CELLS`). An outline edge the other facing
    // does not also use once is probed just outside: an opposite cap there,
    // where no cap of its own facing is (to `slack`), means the outlines
    // differ, and both regions stay. Equal outlines need no probe.
    let mut edges: FxHashMap<(usize, usize, [[i64; 3]; 2]), u32> = FxHashMap::default();
    for (t, c) in caps.iter().enumerate() {
        if !outlined(&verdict[roots[t]]) {
            continue;
        }
        for e in 0..3 {
            *edges.entry((roots[t], c.facing, c.edge(e))).or_default() += 1;
        }
    }
    let (mut keep, mut budget) = (vec![false; caps.len()], PAIR_BUDGET.saturating_sub(pairs));
    for (t, c) in caps.iter().enumerate() {
        let root = roots[t];
        let Some(side) = sides
            .get(&c.bucket)
            .filter(|_| !keep[root] && outlined(&verdict[root]))
        else {
            continue;
        };
        let inset = lateral_inset(&c.corners, tol);
        let once = |facing: usize, e: usize| edges.get(&(root, facing, c.edge(e))) == Some(&1);
        for e in (0..3).filter(|&e| once(c.facing, e) && !once(1 - c.facing, e)) {
            let Some(left) = budget.checked_sub(3 * (side[0].len() + side[1].len())) else {
                keep[root] = true;
                break;
            };
            budget = left;
            for s in edge_probes(&c.corners, e, 2.0 * inset) {
                let at = project(uv, s);
                // At most half the reach, so an edge never hides its own probes.
                let own = |o: usize| {
                    faces[o]
                        .as_ref()
                        .is_some_and(|o| o.nearly_holds(s, at, tol, slack.min(inset)))
                };
                if side[c.facing].iter().any(|&o| own(o)) {
                    continue;
                }
                if let Some(o) = side[1 - c.facing].iter().copied().find(|&o| lies_on(o, s, at)) {
                    keep[root] = true;
                    keep[roots[o]] = true;
                }
            }
        }
    }
    roots
        .iter()
        .map(|&root| verdict[root].goes() && !keep[root])
        .collect()
}
