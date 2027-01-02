// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Multi-component B-operand wrapper (`BComponents`) for disjoint-cutter
//! boolean classification: per-component AABB prefiltering, ray parity,
//! coincident/near surface lookup, and regime-2 interface probing.

use super::super::ray_parity::{operand_extent, ray_dir};
use super::super::{Arrangement, BoolOp, Tri};
use super::dot3;
use super::finite_patch::AdjacentFaces;
use super::surface::{self, near_on_surface_normal, on_surface_normal, BoundaryCentroid};
use crate::kernel::broadphase::Bvh;
use crate::kernel::budget;
use crate::kernel::interner::Vid;
use crate::kernel::near_band::{near_band_from_extent, NearBand};
use crate::kernel::ImplicitPoint;

/// The B operand as PAIRWISE-DISJOINT closed components (disjoint-cutter
/// batching). The binary boolean is the 1-component special case. Classification
/// against the union of disjoint closed solids decomposes per component —
/// "inside the union" ⇔ "inside exactly one component" — which (a) caps the ray
/// parity scan at the component the ray can actually reach (the per-component
/// AABB prefilter removes the O(|subA|·Σ|B_k|) blowup of a soup-wide cast), and
/// (b) structurally eliminates cross-component graze-parity fragility (a graze
/// on a FAR component can no longer flip the verdict for a near one).
pub(in super::super) struct BComponents<'a> {
    comps: &'a [&'a [Tri]],
    /// Per-component AABB, inflated by `pad` (conservative for both the ray
    /// prefilter and the coincident-face band test).
    pub(super) aabbs: Vec<([f64; 3], [f64; 3])>,
    /// Per-component ray-cast far length (`operand_extent`), exactly as the
    /// binary path computes it for its single operand.
    pub(super) exts: Vec<f64>,
    closed: std::cell::OnceCell<bool>,
    adjacency: Vec<std::cell::OnceCell<AdjacentFaces>>,
    /// Per-component BVH for [`Self::inside`] and [`Self::surface_normal`],
    /// built on first use, with the largest coordinate magnitude its pad covers.
    pub(super) ray_bvhs: Vec<std::cell::OnceCell<(Bvh, f64)>>,
    /// Idle candidate buffer for the lookups in those trees, reused across them
    /// so a host face's probe allocates no list of its own (#14048).
    pub(super) ray_scratch: std::cell::Cell<Vec<u32>>,
}

