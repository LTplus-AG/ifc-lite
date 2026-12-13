// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Triangle-pair BVH scan and tight contact-region bounds for narrow-phase
//! clash detection. Split out of `narrow.rs` to keep functions under 150 lines;
//! logic matches `packages/clash/src/engine-ts/narrow.ts` bit-for-bit.

use crate::aabb::Aabb;
use crate::tri_mesh::TriMesh;
use crate::triangle::{tri_tri_distance, tri_tri_intersect, tri_tri_plane_separated};
use crate::vec3::{centroid, mid, Vec3};

pub(crate) struct ScanSummary {
    pub(crate) intersects: bool,
    pub(crate) contact_sum: [f64; 3],
    pub(crate) contact_n: u32,
    pub(crate) c_min: Vec3,
    pub(crate) c_max: Vec3,
    pub(crate) nc_min: Vec3,
    pub(crate) nc_max: Vec3,
    pub(crate) nc_n: u32,
    pub(crate) min_dist: f64,
    pub(crate) closest_a: Vec3,
    pub(crate) closest_b: Vec3,
    pub(crate) cross_small: Option<Vec<u8>>,
    pub(crate) cross_large: Option<Vec<u8>>,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn scan_triangle_pairs(
    small: &TriMesh,
    large: &TriMesh,
    aabb_a_min: Vec3,
    aabb_b_min: Vec3,
    contained: bool,
    tolerance: f64,
    margin: f64,
) -> ScanSummary {
    // A CONTAINED pair (one element's AABB wholly inside the other's) is the
    // one class whose AABB estimate is fabricated — the signed gap reads the
    // small element's own extent, not anything about the overlap (#1866) —
    // so for such pairs collect the crossing triangles: their vertices are
    // the mesh-level evidence `depth_clash_result`'s f32 noise-floor gate
    // needs (see `crossing_vertex_penetration` — evidence for the floor test
    // only, never a reported depth). Allocated only for contained pairs;
    // every other pair has a genuine AABB overlap bound to floor-test.
    let mut cross_small = if contained { Some(vec![0u8; small.count]) } else { None };
    let mut cross_large = if contained { Some(vec![0u8; large.count]) } else { None };

    let mut intersects = false;
    let mut contact_sum: [f64; 3] = [0.0, 0.0, 0.0];
    let mut contact_n: u32 = 0;
    // Tight contact AABB: min/max of the crossing-triangle contact points, so
    // a hard verdict reports the local contact region, not the whole-element
    // AABB overlap (#1362 / #1402).
    let mut c_min: Vec3 = [f64::INFINITY; 3];
    let mut c_max: Vec3 = [f64::NEG_INFINITY; 3];
    // Near-contact AABB for coplanar/flush overlaps (no triangle crossing):
    // the local touching region, e.g. a wall corner, not the whole-element
    // AABB intersection (#1362 / #1402).
    let mut nc_min: Vec3 = [f64::INFINITY; 3];
    let mut nc_max: Vec3 = [f64::NEG_INFINITY; 3];
    let mut nc_n: u32 = 0;
    let mut min_dist = f64::INFINITY;
    let mut closest_a: Vec3 = aabb_a_min;
    let mut closest_b: Vec3 = aabb_b_min;

    let mut active_small: Vec<u32> = Vec::new();
    let used_dual = small.collect_overlapping_tris(large, margin, &mut active_small);
    let mut hits = Vec::new();
    let mut check_tri = |ts: usize| {
        hits.clear();
        large.query_tris_into(&small.tri_bounds(ts).inflate(margin), &mut hits);
        if hits.is_empty() { return; }
        let [s0, s1, s2] = small.tri(ts);
        for &tl in &hits {
            let [l0, l1, l2] = large.tri(tl as usize);
            if tri_tri_intersect(s0, s1, s2, l0, l1, l2) {
                intersects = true;
                if let (Some(cs), Some(cl)) = (cross_small.as_mut(), cross_large.as_mut()) {
                    cs[ts] = 1;
                    cl[tl as usize] = 1;
                }
                let c = mid(centroid(s0, s1, s2), centroid(l0, l1, l2));
                contact_sum[0] += c[0];
                contact_sum[1] += c[1];
                contact_sum[2] += c[2];
                contact_n += 1;
                for i in 0..3 {
                    if c[i] < c_min[i] { c_min[i] = c[i]; }
                    if c[i] > c_max[i] { c_max[i] = c[i]; }
                }
            } else {
                let dist_lim = if intersects { tolerance } else { margin };
                if tri_tri_plane_separated(s0, s1, s2, l0, l1, l2, dist_lim) { continue; }
                let (dist, p_a, p_b) = tri_tri_distance(s0, s1, s2, l0, l1, l2);
                if dist < min_dist {
                    min_dist = dist;
                    closest_a = p_a;
                    closest_b = p_b;
                }
                if dist <= tolerance {
                    let cp = mid(p_a, p_b);
                    nc_n += 1;
                    for i in 0..3 {
                        if cp[i] < nc_min[i] { nc_min[i] = cp[i]; }
                        if cp[i] > nc_max[i] { nc_max[i] = cp[i]; }
                    }
                }
            }
        }
    };
    if used_dual {
        for &ts in &active_small { check_tri(ts as usize); }
    } else {
        for ts in 0..small.count { check_tri(ts); }
    }

    ScanSummary {
        intersects,
        contact_sum,
        contact_n,
        c_min,
        c_max,
        nc_min,
        nc_max,
        nc_n,
        min_dist,
        closest_a,
        closest_b,
        cross_small,
        cross_large,
    }
}

pub(crate) fn compute_contact_bounds(scan: &ScanSummary, overlap: Aabb) -> Aabb {
    // Tight contact region: union of the triangle crossings (c_min/c_max) and
    // coplanar/flush touches (nc_min/nc_max), clamped to the element overlap —
    // crossings alone miss coincident faces, near-contacts alone miss angled
    // crossings. Falls back to the overlap when neither was captured (#1362/#1402).
    let mut t_min: Vec3 = [f64::INFINITY; 3];
    let mut t_max: Vec3 = [f64::NEG_INFINITY; 3];
    let mut t_n: u32 = 0;
    if scan.contact_n > 0 {
        for i in 0..3 {
            if scan.c_min[i] < t_min[i] { t_min[i] = scan.c_min[i]; }
            if scan.c_max[i] > t_max[i] { t_max[i] = scan.c_max[i]; }
        }
        t_n += 1;
    }
    if scan.nc_n > 0 {
        for i in 0..3 {
            if scan.nc_min[i] < t_min[i] { t_min[i] = scan.nc_min[i]; }
            if scan.nc_max[i] > t_max[i] { t_max[i] = scan.nc_max[i]; }
        }
        t_n += 1;
    }
    if t_n > 0 {
        // Clamp per-axis to the element overlap (overlap_bounds would degenerate
        // a disjoint axis to a midpoint that can land OUTSIDE the overlap).
        let mut min: Vec3 = [0.0; 3];
        let mut max: Vec3 = [0.0; 3];
        for i in 0..3 {
            min[i] = t_min[i].max(overlap.min[i]).min(overlap.max[i]);
            max[i] = t_max[i].max(overlap.min[i]).min(overlap.max[i]);
        }
        Aabb::new(min, max)
    } else {
        overlap
    }
}
