// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The driver: `Execution::try_prism_cut` admits, detects, extends and cuts
//! each merged opening in order, self-checks the result and returns the
//! residual context for the exact kernel.

use super::super::admission::{aabb_engulfs, min_opening_volume, ENGULF_TOLERANCE};
use super::super::{CutterKind, VoidContext};
use super::checks::{consolidated_change_is_measurable, result_volume_within_bounds};
use super::cut::cut_prism;
use super::detect::{opening_aabb_obb, try_merge_prisms};
use super::extension::{extend_prism_caps, extend_profile_edges};
use super::frame::{obb_overlaps, PrismFrame};
use super::kit::{dot, V3};
use super::opening_prism::prepare_prism;
use super::ptri::{mesh_from_ptris, ptris_from_mesh, PTri};
use super::{defer, finish, finish_cut_verdict, reconsolidate, record_cut, tjunction_close};
use crate::math::aabb::Aabb3;
use crate::mesh::Mesh;
use crate::mesh_check::closed_enough_to_emit;
use crate::program::openings::execute::Execution;

// ─────────────────────────────── the driver ─────────────────────────────────

struct Candidate {
    pf: PrismFrame,
    ops: Vec<usize>, // indices into ctx.merged_openings
}

struct CutPlan {
    cands: Vec<Candidate>,
    vetoed: Vec<bool>,
    residual_idx: Vec<usize>,
}

// Extract a prism per opening, then MERGE prisms whose union is one
// prism (the wall-leaf half-void pattern: two abutting halves of one
// window — cutting the union in one pass sidesteps their coplanar
// interface). Openings without a prism become AABB "blockers".
fn plan_cuts(mesh: &Mesh, ctx: &VoidContext) -> CutPlan {
    let mut cands: Vec<Candidate> = Vec::new();
    let mut blockers: Vec<([V3; 3], V3, V3)> = Vec::new();
    let mut residual_idx: Vec<usize> = Vec::new();
    for (i, op) in ctx.merged_openings.iter().enumerate() {
        match prepare_prism(op, mesh) {
            Some(pf) => cands.push(Candidate { pf, ops: vec![i] }),
            None => {
                defer(2);
                residual_idx.push(i);
                if let Some(blk) = opening_aabb_obb(op, mesh.origin) {
                    blockers.push(blk);
                }
            }
        }
    }
    // Profile-equality fusion must weld on NUMERICAL coincidence, not a 2 mm
    // geometric slack: at 2 mm two genuinely distinct leaf profiles could be
    // declared equal and fused, silently collapsing a real slab boundary. Use
    // the same 8·SNAP_GRID weld the depth-concatenation gate already uses.
    const PROFILE_FUSE_TOL: f64 = 8.0 * crate::kernel::mesh_bridge::SNAP_GRID;
    loop {
        let mut merged_pair: Option<(usize, usize, PrismFrame)> = None;
        'search: for i in 0..cands.len() {
            for j in (i + 1)..cands.len() {
                if let Some(m) = try_merge_prisms(&cands[i].pf, &cands[j].pf, PROFILE_FUSE_TOL) {
                    merged_pair = Some((i, j, m));
                    break 'search;
                }
            }
        }
        let Some((i, j, m)) = merged_pair else { break };
        let mut absorbed = cands.remove(j);
        cands[i].pf = m;
        cands[i].ops.append(&mut absorbed.ops);
    }
    // Overlap vetoes, decided BEFORE any cut so an abutting-but-unmergeable
    // pair is never half-cut (cutting one against the other's flush caps —
    // here or in the residual exact pass — is the coplanar minefield the
    // exact kernel owns). 1 mm margin, matching the batch pad.
    let mut vetoed = vec![false; cands.len()];
    for i in 0..cands.len() {
        let obb_i = cands[i].pf.obb();
        for (j, cj) in cands.iter().enumerate().skip(i + 1) {
            if obb_overlaps(&obb_i, &cj.pf.obb(), 1.0e-3) {
                vetoed[i] = true;
                vetoed[j] = true;
            }
        }
        if blockers.iter().any(|b| obb_overlaps(&obb_i, b, 1.0e-3)) {
            vetoed[i] = true;
        }
    }
    CutPlan { cands, vetoed, residual_idx }
}

/// Bounds of the extended cutter in the host frame. Only rim slivers
/// inside this box trigger the rebuild. Keep the same pad as the veto.
fn refinement_region(pf: &PrismFrame) -> (V3, V3) {
    const REFINE_REGION_PAD: f64 = 1.0e-3;
    // Committed-cutter AABB (extended pf): lift the
    // 4 profile-bb corners at both depth planes.
    let mut bounds = Aabb3::EMPTY;
    for &uu in &[pf.bb.0[0], pf.bb.1[0]] {
        for &vv in &[pf.bb.0[1], pf.bb.1[1]] {
            for &w in &[pf.d0(), pf.d1()] {
                bounds.extend(pf.lift(uu, vv, w));
            }
        }
    }
    let (lo, hi) = (bounds.min, bounds.max);
    (lo.map(|x| x - REFINE_REGION_PAD), hi.map(|x| x + REFINE_REGION_PAD))
}

