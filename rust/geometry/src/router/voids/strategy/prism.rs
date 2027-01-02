// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Prism (stage A, after Bool2d): each opening whose cutter is a genuine
//! stepped-extrusion prism is subtracted from the host MESH analytically.

use super::super::prism_cut::{
    self, commit_telemetry, folded_edge_count, open_edge_count, prefer_base_after_residual,
    PassResult, PrismCut,
};
use super::super::world_host_bounds;
use super::{Cut, VoidContext};
use crate::program::openings::execute::Execution;
use crate::telemetry_transaction::capture;
use crate::Mesh;

/// Flag-gated. Plain boxes AND rebated masonry windows; host-shape-agnostic,
/// so it fires on the faceted-BREP / clipped / multi-item hosts the parametric
/// and 2D stages cannot serve. Tried after them so their proven outputs stay
/// byte-identical; ORIGIN-AWARE (the cut runs in the host's own local frame,
/// cutters relativized in f64, `origin` re-stamped). Ineligible openings come
/// back as a residual context, cut by the caller's recursion on the analytic
/// result — the same composition contract as the 2D path (which also routes
/// ITS residual through this path on recursion, so a 2D host's perpendicular
/// sleeves take the prism cut too). Any miss falls through with the FULL
/// opening set unchanged.
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext, element_id: u32) -> Option<Cut> {
    try_cut_inner(execution, host, ctx, element_id, false)
}

/// Same as [`try_cut`], but accepts only a complete prism-only cut (`residual: None`).
/// Stops after planning when the plan leaves an opening out, and refuses
/// [`PrismCut::GuardedPartial`] before [`finish_guarded_partial`] can invoke
/// downstream stages or the exact boolean kernel (#13918).
pub(super) fn try_cut_prism_only(
    execution: &Execution,
    host: &Mesh,
    ctx: &VoidContext,
    element_id: u32,
) -> Option<Mesh> {
    match try_cut_inner(execution, host, ctx, element_id, true)? {
        Cut::Whole { mesh, residual: None } => Some(mesh),
        _ => None,
    }
}

fn try_cut_inner(
    execution: &Execution,
    host: &Mesh,
    ctx: &VoidContext,
    element_id: u32,
    complete_only: bool,
) -> Option<Cut> {
    if !prism_cut::enabled() {
        return None;
    }
    // World bounds + triangle count captured BEFORE the cut so the
    // per-host diagnostic matches what the exact/rect paths record.
    let prism_bounds = world_host_bounds(host);
    let prism_tris_before = host.triangle_count();
    if let Some(mesh) = super::inner::shared_cavity(execution, host, ctx) {
        execution.record_host_cut_effect(
            element_id, prism_tris_before, mesh.triangle_count(), ctx.rect_opening_count(), prism_bounds,
        );
        return Some(Cut::Whole { mesh, residual: None });
    }
    // Round through openings first, all at once: one at a time they cost the
    // prism cut quadratic time, or are too fine for it (#16016).
    let floor = super::super::admission::min_opening_volume(execution.tessellation_quality);
    let cut = prism_cut::tunnel::try_cut(host, ctx, floor)
        .map(|(mesh, residual)| PrismCut::Direct(mesh, residual))
        .or_else(|| execution.try_prism_cut_guarded(host, ctx, complete_only))?;
    match cut {
        PrismCut::Direct(mut mesh, residual) => {
            if residual.is_none() {
                if super::super::flat_contact::split_recess(host, ctx) {
                    if let Some(repaired) = PrismCut::repair_interface(execution, host, &mesh, ctx) {
                        mesh = repaired;
                    }
                }
                // Same per-host cut-effect snapshot the exact path records, so
                // prism-cut hosts aren't missing from the diagnostics. With a
                // residual, the recursive exact pass records the (final) one itself.
                execution.record_host_cut_effect(
                    element_id,
                    prism_tris_before,
                    mesh.triangle_count(),
                    ctx.rect_opening_count(),
                    prism_bounds,
                );
            }
            Some(Cut::Whole { mesh, residual })
        }
        PrismCut::GuardedPartial { ext, base } => {
            if complete_only {
                return None;
            }
            Some(Cut::Whole {
                mesh: finish_guarded_partial(
                    execution,
                    host,
                    ctx,
                    element_id,
                    prism_tris_before,
                    prism_bounds,
                    ext,
                    base,
                ),
                residual: None,
            })
        }
    }
}

