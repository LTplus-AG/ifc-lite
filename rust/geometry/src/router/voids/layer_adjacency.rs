// SPDX-License-Identifier: MPL-2.0
//! Geometric and topological proof of ordered face-to-face layer adjacency
//! right at each opening cavity (#15940).
//!
//! Part counts, merged frame counts, styled item IDs, and material metadata
//! do not prove that two parts of a product form adjacent layers at an opening.
//! This module proves per-part eligibility purely from the uncut host parts and
//! the product's classified opening cavities in their shared cut frame, bound
//! to the exact world-space unit stacking axis:
//!
//! 1. Restrict each candidate closed solid to a tight 2D collar `W` around the
//!    opening footprint in the opening's own right-handed `(u, v, d)` basis
//!    (folding each part's `Mesh::origin` in `f64`). Compact to active slices
//!    inside `W` and fail closed on slice, pair, or polygon budget exhaustion.
//! 2. Reject any pair of active slices whose depth interiors and 2D projections
//!    overlap inside `W` (interpenetrating / doubled solids).
//! 3. Add a directed adjacency edge `A -> B` iff `A` and `B` have strictly
//!    ordered local depth intervals meeting face-to-face (`|d_hi - d_lo| <= tol`)
//!    with positive 2D overlap area between opposing cap patches whose own
//!    depths coincide within `tol` on the overlapping patches themselves.
//! 4. Accept a part at opening `O` iff its connected component forms a strictly
//!    ordered chain of at least two adjacent layers (`L_0 -> ... -> L_{m-1}`)
//!    whose combined depth interval engages `O`.
//! 5. Record each proven unit axis on a part iff it has at least one relevant
//!    opening and is proven ordered-layer-adjacent at every opening relevant to
//!    it along that exact axis.

mod axes;
mod contact;

pub(crate) use axes::{LayerFrameGuard, ProvenAxes};

use super::VoidContext;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh_check::{signed_volume, ClosureVerdict};
use crate::Mesh;
use axes::{contact_tol_for, extract_opening_cavity_sets, OpeningCavity};
use contact::{
    extract_part_slice, mesh_ranges_in_basis, polygons_overlap_exceeds, shared_interface_meets,
    small_sort, PartSlice,
};

const COS_ALIGN: f64 = 0.999;
const EPS_AREA: f64 = 1.0e-12;
const MAX_COLLAR_M: f64 = 0.02;
const BASE_CONTACT_TOL_M: f64 = 5.0e-4;
const MAX_CONTACT_TOL_M: f64 = 2.0e-3;
const BASE_MIN_CONTACT_AREA_M2: f64 = 1.0e-4;
const MAX_ACTIVE_SLICES_PER_OPENING: usize = 64;
const MAX_SLICE_PAIR_CHECKS: usize = 512;

#[derive(Clone, Copy)]
struct PartSummary {
    valid: bool,
    sign: f64,
}