impl Execution {
    /// Cut the merged openings out of `mesh` face by face ([`super::solid`]).
    ///
    /// Openings this cannot take come back as a residual context for the exact
    /// kernel, which the caller runs on the result. `None`: nothing was cut
    /// here and the kernel gets the untouched host with every opening.
    pub(in crate::router::voids) fn try_prism_cut(
        &self,
        mesh: &Mesh,
        ctx: &VoidContext,
    ) -> Option<(Mesh, Option<VoidContext>)> {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.prism_attempts = c.prism_attempts.saturating_add(1));
        if ctx.merged_openings.is_empty() || mesh.is_empty() || mesh.indices.len() < 12 {
            return None;
        }
        let min_volume = min_opening_volume(self.tessellation_quality);
        let outcome = super::solid::run::cut(mesh, ctx, min_volume)?;
        if !consolidated_change_is_measurable(mesh, &outcome.mesh) {
            defer(4);
            return None;
        }
        if !result_volume_within_bounds(mesh, &outcome.mesh, outcome.cutter_volume) {
            defer(8);
            return None;
        }
        record_cut(ctx.merged_openings.len() - outcome.left.len(), outcome.left.len());
        let residual: Vec<CutterKind> =
            outcome.left.iter().map(|&i| ctx.merged_openings[i].clone()).collect();
        let residual = (!residual.is_empty()).then(|| VoidContext {
            openings: residual.clone(),
            merged_openings: residual,
            param: None,
            bool2d: None,
        });
        Some((outcome.mesh, residual))
    }

    /// Try the analytic prism subtraction on `mesh`.
    ///
    /// Iterates the merged openings in order; each opening whose cutter is a
    /// clean prism AND whose cut passes every self-check is subtracted
    /// analytically; every other opening lands in the returned residual
    /// context (cut by the exact kernel on the analytic result — the caller
    /// recurses through [`Execution::apply_void_context`], mirroring the
    /// 2D path's residual composition). `None` ⇒ no opening was cut and the
    /// caller must run the FULL original context through the exact kernel.
    #[allow(dead_code)] // the route being replaced, kept until its hosts are counted
    fn triangle_prism_cut(
        &self,
        mesh: &Mesh,
        ctx: &VoidContext,
    ) -> Option<(Mesh, Option<VoidContext>)> {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.prism_attempts = c.prism_attempts.saturating_add(1));
        if ctx.merged_openings.is_empty() || mesh.is_empty() || mesh.indices.len() < 12 {
            return None;
        }
        // Promote to the f64 triangle list FIRST: `ptris_from_mesh` bounds-checks
        // every index, whereas the closure audits index `mesh.positions` straight
        // from `mesh.indices`. Auditing first would PANIC (abort under
        // panic=abort) on a malformed host index instead of recording
        // `host_promote_fail` and deferring. Post-promotion all indices are valid.
        let Some(mut tris) = ptris_from_mesh(mesh) else {
            defer(1);
            return None;
        };
        // The volume identity, the parity classification, and the closed
        // self-check are only meaningful on a host that arrives as a
        // consistently-wound closed solid (hairline subdivision mismatches
        // tolerated — tessellated hosts routinely carry them).
        if !closed_enough_to_emit(mesh) {
            defer(0);
            return None;
        }
        let min_vol = min_opening_volume(self.tessellation_quality);

        let CutPlan { cands, vetoed, mut residual_idx } = plan_cuts(mesh, ctx);

        // ── Sequential analytic cuts ────────────────────────────────────────
        let mut single_prism = None;
        let mut committed_ops = 0usize;
        let mut committed_cutter_volume = 0.0;
        let mut refine_boxes: Vec<([f64; 3], [f64; 3])> = Vec::new();
        for (cand, veto) in cands.iter().zip(&vetoed) {
            crate::progress::tick();
            let mut ok = false;
            if *veto {
                defer(6);
            } else if cand.pf.volume() < min_vol {
                // Tiny cutters keep the exact path's (identical) skip
                // semantics.
                defer(3);
            } else {
                let mut pf = cand.pf.clone();
                if super::paired_cap::has_oblique_paired_cap(&pf, &tris) {
                    residual_idx.extend(cand.ops.iter().copied());
                    continue;
                }
                // Host projection intervals on the prism axes: no-overlap ⇒
                // silent no-op (the exact path owns that diagnostic); engulf ⇒
                // the exact path owns the redundant-void machinery (#964,
                // #635).
                let axes = [pf.u, pf.v, pf.d];
                let bounds = Aabb3::from_points(
                    tris.iter()
                        .flat_map(|t| t.p.iter())
                        .map(|p| std::array::from_fn(|k| dot(*p, axes[k]))),
                );
                let (hlo, hhi) = (bounds.min, bounds.max);
                let plo = [pf.bb.0[0], pf.bb.0[1], pf.d0()];
                let phi = [pf.bb.1[0], pf.bb.1[1], pf.d1()];
                let overlap = (0..3).all(|k| phi[k] > hlo[k] && plo[k] < hhi[k]);
                if !overlap {
                    defer(4);
                } else {
                    let aabbs: Vec<(V3, V3)> = tris.iter().map(PTri::aabb).collect();
                    let existing_floors = extend_prism_caps(&mut pf, &tris, &aabbs);
                    extend_profile_edges(&mut pf, &tris, &aabbs);
                    let plo = [pf.bb.0[0], pf.bb.0[1], pf.d0()];
                    let phi = [pf.bb.1[0], pf.bb.1[1], pf.d1()];
                    let engulfs = aabb_engulfs(plo, phi, hlo, hhi, ENGULF_TOLERANCE);
                    if engulfs {
                        defer(5);
                    } else {
                        match cut_prism(&tris, &pf, existing_floors) {
                            Ok(outcome) => {
                                committed_cutter_volume += pf.volume();
                                tris = outcome;
                                committed_ops += cand.ops.len();
                                ok = true;
                                refine_boxes.push(refinement_region(&pf));
                                if cands.len() == 1 && residual_idx.is_empty() && existing_floors == [None; 2] {
                                    single_prism = Some(pf);
                                }
                            }
                            Err(reason) => defer(reason),
                        }
                    }
                }
            }
            if !ok {
                residual_idx.extend(cand.ops.iter().copied());
            }
        }
        if committed_ops == 0 {
            return None;
        }

        let (mut out, unresolved) = finish_prism(mesh, &tris, &refine_boxes, residual_idx.is_empty())
            .inspect_err(|&reason| defer(reason)).ok()?;
        if unresolved {
            if let Some(recut) = single_prism.and_then(|pf| {
                super::interface_patch::recut(mesh, &out, &pf, &refine_boxes)
            }) {
                out = recut;
            }
        }

        // Residual openings in their original classification order.
        residual_idx.sort_unstable();
        let residual: Vec<CutterKind> = residual_idx
            .iter()
            .map(|&i| ctx.merged_openings[i].clone())
            .collect();

        if !result_volume_within_bounds(mesh, &out, committed_cutter_volume) {
            defer(8);
            return None;
        }
        record_cut(committed_ops, residual.len());

        let residual_ctx = if residual.is_empty() {
            None
        } else {
            Some(VoidContext {
                openings: residual.clone(),
                merged_openings: residual,
                param: None,
                bool2d: None,
            })
        };
        Some((out, residual_ctx))
    }
}

