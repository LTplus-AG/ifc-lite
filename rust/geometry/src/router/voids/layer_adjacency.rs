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
use axes::{contact_tol_for, extract_candidate_axes, fill_opening_cavities, OpeningCavity};
use contact::{
    extract_part_slice, mesh_ranges_in_basis, polygons_overlap_exceeds, shared_interface_meets,
    PartSlice,
};

const COS_ALIGN: f64 = 0.999;
const EPS_AREA: f64 = 1.0e-12;
const MAX_COLLAR_M: f64 = 0.02;
const BASE_CONTACT_TOL_M: f64 = 5.0e-4;
const MAX_CONTACT_TOL_M: f64 = 2.0e-3;
const BASE_MIN_CONTACT_AREA_M2: f64 = 1.0e-4;
const MAX_ACTIVE_SLICES_PER_OPENING: usize = 64;
const MAX_SLICE_PAIR_CHECKS: usize = 512;

// Compact `u8` part summary state (`Vec<u8>` avoids monomorphizing `Vec<Option<PartSummary>>`).
const PART_UNKNOWN: u8 = 0;
const PART_INVALID: u8 = 1;
const PART_POS_SIGN: u8 = 2;
const PART_NEG_SIGN: u8 = 3;

/// Prove, per original uncut host part, the exact world-space unit stacking
/// axes along which it belongs to an ordered face-to-face adjacent layer stack
/// right at every opening relevant to it.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(crate) fn prove_ordered_layer_parts(parts: &[&Mesh], ctx: &VoidContext) -> Vec<ProvenAxes> {
    let n = parts.len();
    let mut result = vec![ProvenAxes::default(); n];
    if n < 2 || ctx.merged_openings.is_empty() {
        return result;
    }
    let (candidate_axes, axis_count) = extract_candidate_axes(&ctx.merged_openings);
    if axis_count == 0 {
        return result;
    }
    let mut summaries = vec![PART_UNKNOWN; n];
    let mut cavities = Vec::with_capacity(ctx.merged_openings.len());
    let mut state = vec![0u8; n];
    for &axis in &candidate_axes[..axis_count] {
        if fill_opening_cavities(&ctx.merged_openings, axis, &mut cavities) {
            evaluate_cavity_set(parts, &mut summaries, &cavities, axis, &mut state, &mut result);
        }
    }
    result
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn evaluate_cavity_set(
    parts: &[&Mesh],
    summaries: &mut [u8],
    cavities: &[OpeningCavity],
    axis: crate::Vector3<f64>,
    state: &mut [u8],
    result: &mut [ProvenAxes],
) {
    // Bit 0: has_relevant, Bit 1: still_proven (starts 1), Bit 2: proven_here (scratch).
    state.fill(2);
    let mut relevant_indices = Vec::new();
    let mut active: Vec<(usize, PartSlice)> = Vec::new();
    for cavity in cavities {
        let contact_tol = contact_tol_for(cavity);
        let (u_span, v_span) = (cavity.u_range.1 - cavity.u_range.0, cavity.v_range.1 - cavity.v_range.0);
        let collar = MAX_COLLAR_M.min(0.25 * u_span.min(v_span)).max(2.0 * SNAP_GRID);
        let w_u = (cavity.u_range.0 - collar, cavity.u_range.1 + collar);
        let w_v = (cavity.v_range.0 - collar, cavity.v_range.1 + collar);
        let collar_area = (u_span + 2.0 * collar) * (v_span + 2.0 * collar) - u_span * v_span;
        let min_area = BASE_MIN_CONTACT_AREA_M2.min(0.05 * collar_area).max(1.0e-8);

        relevant_indices.clear();
        active.clear();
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
            let sum = if summaries[idx] == PART_UNKNOWN {
                let s = summarize_part(mesh);
                summaries[idx] = s;
                s
            } else {
                summaries[idx]
            };
            if sum == PART_INVALID {
                continue;
            }
            let sign = if sum == PART_NEG_SIGN { -1.0 } else { 1.0 };
            if is_relevant {
                relevant_indices.push(idx);
            }
            if in_collar && !budget_exhausted {
                if active.len() >= MAX_ACTIVE_SLICES_PER_OPENING {
                    budget_exhausted = true;
                    continue;
                }
                match extract_part_slice(mesh, sign, cavity, w_u, w_v, contact_tol) {
                    Ok(Some(slice)) => active.push((idx, slice)),
                    Ok(None) => {}
                    Err(_) => budget_exhausted = true,
                }
            }
        }

        if relevant_indices.is_empty() {
            continue;
        }
        let proven_mask = if budget_exhausted || active.len() < 2 {
            0
        } else {
            prove_active_slices(&active, cavity, contact_tol, min_area)
        };
        for (slot, &(idx, _)) in active.iter().enumerate() {
            if (proven_mask & (1u64 << slot)) != 0 {
                state[idx] |= 4;
            }
        }
        for &idx in &relevant_indices {
            state[idx] |= 1;
            if (state[idx] & 4) == 0 {
                state[idx] &= !2;
            }
        }
        for (slot, &(idx, _)) in active.iter().enumerate() {
            if (proven_mask & (1u64 << slot)) != 0 {
                state[idx] &= !4;
            }
        }
    }
    for (slot, &st) in result.iter_mut().zip(state.iter()) {
        if st == 3 {
            slot.push(axis);
        }
    }
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn summarize_part(mesh: &Mesh) -> u8 {
    let vcount = mesh.vertex_count();
    let basic_ok = !mesh.indices.is_empty()
        && mesh.indices.len().is_multiple_of(3)
        && mesh.origin.iter().all(|x| x.is_finite())
        && mesh.positions.iter().all(|x| x.is_finite())
        && mesh.indices.iter().all(|&idx| (idx as usize) < vcount);
    if !basic_ok {
        return PART_INVALID;
    }
    let vol = signed_volume(mesh);
    if !vol.is_finite() || vol.abs() <= EPS_AREA || !ClosureVerdict::for_mesh(mesh).is_directed_closed() {
        return PART_INVALID;
    }
    if vol < 0.0 { PART_NEG_SIGN } else { PART_POS_SIGN }
}