impl<'a> BComponents<'a> {
    pub(in super::super) fn new(comps: &'a [&'a [Tri]]) -> Self {
        let exts: Vec<f64> = comps.iter().map(|c| operand_extent(c)).collect();
        // Inflation: ≥ 2× the near-coplanar band envelope (`8·SNAP_GRID`,
        // widened far from origin), so a centroid within the coincident-face
        // band of a component face is always inside that component's inflated
        // AABB; also dwarfs any f64 rounding in the slab test. Deterministic
        // FMA-free f64.
        // Deliberately still the SCALAR `near_band_from_extent`: this inflates
        // an axis-aligned box in ALL axes, so there is no plane normal to
        // project onto, and it is only a prefilter. `operand_extent` is
        // `2·hi + 1` and the factor here a further 4x, against a projected band
        // of at most `sqrt(3)·hi·2⁻²²` — a comfortable superset.
        let max_ext = exts.iter().cloned().fold(1.0f64, f64::max);
        let pad = 4.0 * near_band_from_extent(max_ext);
        let aabbs = comps
            .iter()
            .map(|c| {
                let mut lo = [f64::MAX; 3];
                let mut hi = [f64::MIN; 3];
                for t in c.iter() {
                    for v in t {
                        for k in 0..3 {
                            lo[k] = lo[k].min(v[k]);
                            hi[k] = hi[k].max(v[k]);
                        }
                    }
                }
                for k in 0..3 {
                    lo[k] -= pad;
                    hi[k] += pad;
                }
                (lo, hi)
            })
            .collect();
        Self { comps, aabbs, exts, closed: std::cell::OnceCell::new(), adjacency: (0..comps.len()).map(|_| std::cell::OnceCell::new()).collect(),
            ray_bvhs: (0..comps.len()).map(|_| std::cell::OnceCell::new()).collect(),
            ray_scratch: std::cell::Cell::new(Vec::new()) }
    }

    /// Conservative "could the parity segment from `p` hit component `k`?" —
    /// a slab test of `[p, p + dir·ext_k]` against the inflated AABB. Sound:
    /// the component's triangles lie inside the (un-inflated) AABB, so a
    /// segment that misses the inflated AABB has parity 0 there.
    ///
    /// NOTE this tests the UNEXTENDED endpoint, while the parity cast it gates
    /// may be lengthened by `sound_far`. That is still sound, but only via
    /// [`sound_far`]'s early return, so the dependency is stated here rather
    /// than left to be re-derived: a rejection here means the short segment
    /// missed the INFLATED box, hence the default endpoint is outside the
    /// UN-inflated box, hence `sound_far` returns it unchanged and the segment
    /// actually cast is the one this tested. Extending against a padded box
    /// instead of the unpadded one would break this and silently under-count.
    fn ray_may_hit(&self, k: usize, p: [f64; 3]) -> bool {
        let dir = ray_dir();
        let far_l = self.exts[k];
        let q = [p[0] + dir[0] * far_l, p[1] + dir[1] * far_l, p[2] + dir[2] * far_l];
        let (lo, hi) = (&self.aabbs[k].0, &self.aabbs[k].1);
        let (mut t0, mut t1) = (0.0f64, 1.0f64);
        for i in 0..3 {
            let d = q[i] - p[i];
            if d == 0.0 {
                if p[i] < lo[i] || p[i] > hi[i] {
                    return false;
                }
                continue;
            }
            let (a, b) = ((lo[i] - p[i]) / d, (hi[i] - p[i]) / d);
            let (a, b) = if a <= b { (a, b) } else { (b, a) };
            t0 = t0.max(a);
            t1 = t1.min(b);
            if t0 > t1 {
                return false;
            }
        }
        true
    }

    #[inline]
    fn point_in_aabb(&self, k: usize, p: [f64; 3]) -> bool {
        let (lo, hi) = (&self.aabbs[k].0, &self.aabbs[k].1);
        (0..3).all(|i| p[i] >= lo[i] && p[i] <= hi[i])
    }

    /// Is `p` inside the union of the components? (Pairwise-disjoint closed
    /// solids ⇒ inside exactly one ⇒ a per-component exact ray parity, each
    /// prefiltered by its AABB.)
    ///
    /// Passes the already-inflated `self.aabbs[k]` rather than rescanning `comp`.
    /// It contains `comp`'s triangles, so the verdict is unchanged — not merely
    /// faster: escalation counts and the boolean manifest are unaffected.
    pub(super) fn inside(&self, p: [f64; 3]) -> bool {
        self.comps.iter().enumerate().any(|(k, comp)| {
            self.ray_may_hit(k, p) && self.component_inside(k, comp, p)
        })
    }

    /// Regime-1 coincident-face probe across the components: per component the
    /// EXACT [`on_surface_normal`], then its snap-band analogue
    /// [`near_on_surface_normal`]. Disjoint components have at most one eligible.
    /// Cutters that touch can have more: one outside the host against its face,
    /// and one inside whose face is flush with it. The second removes the host
    /// there, so a co-oriented face wins whatever the order. Without one, an
    /// exact hit comes before a near one, as in the binary path.
    pub(super) fn surface_normal(&self, c: [f64; 3], n_own: [f64; 3], own: &Tri, own_exact: [&ImplicitPoint; 3], bands: &[NearBand]) -> Option<[f64; 3]> {
        let (mut exact, mut near) = (None, None);
        for (k, comp) in self.comps.iter().enumerate() {
            if !self.point_in_surface_aabb(k, c, &bands[k]) {
                continue;
            }
            let faces = self.faces_near(k, comp, c, &bands[k]);
            let hit = if self.point_in_aabb(k, c) { on_surface_normal(c, n_own, comp, &faces) } else { None };
            let (first, hit) = if hit.is_some() {
                (&mut exact, hit)
            } else {
                (&mut near, near_on_surface_normal(c, n_own, own, own_exact, comp, &faces, &bands[k], &self.adjacency[k]))
            };
            self.done_with(faces);
            if hit.is_some_and(|n| dot3(n_own, n) > 0.0) {
                return hit;
            }
            *first = first.or(hit);
        }
        exact.or(near)
    }

    /// Whether every cutter is closed. A merged one may have edges with four faces.
    pub(super) fn all_closed(&self) -> bool {
        *self.closed.get_or_init(|| {
            self.comps.iter().all(|c| crate::exact_topology::closed_touching_edges(c.iter().copied()))
        })
    }

    pub(super) fn only_opposed(&self, c: [f64; 3], n_own: [f64; 3], own: &Tri, own_exact: [&ImplicitPoint; 3], bands: &[NearBand]) -> bool {
        self.comps.iter().enumerate().all(|(k, comp)| {
            if !self.point_in_surface_aabb(k, c, &bands[k]) {
                return true;
            }
            let faces = self.faces_near(k, comp, c, &bands[k]);
            let nonopposed = surface::has_nonopposed_surface(c, n_own, own, own_exact, comp, &faces, &bands[k], &self.adjacency[k]);
            self.done_with(faces);
            !nonopposed
        })
    }

    /// Surface lookup alone needs the paired context's finite-projection pad.
    /// Leave existing parity/ray boxes and their callers untouched.
    fn point_in_surface_aabb(&self, k: usize, p: [f64; 3], band: &NearBand) -> bool {
        let pad = 2.0 * band.radius();
        let (lo, hi) = &self.aabbs[k];
        (0..3).all(|i| p[i] >= (lo[i] - pad).next_down()
            && p[i] <= (hi[i] + pad).next_up())
    }

    pub(super) fn on_boundary(&self, arr: &Arrangement, tri: [Vid; 3]) -> bool {
        let Some(centroid) = BoundaryCentroid::new(arr, tri) else { return false };
        for (k, comp) in self.comps.iter().enumerate() {
            if budget::tripped() { return false; }
            if centroid.outside_aabb(&self.aabbs[k]) { continue; }
            // A short component needs no tree, so none is built for it.
            let hit = if comp.len() > super::ray_bvh::FEW_FACES {
                centroid.on_surface_in(comp, &self.tree(k, comp).0)
            } else {
                centroid.on_surface(comp)
            };
            if hit { return true; }
        }
        false
    }

    /// Regime 2 on a coplanar parent: a shared interface without a coincident
    /// face uses the same side-occupancy table as `on_interface_keep`.
    pub(super) fn interface_keep(&self, arr: &Arrangement, tri: [Vid; 3], c: [f64; 3],
        n_own: [f64; 3], op: BoolOp) -> Option<bool> {
        if !self.on_boundary(arr, tri) { return None; }
        let (op_plus, op_minus) = self.solid_side(c, n_own);
        if op_plus == op_minus {
            return None; // strictly in/out — the plain ray-cast decides
        }
        Some(match op {
            BoolOp::Union => !op_plus,
            BoolOp::Intersection => op_minus,
            BoolOp::Difference => !op_minus,
        })
    }

    /// Multi-component `solid_side`: probe an infinitesimal step to each side
    /// of the face along `dir` and test the union-inside on each probe. The
    /// step is sized to the LARGEST component extent (== the binary behavior
    /// for one component).
    fn solid_side(&self, c: [f64; 3], dir: [f64; 3]) -> (bool, bool) {
        let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
        if len == 0.0 {
            return (false, false);
        }
        let max_ext = self.exts.iter().cloned().fold(1.0f64, f64::max);
        let step = max_ext * (1.0 / 1_048_576.0);
        let u = [dir[0] / len * step, dir[1] / len * step, dir[2] / len * step];
        let p_plus = [c[0] + u[0], c[1] + u[1], c[2] + u[2]];
        let p_minus = [c[0] - u[0], c[1] - u[1], c[2] - u[2]];
        (self.inside(p_plus), self.inside(p_minus))
    }
}
