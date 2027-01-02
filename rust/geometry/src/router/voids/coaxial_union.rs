// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Coaxial footprint-union for OVERLAPPING opening clusters (issue #129 lever).
//!
//! The disjoint-cutter batching ([`super`]) collapses openings whose extended
//! AABBs are pairwise disjoint into ONE conforming `subtract_mesh_many`
//! arrangement. Openings whose cutters OVERLAP cannot join a batch — a shared
//! interior boundary makes the N-ary subtract diverge from the true union — so
//! today they fall to the per-opening SEQUENTIAL exact path: N arrangements of a
//! growing host, the dominant cost on i129's opening-dense slabs (one slab with
//! 47 openings, others 39/34/29/24; the cutter prisms overlap).
//!
//! Those overlapping clusters are almost always COAXIAL: every cutter penetrates
//! along one shared axis (35 of 37 multi-opening i129 hosts). For such a cluster
//! the removed solid is `union(footprint_i) × depth`. This module recovers it
//! CHEAPLY and EXACTLY:
//!   1. CLUSTER cutters by extended-AABB overlap (union-find, the SAME 1 mm pad
//!      the batching uses, so touching and abutting cutters cluster too).
//!   2. For a COAXIAL cluster whose members share ONE depth band along the axis,
//!      project every cutter's cap footprint to the plane ⟂ the axis, UNION them
//!      in ONE i_overlay pass (`union_contours_to_shapes`, NonZero fill — not
//!      pairwise), then re-extrude each union shape (outer + holes, via the
//!      watertight CDT caps) back along the axis over the shared band. The result
//!      is a set of PAIRWISE-DISJOINT prisms fed to the existing
//!      `subtract_mesh_many` — N sequential arrangements become ONE.
//!   3. A non-coaxial, or mixed-depth-band, overlapping cluster routes to the
//!      overlap-safe 3D `union_many` (union-then-subtract).
//!
//! CORRECTNESS (never emit worse than the exact kernel):
//!   * 2.5D: only cutters whose depth intervals along the axis COINCIDE (within
//!     tolerance) are footprint-unioned — a partial-depth / blind cutter is never
//!     stretched to a through-cut. Mixed bands defer to `union_many`.
//!   * TRUE cross-section: the footprint is the union of the cutter's CAP
//!     triangles (normal ∥ axis), not the AABB rectangle, so a non-rectangular
//!     opening is cut faithfully. A union shape may carry HOLES (a window grid
//!     leaving a mullion) → multiple disjoint prisms, all fed.
//!   * Every re-extruded prism is checked watertight; the batched subtract must
//!     succeed AND change the host. On ANY failure the whole cluster is left
//!     untouched for the sequential exact path (its members stay unconsumed).
//!
//! Gate: `IFC_LITE_VOID_UNION=0` disables the whole pass (A/B; feature-off is
//! byte-identical to the pre-#129 sequential behaviour). Default ON. wasm has no
//! env, so the default holds on both targets. All math is f64 (FMA-free,
//! `total_cmp` ordering) before the f32 store → deterministic native==wasm.

#[path = "coaxial_union3d.rs"]
mod union3d;
#[path = "coaxial_union_snap.rs"]
mod snap;

mod prisms;
#[cfg(test)]
use prisms::{cutter_footprint, ortho_frame};
use nalgebra::Vector3;

use super::admission::{accept_cut, admit_cutter, Settled};
use super::geom::{mesh_is_closed_exact, mesh_signed_volume, opening_mesh_thinnest_axis_dir};
use super::sweep::mesh_to_keep;
use super::{CutterKind, NORMALIZE_EPSILON};
use crate::csg::ClippingProcessor;
use crate::kernel::budget;
use crate::mesh::Mesh;
use crate::program::openings::execute::Execution;
use crate::router::GeometryRouter;