/// Returns a bitmask over `0..active.len()` (`<= 64`) of active slices proven
/// part of an ordered face-to-face layer chain engaging `c`. Zero heap work.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn prove_active_slices(
    active: &[(usize, PartSlice)],
    c: &OpeningCavity,
    contact_tol: f64,
    min_area: f64,
) -> u64 {
    let k = active.len();
    if k < 2 || k > MAX_ACTIVE_SLICES_PER_OPENING {
        return 0;
    }
    let mut order = [0usize; MAX_ACTIVE_SLICES_PER_OPENING];
    for (slot, dst) in order[..k].iter_mut().enumerate() {
        *dst = slot;
    }
    for i in 1..k {
        let mut j = i;
        while j > 0 {
            let a = &active[order[j]];
            let b = &active[order[j - 1]];
            if a.1.d_lo.total_cmp(&b.1.d_lo).then_with(|| a.0.cmp(&b.0)).is_lt() {
                order.swap(j, j - 1);
                j -= 1;
            } else {
                break;
            }
        }
    }

    let mut slice_pair_budget = MAX_SLICE_PAIR_CHECKS;
    let mut conflicting = 0u64;
    for i in 0..k {
        let si = &active[order[i]].1;
        for j in (i + 1)..k {
            let sj = &active[order[j]].1;
            if sj.d_lo + contact_tol >= si.d_hi {
                break;
            }
            if slice_pair_budget == 0 {
                return 0;
            }
            slice_pair_budget -= 1;
            if polygons_overlap_exceeds(&si.polys, &sj.polys, min_area).unwrap_or(true) {
                conflicting |= (1u64 << i) | (1u64 << j);
            }
        }
    }

    let mut fwd = [0u64; MAX_ACTIVE_SLICES_PER_OPENING];
    let mut rev = [0u64; MAX_ACTIVE_SLICES_PER_OPENING];
    for i in 0..k {
        if (conflicting & (1u64 << i)) != 0 {
            continue;
        }
        let si = &active[order[i]].1;
        for j in (i + 1)..k {
            let sj = &active[order[j]].1;
            if sj.d_lo > si.d_hi + contact_tol {
                break;
            }
            if (conflicting & (1u64 << j)) != 0 || (si.d_hi - sj.d_lo).abs() > contact_tol {
                continue;
            }
            if slice_pair_budget == 0 {
                return 0;
            }
            slice_pair_budget -= 1;
            if shared_interface_meets(si, sj, contact_tol, min_area) {
                fwd[i] |= 1u64 << j;
                rev[j] |= 1u64 << i;
            }
        }
    }

    let mut visited = 0u64;
    let mut proven_active_mask = 0u64;
    for start in 0..k {
        if ((visited | conflicting) & (1u64 << start)) != 0 {
            continue;
        }
        let mut comp = 0u64;
        let mut frontier = 1u64 << start;
        visited |= frontier;
        while frontier != 0 {
            let u = frontier.trailing_zeros() as usize;
            frontier &= frontier - 1;
            comp |= 1u64 << u;
            let next = (fwd[u] | rev[u]) & !visited;
            visited |= next;
            frontier |= next;
        }
        if comp.count_ones() < 2 {
            continue;
        }
        let first = comp.trailing_zeros() as usize;
        let mut rem = comp & !(1u64 << first);
        let mut prev = first;
        let mut is_chain = true;
        while rem != 0 {
            let cur = rem.trailing_zeros() as usize;
            rem &= rem - 1;
            if (fwd[prev] & (1u64 << cur)) == 0 {
                is_chain = false;
                break;
            }
            prev = cur;
        }
        if !is_chain {
            continue;
        }
        let stack_lo = active[order[first]].1.d_lo;
        let stack_hi = active[order[prev]].1.d_hi;
        if stack_lo <= c.d_range.1 + contact_tol && stack_hi >= c.d_range.0 - contact_tol {
            let mut bits = comp;
            while bits != 0 {
                let slot = bits.trailing_zeros() as usize;
                bits &= bits - 1;
                proven_active_mask |= 1u64 << order[slot];
            }
        }
    }
    proven_active_mask
}

#[cfg(test)]
#[path = "layer_adjacency_tests.rs"]
mod tests;
