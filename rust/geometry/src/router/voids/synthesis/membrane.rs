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
    /// The footprints are the boxes of the cap triangles' VERTICES, a cap
    /// triangle goes only when all of it lies in the overlap, and only when both
    /// sides give up the same area there (see [`membrane_regions`]). Centroids made
    /// differently triangulated disks (a centre fan against two diagonals)
    /// disagree: their overlap held one side's triangles and not the other's,
    /// leaving half a membrane, and a one-triangle cap had no extent at all.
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

        // Lateral basis (u, v) ⊥ axis, for the spatial-overlap test below.
        let helper = if d.x.abs() < 0.9 {
            Vector3::new(1.0, 0.0, 0.0)
        } else {
            Vector3::new(0.0, 1.0, 0.0)
        };
        let u = d.cross(&helper).normalize();
        let v = d.cross(&u);

        // Per interior cap-plane bucket, track the LATERAL (⊥ axis) bounding box of
        // the +axis-facing and −axis-facing cap faces SEPARATELY. Two solids glued
        // cap-to-cap leave an outward cap of one and an inward cap of the other on
        // the same plane — but, crucially, with the SAME lateral footprint (the
        // shared disk). Tracking direction alone is not enough: two laterally
        // SEPARATE caps (e.g. side-by-side cutters abutting at one offset) would
        // also carry both directions in the bucket, and welding them would punch
        // through solid material between the holes. So a bucket is a membrane only
        // where the two footprints actually OVERLAP, and only that overlap region
        // is removed — a lone cap or a disjoint neighbour sharing the offset is
        // kept. A genuine two-hole opening is therefore not merged into one.
        // The boxes bound VERTICES; see the doc comment.
        let bbox_union = |bb: &mut Option<[f64; 4]>, t: [f64; 4]| match bb {
            None => *bb = Some(t),
            Some(b) => {
                b[0] = b[0].min(t[0]);
                b[1] = b[1].max(t[1]);
                b[2] = b[2].min(t[2]);
                b[3] = b[3].max(t[3]);
            }
        };
        let mut buckets: HashMap<i64, [Option<[f64; 4]>; 2]> = HashMap::new();
        // Per cap triangle: (bucket, lateral vertex box, facing, area); non-caps
        // use bucket i64::MIN.
        let mut cap_tris: Vec<CapTri> = Vec::with_capacity(tri_count);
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
                cap_tris.push((i64::MIN, [0.0; 4], 0, 0.0)); // degenerate, or a tube wall
                continue;
            }
            let (lu, lv) = ([a, b, c].map(|q| q[0] * u.x + q[1] * u.y + q[2] * u.z),
                [a, b, c].map(|q| q[0] * v.x + q[1] * v.y + q[2] * v.z));
            let tri_box = [lu[0].min(lu[1]).min(lu[2]), lu[0].max(lu[1]).max(lu[2]),
                lv[0].min(lv[1]).min(lv[2]), lv[0].max(lv[1]).max(lv[2])];
            let bk = bucket(cs);
            let facing = (align > 0.0) as usize;
            cap_tris.push((bk, tri_box, facing, 0.5 * nl));
            if bk != min_b && bk != max_b {
                let e = buckets.entry(bk).or_insert([None, None]);
                bbox_union(&mut e[facing], tri_box);
            }
        }
        let membrane_region = membrane_regions(&buckets, &cap_tris);
        if membrane_region.is_empty() {
            return opening_mesh.clone();
        }
        let mut out = opening_mesh.clone();
        out.indices.clear();
        for t in 0..tri_count {
            let (bk, b, ..) = cap_tris[t];
            if membrane_region.get(&bk).is_some_and(|r| within(r, &b)) {
                continue; // wholly inside the overlapping membrane footprint
            }
            out.indices.push(opening_mesh.indices[t * 3]);
            out.indices.push(opening_mesh.indices[t * 3 + 1]);
            out.indices.push(opening_mesh.indices[t * 3 + 2]);
        }
        out
    }
}

/// A cap triangle: plane bucket, lateral vertex box `[u0, u1, v0, v1]`,
/// facing (1 along the axis, 0 against it) and area.
type CapTri = (i64, [f64; 4], usize, f64);

/// Whether the lateral box `b` lies in the region `r`, to a 0.1 mm pad.
fn within(r: &[f64; 4], b: &[f64; 4]) -> bool {
    const PAD: f64 = 1.0e-4;
    b[0] >= r[0] - PAD && b[1] <= r[1] + PAD && b[2] >= r[2] - PAD && b[3] <= r[3] + PAD
}

/// The membrane region of each interior bucket: where its +face and −face
/// footprints overlap laterally, kept only when the triangles of each side
/// that lie wholly in it cover the same area. Removing one side's triangles
/// and not the other's opens the cutter: a stepped cutter's wide cap is not
/// split where the narrow cap above it ends, so only the narrow side lies in
/// the overlap, and that is a real step face, not a membrane.
fn membrane_regions(
    buckets: &HashMap<i64, [Option<[f64; 4]>; 2]>,
    cap_tris: &[CapTri],
) -> HashMap<i64, [f64; 4]> {
    let mut regions = HashMap::new();
    for (&bk, dirs) in buckets {
        if let (Some(neg), Some(pos)) = (dirs[0], dirs[1]) {
            let iu0 = neg[0].max(pos[0]);
            let iu1 = neg[1].min(pos[1]);
            let iv0 = neg[2].max(pos[2]);
            let iv1 = neg[3].min(pos[3]);
            // Require a non-degenerate overlap so caps merely touching at an
            // edge/corner (a real internal partition, not a coincident disk)
            // are not welded.
            if iu1 - iu0 > 1.0e-3 && iv1 - iv0 > 1.0e-3 {
                regions.insert(bk, [iu0, iu1, iv0, iv1]);
            }
        }
    }
    // Summed in triangle order, so the totals do not depend on map order.
    let mut covered: HashMap<i64, [f64; 2]> = HashMap::new();
    for (bk, b, facing, area) in cap_tris {
        if regions.get(bk).is_some_and(|r| within(r, b)) {
            covered.entry(*bk).or_insert([0.0; 2])[*facing] += area;
        }
    }
    regions.retain(|bk, _| {
        covered.get(bk).is_some_and(|&[neg, pos]| (neg - pos).abs() <= 1.0e-4 * neg.max(pos))
    });
    regions
}