#[cfg(test)]
thread_local! {
    /// Per-test override of [`enabled`], so a test can exercise BOTH the feature-on
    /// and feature-off paths deterministically without racing the process-global
    /// `OnceLock`/env default (parallel tests each get their own thread-local).
    static ENABLED_OVERRIDE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

/// Test-only: force [`enabled`] on (`Some(true)`) / off (`Some(false)`) for the
/// current thread, or clear the override (`None`).
#[cfg(test)]
pub(super) fn set_enabled_override(v: Option<bool>) {
    ENABLED_OVERRIDE.with(|c| c.set(v));
}

/// `IFC_LITE_VOID_UNION=0` disables the coaxial/overlap union pass (every
/// overlapping cluster falls to the sequential exact path). Default ON; read once.
pub(crate) fn enabled() -> bool {
    #[cfg(test)]
    {
        if let Some(v) = ENABLED_OVERRIDE.with(|c| c.get()) {
            return v;
        }
    }
    use std::sync::OnceLock;
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("IFC_LITE_VOID_UNION").as_deref() != Ok("0"))
}

/// An admitted overlapping-cluster candidate cutter.
struct UnionCand {
    /// Index into the caller's `all_openings` slice (for consumption marking).
    idx: usize,
    /// The raw (un-extended) opening cutter mesh.
    mesh: Mesh,
    /// Unit penetration axis (authored extrusion dir, or the mesh's thinnest axis).
    dir: Vector3<f64>,
    /// It stays as drawn.
    kept: bool,
    /// Extended-AABB (through-host + 1 mm pad) for the overlap graph.
    lo: [f64; 3],
    hi: [f64; 3],
}

enum ClusterCut {
    Applied,
    Refused,
    ExhaustedAtInteriorStep,
}