pub(super) fn finish_prism(
    mesh: &Mesh,
    tris: &[PTri],
    refine_boxes: &[(V3, V3)],
    final_cut: bool,
) -> Result<(Mesh, bool), usize> {
    let mut out = mesh_from_ptris(tris, mesh);
    // Merge the per-triangle CDT fragments and cap scaffolding with the
    // same coplanar consolidation the exact kernel and rect/param fast
    // paths apply (i_overlay union per plane bucket + CDT re-triangulation,
    // watertight-preserving), collapsing each planar face back to a few
    // large triangles — 2-3x fewer output triangles on the advanced_model
    // walls, matching the exact kernel's tessellation density.
    let (consolidated, consolidated_closure) =
        reconsolidate::consolidate(out, mesh, || mesh_from_ptris(tris, mesh));
    let boundary = consolidated.boundary;
    out = consolidated.mesh;
    if consolidated_closure.closed_enough_to_emit()
        && !consolidated_change_is_measurable(mesh, &out)
    {
        return Err(4);
    }
    // Canonicalize rim vertices after the final cut. When a residual
    // cutter remains, the exact path canonicalizes its own output.
    if final_cut && consolidated_closure.is_directed_closed() {
        out = super::rim_refine::canonicalize_rim_vertices(out, refine_boxes, boundary);
    }
    // The finalizer cleans before the ulp weld so discarded slivers cannot
    // choose a surviving seam coordinate, then audits the exact mesh it
    // returns. A closed pre-clean result remains the compatibility fallback.
    let Some((finished, directed)) = finish_cut_verdict(out, mesh, boundary) else {
        return Err(9);
    };
    out = finished;
    let mut unresolved = false;
    if !directed && (mesh.origin != [0.0; 3] || boundary == crate::csg::ConsolidationBoundary::Established) {
        let closed = tjunction_close::close_seams(&out, mesh);
        unresolved = closed.is_none();
        out = finish::adopt_seam_closure(out, closed, boundary);
    }
    Ok((out, unresolved))
}
