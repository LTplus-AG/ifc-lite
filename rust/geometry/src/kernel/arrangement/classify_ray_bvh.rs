// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Host-side lookups in the cutter through one BVH per component: ray parity
//! (`BComponents::inside`) and the coincident faces of a point
//! (`BComponents::surface_normal`). See [`BComponents::component_inside`] and
//! [`BComponents::faces_near`] for why each verdict equals the full scan's.

use super::super::super::broadphase::{tri_aabb, Bvh};
use super::super::super::near_band::{NearBand, NEAR_BAND_FLOOR};
use super::super::ray_parity::{exact_seg_hits_tri, point_inside, ray_dir, sound_far};
use super::super::Tri;
use super::{cross3, dot3, sub_f64, BComponents};

impl BComponents<'_> {
    /// [`point_inside`] for component `k`, with the same far endpoint (the same
    /// [`sound_far`] over the same inflated box) and the same exact crossing
    /// test, but the triangles tested come from a BVH instead of a full scan.
    ///
    /// Verdict-identical by construction:
    /// - an exact crossing means the segment meets the triangle or its edge at a
    ///   point inside the triangle's (exact) AABB, so the triangle passes the BVH's slab tests
    ///   unless rounding in those tests exceeds the pad;
    /// - the pad is at least `PAD_REL * reach`, where `reach` bounds every
    ///   coordinate of the tree and of the query segment. `operand_extent` is at
    ///   least twice the component's largest coordinate and `ray_dir`'s smallest
    ///   component is about 0.30, so every slab denominator `|far_i - p_i|` is at
    ///   least `reach / 40`, and the slab test's rounding stays below about
    ///   `500 * f64::EPSILON * reach` (about `1.1e-13 * reach`), some 8000 times
    ///   under the pad `2^-30 * reach`;
    /// - a query whose segment reaches beyond `reach` falls back to the full scan;
    /// - each triangle is one BVH leaf and a tree visits a leaf at most once, so
    ///   the candidates hold every exactly-crossed triangle exactly once and the
    ///   crossing count, hence its parity, equals the full scan's;
    /// - the exact test uses explicit predicates only, so no escalation is counted
    ///   on either path and the #1109 budget trips at the same points.
    pub(super) fn component_inside(&self, k: usize, comp: &[Tri], p: [f64; 3]) -> bool {
        if comp.is_empty() {
            return false; // no crossings to count, as in `point_inside`
        }
        #[cfg(test)]
        if super::classify_bvh_tests::FORCE_LINEAR.with(|f| f.get()) {
            return point_inside(p, comp, self.exts[k], self.aabbs[k]);
        }
        let far = sound_far(p, ray_dir(), self.exts[k], self.aabbs[k]);
        let (bvh, reach) = self.tree(k, comp);
        let query_mag = (0..3).fold(0.0f64, |m, i| m.max(p[i].abs()).max(far[i].abs()));
        if !(query_mag <= *reach) {
            return point_inside(p, comp, self.exts[k], self.aabbs[k]);
        }
        // Taken out of the cell for the query and put back after it: no borrow
        // is held across the crossing tests, so this cannot alias or panic.
        let mut candidates = self.ray_scratch.take();
        candidates.clear();
        bvh.ray_candidates(p, far, &mut candidates);
        let odd = candidates.iter().filter(|&&i| exact_seg_hits_tri(p, far, &comp[i as usize])).count() % 2 == 1;
        self.ray_scratch.set(candidates);
        odd
    }

    /// The tree over component `k`, built on first use, and the largest
    /// coordinate magnitude its pad covers.
    ///
    /// A leaf is its triangle's box. A sliver whose computed normal is mostly
    /// rounding gets the component's box instead, so that it is a candidate
    /// everywhere (see [`Self::faces_near`]).
    pub(super) fn tree(&self, k: usize, comp: &[Tri]) -> &(Bvh, f64) {
        const PAD_REL: f64 = 1.0 / 1_073_741_824.0; // 2^-30
        self.ray_bvhs[k].get_or_init(|| {
            let (lo, hi) = self.aabbs[k];
            let box_mag = (0..3).fold(0.0f64, |m, i| m.max(lo[i].abs()).max(hi[i].abs()));
            // Covers the tree and any segment that starts within a few extents of it.
            let reach = 4.0 * (box_mag + self.exts[k]);
            let boxes = comp.iter().map(|t| if normal_is_rounding(t) { self.aabbs[k] } else { tri_aabb(t) });
            (Bvh::from_boxes_with_min_pad(boxes, PAD_REL * reach), reach)
        })
    }

    /// Every triangle of component `k` that can carry `c` on its face, exactly
    /// or within the near band, in ascending order: the only ones the
    /// coincident-face tests need to look at. Give the list back with
    /// [`Self::done_with`].
    ///
    /// The tests' answers are those of the full scan by construction:
    /// - they start with an exact projection test along the axis of the
    ///   largest component `m` of the triangle's normal `n`, and a gap to its plane
    ///   of at most one band. So `c` is at most `band * |n| / |m|`, that is
    ///   `sqrt(3)` bands, from a point of the triangle, and the query reaches 2;
    /// - what is left of the 2 covers the rounding of the computed `n`, for all
    ///   triangles but those that [`Self::tree`] makes candidates everywhere;
    /// - a triangle that is no candidate fails before the first predicate that
    ///   the #1109 budget counts, so the budget trips at the same points;
    /// - the order is that of the scan, so the first hit is the same one.
    pub(super) fn faces_near(&self, k: usize, comp: &[Tri], c: [f64; 3], band: &NearBand) -> Vec<u32> {
        let mut faces = self.ray_scratch.take();
        faces.clear();
        let all = comp.len() <= FEW_FACES;
        #[cfg(test)]
        let all = all || super::classify_bvh_tests::FORCE_LINEAR.with(|f| f.get());
        if all {
            faces.extend(0..comp.len() as u32);
            return faces;
        }
        let mut band = *band;
        band.observe_point(&c);
        self.tree(k, comp).0.point_candidates(c, 2.0 * band.radius(), &mut faces);
        faces.sort_unstable();
        faces
    }

    pub(super) fn done_with(&self, faces: Vec<u32>) {
        self.ray_scratch.set(faces);
    }
}

/// Up to here a scan costs no more than the tree. A box has 12 triangles.
pub(super) const FEW_FACES: usize = 32;

/// Whether rounding may turn the computed normal of `t` so far that a point
/// accepted as near its plane is out of reach of [`BComponents::faces_near`].
///
/// With edges of length `l`, each component of the normal is off by at most
/// `2^-50 * l^2`. Across the triangle that moves a point of its plane by
/// `sqrt(3) * 2^-50 * l^3 / |n|`, and by `sqrt(3)` times as much along the
/// projection axis. A quarter of the smallest band is left for these three
/// `2^-50 * l^3 / |n|`, so 12 of them have to fit into one, and 16 are asked.
fn normal_is_rounding(t: &Tri) -> bool {
    const ROUNDING: f64 = 1.0 / 1_125_899_906_842_624.0; // 2^-50
    let (a, b) = (sub_f64(t[1], t[0]), sub_f64(t[2], t[0]));
    let (n, l2) = (cross3(a, b), dot3(a, a).max(dot3(b, b)));
    // Not `>`, so that a normal that is no number counts as rounding.
    !(l2 * l2.sqrt() * ROUNDING * 16.0 <= NEAR_BAND_FLOOR * dot3(n, n).sqrt())
}