impl Execution {
    /// Cut every OVERLAPPING opening cluster in `all_openings` from `result` via
    /// the coaxial footprint-union (or the 3D `union_many` fallback), marking the
    /// consumed openings in `consumed` and setting `host_mutated` on any real cut.
    ///
    /// A cluster whose members are all pairwise disjoint (a size-1 overlap
    /// component) is left for the disjoint batching / sequential path — this pass
    /// only touches genuinely OVERLAPPING clusters. Any cluster that fails a guard
    /// or self-check is left fully unconsumed for the sequential exact path, so
    /// the emitted mesh is never worse than exact.
    ///
    /// `unsplit_triangles` is the host's count before `refine_dense_host`, which
    /// the first cut is judged by.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn coaxial_union_prepass(
        &self,
        result: &mut Mesh,
        all_openings: &[&CutterKind],
        settled: &[Settled],
        consumed: &mut [bool],
        host_mutated: &mut bool,
        unsplit_triangles: usize,
        clipper: &ClippingProcessor,
    ) {
        if !enabled() || all_openings.len() < 2 || budget::element_tripped() {
            return;
        }
        // 1 mm pad (BATCH_PAD) on both boxes: cutters up to 2 mm apart DO cluster,
        // so abutting openings reach the footprint union (#8190).
        const PAD: f64 = 1.0e-3;

        // Admit candidates with the same light guards the sequential loop applies
        // (valid mesh, overlaps the host, above the volume floor). The footprint /
        // watertight validation happens per cluster below.
        let host_bounds = result.bounds();
        let mut cands: Vec<UnionCand> = Vec::new();
        for (idx, opening) in all_openings.iter().enumerate() {
            if consumed[idx] {
                continue;
            }
            let Some((mesh, dir_hint)) = opening.cutter().mesh_cutter() else { continue };
            let settled = settled.get(idx).copied().unwrap_or_default();
            if admit_cutter(mesh, host_bounds, settled.floor(self.tessellation_quality)).is_err() {
                continue;
            }
            let dir = dir_hint
                .filter(|d| d.norm() > NORMALIZE_EPSILON)
                .map(|d| d.normalize())
                .unwrap_or_else(|| opening_mesh_thinnest_axis_dir(mesh).normalize());
            if !dir.iter().all(|c| c.is_finite()) || dir.norm() < 0.5 {
                continue;
            }
            // Extended-AABB for the overlap graph: pierce the host along `dir`
            // exactly as the cut will, so the cluster reflects the CUT footprints.
            let ext = GeometryRouter::extend_or_keep_opening_mesh(mesh, result, dir, settled.kept);
            let (elo, ehi) = ext.bounds();
            cands.push(UnionCand {
                idx,
                mesh: mesh.clone(),
                dir,
                kept: settled.kept,
                lo: [elo.x as f64 - PAD, elo.y as f64 - PAD, elo.z as f64 - PAD],
                hi: [ehi.x as f64 + PAD, ehi.y as f64 + PAD, ehi.z as f64 + PAD],
            });
        }
        if cands.len() < 2 {
            return;
        }

        // Union-find over the extended-AABB overlap graph (deterministic in
        // candidate/opening order).
        let mut parent: Vec<usize> = (0..cands.len()).collect();
        fn find(parent: &mut [usize], mut x: usize) -> usize {
            while parent[x] != x {
                parent[x] = parent[parent[x]];
                x = parent[x];
            }
            x
        }
        for a in 0..cands.len() {
            for b in (a + 1)..cands.len() {
                if aabb_overlap(&cands[a].lo, &cands[a].hi, &cands[b].lo, &cands[b].hi) {
                    let ra = find(&mut parent, a);
                    let rb = find(&mut parent, b);
                    if ra != rb {
                        parent[ra.max(rb)] = ra.min(rb);
                    }
                }
            }
        }
        // Group candidate indices by component root, preserving order.
        let mut components: Vec<(usize, Vec<usize>)> = Vec::new();
        for i in 0..cands.len() {
            let r = find(&mut parent, i);
            match components.iter_mut().find(|(root, _)| *root == r) {
                Some((_, v)) => v.push(i),
                None => components.push((r, vec![i])),
            }
        }

        // Defer ordinary refunds to the end of the pass (#14136). A spent
        // fusion with an interior step must stay spent: even an earlier
        // cluster's refund could restart successive cuts on a torn host.
        let mut refused = 0;
        for (_, members) in &components {
            if members.len() < 2 {
                continue; // disjoint singleton → disjoint batching / sequential
            }
            // Out of element budget every later attempt is refused, so none
            // starts. One boolean's own trip does not end the pass.
            if budget::element_tripped() {
                break;
            }
            let tri_before = if *host_mutated { result.triangle_count() } else { unsplit_triangles };
            let before = budget::element_count();
            match self.cut_overlapping_cluster(
                result,
                &cands,
                members,
                consumed,
                host_mutated,
                tri_before,
                clipper,
            ) {
                ClusterCut::Applied => {}
                ClusterCut::Refused => refused += budget::element_count() - before,
                ClusterCut::ExhaustedAtInteriorStep => return,
            }
        }
        budget::refund_element(refused);
    }

    /// Cut one OVERLAPPING cluster (≥ 2 members). Tries the coaxial footprint
    /// union first, then the 3D `union_many` fallback; on any failure leaves every
    /// member unconsumed for the sequential exact path.
    #[allow(clippy::too_many_arguments)]
    fn cut_overlapping_cluster(
        &self,
        result: &mut Mesh,
        cands: &[UnionCand],
        members: &[usize],
        consumed: &mut [bool],
        host_mutated: &mut bool,
        tri_before: usize,
        clipper: &ClippingProcessor,
    ) -> ClusterCut {
        // Coaxial? Every member's axis NEAR-EXACTLY parallel to the reference. The
        // footprint-union path reconstructs each cutter as a prism by projecting its
        // caps ONTO the plane ⟂ `ref_dir`; for a member whose own axis is tilted
        // from `ref_dir` that projection INFLATES the footprint (and stretches the
        // depth band), so the re-extruded prism is NOT geometrically equivalent to
        // the cutter and can OVER-CUT the host. The old 0.985 gate (~10°) was far too
        // loose for treating a projected-cap reconstruction as exact. Require near-
        // exact alignment (matching the #1806 oblique-opening rationale) so only
        // genuinely axis-aligned coaxial openings take the union path; anything more
        // tilted DEFERS to the overlap-safe 3D `union_many` below (which unions the
        // ACTUAL cutter solids — no projection — so it is exact for any tilt).
        const COAXIAL_DOT_MIN: f64 = 1.0 - 1.0e-6;
        let ref_dir = cands[members[0]].dir;
        let coaxial = members
            .iter()
            .all(|&m| cands[m].dir.dot(&ref_dir).abs() >= COAXIAL_DOT_MIN);

        if coaxial {
            if let Some((prisms, multi_slab, contributors, max_removed)) =
                self.build_coaxial_prisms(result, cands, members, &ref_dir)
            {
                if union3d::rolled_back(clipper, || self.subtract_prisms(result, &prisms, multi_slab, tri_before, max_removed, clipper)) {
                    // Consume ONLY cutters that fed an emitted slab prism; one whose
                    // band below the geometry epsilon spans no slab (removed nothing) and
                    // stays for the exact path rather than being silently dropped.
                    for &i in &contributors {
                        consumed[cands[members[i]].idx] = true;
                    }
                    *host_mutated = true;
                    return ClusterCut::Applied;
                }
                if multi_slab
                    && budget::element_tripped()
                    && prisms::has_interior_cap(
                        result,
                        contributors.iter().map(|&i| &cands[members[i]]),
                    )
                {
                    return ClusterCut::ExhaustedAtInteriorStep;
                }
            }
        }

        // Fallback: overlap-safe 3D union-then-subtract (a non-coaxial cluster, or
        // a coaxial one whose depth-sliced subtract failed a guard). Extend each
        // cutter through the host, union them in ONE N-ary arrangement, then
        // subtract the single union mesh. On failure the cluster is left unconsumed
        // for the sequential exact path.
        // No fuse starts out of element budget, or when aligning it costs too much.
        let tris = members.iter().map(|&m| cands[m].mesh.triangle_count()).sum();
        let cut = !budget::element_tripped()
            && !union3d::too_large_to_fuse(members.len(), tris)
            && union3d::subtract(result, cands, members, tri_before, clipper);
        if cut {
            for &m in members {
                consumed[cands[m].idx] = true;
            }
            *host_mutated = true;
            ClusterCut::Applied
        } else {
            ClusterCut::Refused
        }
    }

    /// Subtract the re-extruded prisms from `result`. Single-slab prisms are
    /// footprint-DISJOINT → ONE conforming N-ary `subtract_mesh_many`, trusted
    /// exactly as the disjoint batching trusts its own. Multi-slab prisms share
    /// coplanar boundary planes, so they are first FUSED with the exact
    /// `union_many` (which dissolves the seams into ONE watertight solid, gated by
    /// `mesh_is_closed_exact`) and subtracted as a single mesh. Returns `true`
    /// (updating `result`) only on a real, non-degenerate change WHOSE removed volume
    /// does not exceed `max_removed` (the over-cut guard); otherwise `false` (the
    /// caller falls back to the 3D union, then defers).
    fn subtract_prisms(
        &self,
        result: &mut Mesh,
        prisms: &[Mesh],
        multi_slab: bool,
        tri_before: usize,
        max_removed: f64,
        clipper: &ClippingProcessor,
    ) -> bool {
        let cutters: Vec<&Mesh> = prisms.iter().collect();
        let outcome = if !multi_slab {
            clipper.subtract_mesh_many(result, &cutters)
        } else {
            // Multi-slab: fuse the stacked prisms so their shared boundary
            // planes dissolve, then subtract the single closed solid.
            let union = ClippingProcessor::consolidate_coplanar(
                crate::kernel::mesh_bridge::union_many(&cutters),
            );
            if union.is_empty() || !mesh_is_closed_exact(&union) {
                return false;
            }
            clipper.subtract_mesh(result, &union)
        };
        // Nothing to keep is `false`: the caller falls back to the 3D union,
        // then defers.
        let Some(cut) = mesh_to_keep(outcome, result) else {
            return false;
        };
        accept_cut(result, cut, tri_before, max_removed)
    }
}

/// AABB overlap on all three axes (the batching's disjoint test negated).
#[inline]
fn aabb_overlap(alo: &[f64; 3], ahi: &[f64; 3], blo: &[f64; 3], bhi: &[f64; 3]) -> bool {
    !(ahi[0] < blo[0]
        || alo[0] > bhi[0]
        || ahi[1] < blo[1]
        || alo[1] > bhi[1]
        || ahi[2] < blo[2]
        || alo[2] > bhi[2])
}

#[cfg(test)]
#[path = "coaxial_union_tests.rs"]
mod tests;