/// Prove, per original uncut host part, the exact world-space unit stacking
/// axes along which it belongs to an ordered face-to-face adjacent layer stack
/// right at every opening relevant to it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn prove_ordered_layer_parts(parts: &[&Mesh], ctx: &VoidContext) -> Vec<ProvenAxes> {
    let n = parts.len();
    if n < 2 || ctx.merged_openings.is_empty() {
        return vec![ProvenAxes::default(); n];
    }
    let Some(candidate_sets) = extract_opening_cavity_sets(&ctx.merged_openings) else {
        return vec![ProvenAxes::default(); n];
    };
    let mut summaries: Vec<Option<PartSummary>> = vec![None; n];
    let mut result = vec![ProvenAxes::default(); n];
    for (axis, cavities) in &candidate_sets {
        let eligible = evaluate_cavity_set(parts, &mut summaries, cavities);
        for (slot, ok) in result.iter_mut().zip(eligible) {
            if ok {
                slot.push(*axis);
            }
        }
    }
    result
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn evaluate_cavity_set(
    parts: &[&Mesh],
    summaries: &mut [Option<PartSummary>],
    cavities: &[OpeningCavity],
) -> Vec<bool> {
    let n = parts.len();
    let mut has_relevant = vec![false; n];
    let mut all_proven = vec![true; n];
    for cavity in cavities {
        let contact_tol = contact_tol_for(cavity);
        let (u_span, v_span) = (cavity.u_range.1 - cavity.u_range.0, cavity.v_range.1 - cavity.v_range.0);
        let collar = MAX_COLLAR_M.min(0.25 * u_span.min(v_span)).max(2.0 * SNAP_GRID);
        let w_u = (cavity.u_range.0 - collar, cavity.u_range.1 + collar);
        let w_v = (cavity.v_range.0 - collar, cavity.v_range.1 + collar);
        let collar_area = (u_span + 2.0 * collar) * (v_span + 2.0 * collar) - u_span * v_span;
        let min_area = BASE_MIN_CONTACT_AREA_M2.min(0.05 * collar_area).max(1.0e-8);

        let mut relevant_indices = Vec::new();
        let mut active: Vec<(usize, PartSlice)> = Vec::new();
        let mut budget_exhausted = false;

        for (idx, mesh) in parts.iter().enumerate() {
            let ((u_lo, u_hi), (v_lo, v_hi), (d_lo, d_hi)) =
                mesh_ranges_in_basis(mesh, cavity.u, cavity.v, cavity.d);
            let in_collar = u_hi >= w_u.0 && u_lo <= w_u.1 && v_hi >= w_v.0 && v_lo <= w_v.1;
            // Strict interior overlap in (u, v) excludes exterior end-kissing
            // reveals (e.g. rvt01 #6367/#6373) while permitting flush depth contact.
            let is_relevant = u_hi > cavity.u_range.0 + contact_tol
                && u_lo < cavity.u_range.1 - contact_tol
                && v_hi > cavity.v_range.0 + contact_tol
                && v_lo < cavity.v_range.1 - contact_tol
                && d_hi >= cavity.d_range.0 - contact_tol
                && d_lo <= cavity.d_range.1 + contact_tol;
            if !in_collar && !is_relevant {
                continue;
            }
            let sum = *summaries[idx].get_or_insert_with(|| summarize_part(mesh));
            if !sum.valid {
                continue;
            }
            if is_relevant {
                relevant_indices.push(idx);
            }
            if in_collar && !budget_exhausted {
                if active.len() >= MAX_ACTIVE_SLICES_PER_OPENING {
                    budget_exhausted = true;
                    continue;
                }
                match extract_part_slice(mesh, sum.sign, cavity, w_u, w_v, contact_tol) {
                    Ok(Some(slice)) => active.push((idx, slice)),
                    Ok(None) => {}
                    Err(_) => budget_exhausted = true,
                }
            }
        }

        if relevant_indices.is_empty() {
            continue;
        }
        let proven_ids = if budget_exhausted || active.len() < 2 {
            Vec::new()
        } else {
            prove_active_slices(&mut active, cavity, contact_tol, min_area)
        };
        for idx in relevant_indices {
            has_relevant[idx] = true;
            all_proven[idx] &= proven_ids.contains(&idx);
        }
    }
    for (h, a) in has_relevant.iter_mut().zip(all_proven) {
        *h &= a;
    }
    has_relevant
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn summarize_part(mesh: &Mesh) -> PartSummary {
    let vcount = mesh.vertex_count();
    let basic_ok = !mesh.indices.is_empty()
        && mesh.indices.len().is_multiple_of(3)
        && mesh.origin.iter().all(|x| x.is_finite())
        && mesh.positions.iter().all(|x| x.is_finite())
        && mesh.indices.iter().all(|&idx| (idx as usize) < vcount);
    if !basic_ok {
        return PartSummary { valid: false, sign: 1.0 };
    }
    let vol = signed_volume(mesh);
    if !vol.is_finite() || vol.abs() <= EPS_AREA || !ClosureVerdict::for_mesh(mesh).is_directed_closed() {
        return PartSummary { valid: false, sign: 1.0 };
    }
    PartSummary { valid: true, sign: if vol < 0.0 { -1.0 } else { 1.0 } }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn prove_active_slices(
    active: &mut [(usize, PartSlice)],
    c: &OpeningCavity,
    contact_tol: f64,
    min_area: f64,
) -> Vec<usize> {
    let k = active.len();
    small_sort(active, active_slice_lt);

    let mut slice_pair_budget = MAX_SLICE_PAIR_CHECKS;
    let mut conflicting = vec![false; k];
    for i in 0..k {
        let si = &active[i].1;
        for (j, (_, sj)) in active.iter().enumerate().skip(i + 1) {
            if sj.d_lo + contact_tol >= si.d_hi {
                break;
            }
            if slice_pair_budget == 0 {
                return Vec::new();
            }
            slice_pair_budget -= 1;
            if polygons_overlap_exceeds(&si.any_2d, &sj.any_2d, min_area).unwrap_or(true) {
                conflicting[i] = true;
                conflicting[j] = true;
            }
        }
    }

    let mut fwd: Vec<Vec<usize>> = vec![Vec::new(); k];
    let mut rev: Vec<Vec<usize>> = vec![Vec::new(); k];
    for i in 0..k {
        if conflicting[i] {
            continue;
        }
        let si = &active[i].1;
        for (j, (_, sj)) in active.iter().enumerate().skip(i + 1) {
            if sj.d_lo > si.d_hi + contact_tol {
                break;
            }
            if conflicting[j] || (si.d_hi - sj.d_lo).abs() > contact_tol {
                continue;
            }
            if slice_pair_budget == 0 {
                return Vec::new();
            }
            slice_pair_budget -= 1;
            if shared_interface_meets(si, sj, contact_tol, min_area) {
                fwd[i].push(j);
                rev[j].push(i);
            }
        }
    }

    let mut visited = vec![false; k];
    let mut proven_ids = Vec::new();
    for start in 0..k {
        if visited[start] || conflicting[start] {
            continue;
        }
        let mut comp = Vec::new();
        let mut stack = vec![start];
        visited[start] = true;
        while let Some(u_idx) = stack.pop() {
            comp.push(u_idx);
            for &v_idx in fwd[u_idx].iter().chain(&rev[u_idx]) {
                if !visited[v_idx] {
                    visited[v_idx] = true;
                    stack.push(v_idx);
                }
            }
        }
        if comp.len() < 2 {
            continue;
        }
        small_sort(&mut comp, usize_lt);
        if !comp.windows(2).all(|w| fwd[w[0]].contains(&w[1])) {
            continue;
        }
        let stack_lo = active[comp[0]].1.d_lo;
        let stack_hi = active[comp[comp.len() - 1]].1.d_hi;
        if stack_lo <= c.d_range.1 + contact_tol && stack_hi >= c.d_range.0 - contact_tol {
            for idx in comp {
                proven_ids.push(active[idx].0);
            }
        }
    }
    proven_ids
}

fn active_slice_lt(a: &(usize, PartSlice), b: &(usize, PartSlice)) -> bool {
    a.1.d_lo.total_cmp(&b.1.d_lo).then_with(|| a.0.cmp(&b.0)).is_lt()
}

fn usize_lt(a: &usize, b: &usize) -> bool {
    a < b
}

#[cfg(test)]
#[path = "layer_adjacency_tests.rs"]
mod tests;