/// Complete an extended prism cut that left residual openings, checking the
/// post-residual mesh so downstream consolidation cannot introduce new open or
/// folded edges relative to the unmodified base route.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn finish_guarded_partial(
    execution: &Execution,
    host: &Mesh,
    ctx: &VoidContext,
    element_id: u32,
    prism_tris_before: usize,
    prism_bounds: ((f32, f32, f32), (f32, f32, f32)),
    mut ext: PassResult,
    mut base: PassResult,
) -> Mesh {
    let Some((ext_mesh, Some(ext_rest))) = ext.outcome.take() else {
        commit_telemetry(&ext);
        return execution.cut_in_host_frame(host.clone(), ctx, element_id);
    };
    let before = execution.mark();
    let (ext_final, ext_rest_tel) =
        capture(|| execution.run_stages(&super::RESIDUAL_STAGES, ext_mesh, &ext_rest, element_id));
    let ext_gave_up = execution.gave_up_since(before);
    let host_open = open_edge_count(host);
    let ext_open = open_edge_count(&ext_final);
    let host_folded = folded_edge_count(host);
    let ext_folded = folded_edge_count(&ext_final);
    if !ext_gave_up && ext_open <= host_open && (host_folded > 0 || ext_folded == 0) {
        commit_telemetry(&ext);
        ext_rest_tel.commit();
        return ext_final;
    }

    let trial = Execution::new(execution.tessellation_quality);
    let (base_final, base_tel) = match base.outcome.take() {
        // Already computed with no residual boolean work: evaluate directly so an
        // exhausted second-try allowance cannot drop a zero-cost base mesh.
        Some((base_mesh, None)) => capture(|| {
            commit_telemetry(&base);
            trial.record_host_cut_effect(
                element_id,
                prism_tris_before,
                base_mesh.triangle_count(),
                ctx.rect_opening_count(),
                prism_bounds,
            );
            base_mesh
        }),
        base_work => {
            let residual_pass = base_work.and_then(|(mesh, rest)| rest.map(|r| (mesh, r)));
            // The base fallback is a second full void pass after the extended pass failed
            // post-residual validation: give it the bounded second-try allowance so a
            // discarded extended pass cannot starve it (#14136).
            let Some(result) = crate::kernel::budget::second_try(0, || {
                Some(capture(|| {
                    commit_telemetry(&base);
                    match residual_pass {
                        Some((base_mesh, base_rest)) => {
                            trial.run_stages(&super::RESIDUAL_STAGES, base_mesh, &base_rest, element_id)
                        }
                        None => trial.cut_in_host_frame(host.clone(), ctx, element_id),
                    }
                }))
            }) else {
                commit_telemetry(&ext);
                ext_rest_tel.commit();
                return ext_final;
            };
            result
        }
    };
    let base_open = open_edge_count(&base_final);
    let base_folded = folded_edge_count(&base_final);
    if prefer_base_after_residual(
        host_folded,
        ext_open,
        ext_folded,
        ext_gave_up,
        base_open,
        base_folded,
        trial.gave_up_since(0),
        !base_final.is_empty(),
    ) {
        drop(execution.split_off(before));
        execution.accept(trial);
        base_tel.commit();
        return base_final;
    }

    commit_telemetry(&ext);
    ext_rest_tel.commit();
    ext_final
}

#[cfg(test)]
#[path = "prism_tests.rs"]
mod tests;
