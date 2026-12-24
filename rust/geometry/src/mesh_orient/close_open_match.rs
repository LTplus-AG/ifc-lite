// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometric prefilter and `O(n log n)` seam-edge matcher for Stage 2 closure (#15035).

use super::adjacency::{PAYLOAD_MASK, SAME_DIR_BIT, UNPAIRED};
use super::weld::WELD_SCALE;
use rustc_hash::FxHashMap;

/// Half a Stage-1 10 µm weld cell (`0.5 / WELD_SCALE`), matching the exact
/// roundoff-vs-open-seam boundary verified by `#13373`.
const BASE_TOL: f64 = 5.0e-6;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const BASE_TOL_GRID: f64 = BASE_TOL * WELD_SCALE;
const BASE_TOL_GRID_SQ: f64 = BASE_TOL_GRID * BASE_TOL_GRID;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF_F32: f32 = 6.8e-5;
/// 3D midpoint spatial hash cell size `200 µm` (`1 / 5000 m`). Because half a
/// cell (`100 µm`) exceeds `MAX_AXIS_DIFF_F32` (`68 µm`), every matching edge
/// midpoint is guaranteed to lie in the 8 half-cell-shifted neighbor cells.
const CELL_SCALE: f64 = 5_000.0;
/// Worst-case comparison budget per edge so degenerate coincident-edge piles
/// bail cleanly in `O(n log n)` instead of degrading quadratically (#15035).
pub(super) const WORK_LIMIT_PER_EDGE: usize = 64;
pub(super) const WORK_LIMIT_MIN: usize = 4_096;
/// Two 10 µm weld-grid half-cells (`2 * 5 µm` + rounding slack).
const TWO_HALF_CELLS: f64 = 1.05e-5;
const LINEAR_VPOS_MAX: usize = 384;

pub(super) const PARTNER_MASK: u32 = PAYLOAD_MASK;
pub(super) const SEAM_SAME_DIR: u32 = SAME_DIR_BIT;
pub(super) const UNPAIRED_PARTNER: u32 = PARTNER_MASK;
pub(super) const AMBIGUOUS: u32 = PARTNER_MASK - 1;

static ZERO_F32: [f32; 3] = [0.0; 3];
static ZERO_F64: [f64; 3] = [0.0; 3];

pub(super) struct View<'a> {
    pub pts: &'a [[f32; 3]],
    pub indices: &'a [u32],
    pub corner: &'a [u32],
    pub links: &'a [u32],
    pub vid_of: &'a FxHashMap<(i64, i64, i64), u32>,
    pub vpos: &'a [[f64; 3]],
    pub indexed: bool,
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn g(s: &[u32], i: usize) -> u32 { s.get(i).copied().unwrap_or(0) }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn set(s: &mut [u32], i: usize, v: u32) { if let Some(x) = s.get_mut(i) { *x = v; } }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn slot_pt<'a>(v: &View<'a>, slot: usize) -> &'a [f32; 3] {
    v.pts.get(g(v.indices, slot) as usize).unwrap_or(&ZERO_F32)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn slot_vid(v: &View<'_>, slot: usize) -> u32 {
    let idx = if v.indexed { g(v.indices, slot) as usize } else { slot };
    g(v.corner, idx)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn vpos_at<'a>(v: &View<'a>, slot: usize) -> &'a [f64; 3] {
    v.vpos.get(slot_vid(v, slot) as usize).unwrap_or(&ZERO_F64)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn oriented_pts<'a>(v: &View<'a>, flip: &[bool], slot: usize) -> (&'a [f32; 3], &'a [f32; 3]) {
    let (a, b) = (slot_pt(v, slot), slot_pt(v, next_slot(slot)));
    if flip.get(slot / 3).copied().unwrap_or(false) { (b, a) } else { (a, b) }
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cell_hash32(gx: i64, gy: i64, gz: i64) -> u32 {
    let h = (gx as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ (gy as u64).wrapping_mul(0xbf58_476d_1ce4_e5b9)
        ^ (gz as u64).wrapping_mul(0x94d0_49bb_1331_11eb);
    let h = (h ^ (h >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    (h ^ (h >> 32)) as u32
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn mid_cell(pa: &[f32; 3], pb: &[f32; 3]) -> ([i64; 3], [i64; 3]) {
    let mut q = [0i64; 3];
    let mut step = [1i64; 3];
    for k in 0..3 {
        let s = 0.5 * (pa[k] as f64 + pb[k] as f64) * CELL_SCALE;
        let fl = s.floor();
        q[k] = fl as i64;
        if s - fl < 0.5 { step[k] = -1; }
    }
    (q, step)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_cell_key(pa: &[f32; 3], pb: &[f32; 3], payload: u32) -> u64 {
    let (q, _) = mid_cell(pa, pb);
    ((cell_hash32(q[0], q[1], q[2]) as u64) << 32) | (payload as u64)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn neighbor_hashes(pa: &[f32; 3], pb: &[f32; 3]) -> ([u32; 8], usize) {
    let (q, st) = mid_cell(pa, pb);
    let mut out = [0u32; 8];
    let mut len = 0usize;
    for dx in [0i64, st[0]] {
        for dy in [0i64, st[1]] {
            for dz in [0i64, st[2]] {
                let h = cell_hash32(
                    q[0].wrapping_add(dx),
                    q[1].wrapping_add(dy),
                    q[2].wrapping_add(dz),
                );
                if !out[..len].contains(&h) {
                    out[len] = h;
                    len += 1;
                }
            }
        }
    }
    (out, len)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn lower_bound(keys: &[u64], target: u64) -> usize {
    let (mut lo, mut hi) = (0usize, keys.len());
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if keys.get(mid).copied().unwrap_or(0) < target { lo = mid + 1; } else { hi = mid; }
    }
    lo
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn ulp_capped(mag: f32) -> f64 {
    let m = mag.min(1024.0);
    ((f32::from_bits(m.to_bits() + 1) - m) as f64).min(MAX_ULP_SLACK)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn near3(q: &[f64; 3], p: &[f64; 3], id: u32, skip: u32, tol: f64) -> bool {
    (q[0] - p[0]).abs() <= tol
        && id != skip
        && (q[1] - p[1]).abs() <= tol
        && (q[2] - p[2]).abs() <= tol
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cell_r2(g_coord: i64, ps: f64, margin: f64) -> f64 {
    let r = ((g_coord as f64 - ps).abs() - margin).max(0.0);
    r * r
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn probe_slot(v: &View<'_>, slot: usize) -> bool {
    let p = slot_pt(v, slot);
    let my_vid = slot_vid(v, slot);
    let (mut ps, mut m, mut lo, mut hi) = ([0.0; 3], [0.0; 3], [0i64; 3], [0i64; 3]);
    let mut cells = 1u64;
    for k in 0..3 {
        let mk = 0.500_001 + ulp_capped(p[k].abs() + MAX_AXIS_DIFF_F32) * WELD_SCALE;
        let psk = p[k] as f64 * WELD_SCALE;
        let d = BASE_TOL_GRID + mk;
        ps[k] = psk;
        m[k] = mk;
        lo[k] = (psk - d).ceil() as i64;
        hi[k] = (psk + d).floor() as i64;
        cells = cells.saturating_mul((hi[k] - lo[k] + 1).max(0) as u64);
    }
    if cells > 2048 { return true; }
    let mut gx = lo[0];
    while gx <= hi[0] {
        let rx2 = cell_r2(gx, ps[0], m[0]);
        if rx2 <= BASE_TOL_GRID_SQ {
            let mut gy = lo[1];
            while gy <= hi[1] {
                let rxy2 = rx2 + cell_r2(gy, ps[1], m[1]);
                if rxy2 <= BASE_TOL_GRID_SQ {
                    let mut gz = lo[2];
                    while gz <= hi[2] {
                        if rxy2 + cell_r2(gz, ps[2], m[2]) <= BASE_TOL_GRID_SQ {
                            if let Some(&vid) = v.vid_of.get(&(gx, gy, gz)) {
                                if vid != my_vid { return true; }
                            }
                        }
                        gz += 1;
                    }
                }
                gy += 1;
            }
        }
        gx += 1;
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn edge_candidate(v: &View<'_>, slot: usize) -> bool {
    if g(v.links, slot) != UNPAIRED { return false; }
    let next = next_slot(slot);
    if v.vpos.len() <= LINEAR_VPOS_MAX {
        let (a, b) = (slot_vid(v, slot), slot_vid(v, next));
        let (Some(pa), Some(pb)) = (v.vpos.get(a as usize), v.vpos.get(b as usize)) else { return false; };
        let mut mag = 0.0f64;
        for k in 0..3 { mag = mag.max(pa[k].abs()).max(pb[k].abs()); }
        let tol = BASE_TOL + ulp_capped(mag as f32 + MAX_AXIS_DIFF_F32) + TWO_HALF_CELLS;
        for (i, q) in v.vpos.iter().enumerate() {
            let id = i as u32;
            if near3(q, pa, id, a, tol) || near3(q, pb, id, b, tol) { return true; }
        }
        false
    } else {
        probe_slot(v, slot) || probe_slot(v, next)
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn pair_edges(
    v: &View<'_>, flip: &[bool], work: &mut [u32], edge_base: usize, partner_base: usize, n: usize,
) -> bool {
    let mut keys: Vec<u64> = Vec::with_capacity(n);
    for ei in 0..n {
        let si = g(work, edge_base + ei * 2) as usize;
        let (pa, pb) = oriented_pts(v, flip, si);
        keys.push(edge_cell_key(pa, pb, ei as u32));
    }
    keys.sort_unstable();
    let mut budget = n.saturating_mul(WORK_LIMIT_PER_EDGE).max(WORK_LIMIT_MIN);
    for ei in 0..n {
        let si = g(work, edge_base + ei * 2) as usize;
        let (pa0, pb0) = oriented_pts(v, flip, si);
        let (hashes, hlen) = neighbor_hashes(pa0, pb0);
        for &h in hashes.get(..hlen).unwrap_or(&[]) {
            let prefix = (h as u64) << 32;
            let mut k = lower_bound(&keys, prefix);
            while let Some(&entry) = keys.get(k) {
                if (entry >> 32) != (h as u64) { break; }
                k += 1;
                let ej = (entry & 0xFFFF_FFFF) as usize;
                if ej <= ei { continue; }
                if budget == 0 { return false; }
                budget -= 1;
                #[cfg(test)]
                super::tests::note_stage2_edge_cmp();
                let sj = g(work, edge_base + ej * 2) as usize;
                if si / 3 == sj / 3 { continue; }
                let (pa1, pb1) = oriented_pts(v, flip, sj);
                let anti = close_pts(pa0, pb1) && close_pts(pb0, pa1);
                let para = close_pts(pa0, pa1) && close_pts(pb0, pb1);
                if anti || para {
                    let amb = anti && para;
                    let dir_bit = if para { SEAM_SAME_DIR } else { 0 };
                    let pa = if !amb && g(work, partner_base + ei) == UNPAIRED_PARTNER { (ej as u32) | dir_bit } else { AMBIGUOUS };
                    let pb = if !amb && g(work, partner_base + ej) == UNPAIRED_PARTNER { (ei as u32) | dir_bit } else { AMBIGUOUS };
                    set(work, partner_base + ei, pa);
                    set(work, partner_base + ej, pb);
                }
            }
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edges_coincide(pa0: &[f32; 3], pb0: &[f32; 3], pa1: &[f32; 3], pb1: &[f32; 3]) -> bool {
    (close_pts(pa0, pb1) && close_pts(pb0, pa1)) || (close_pts(pa0, pa1) && close_pts(pb0, pb1))
}

/// Build a sorted 3D midpoint cell table over every non-degenerate half-edge of
/// the mesh once for all Stage-2 candidate groups (`O(ntri log ntri)`).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn build_all_edge_grid(v: &View<'_>) -> Vec<u64> {
    let ntri = v.indices.len() / 3;
    let mut keys: Vec<u64> = Vec::with_capacity(ntri.saturating_mul(3));
    for t in 0..ntri {
        let base = t * 3;
        for h in base..base + 3 {
            let next = next_slot(h);
            if g(v.indices, h) == g(v.indices, next) || slot_vid(v, h) == slot_vid(v, next) {
                continue;
            }
            keys.push(edge_cell_key(slot_pt(v, h), slot_pt(v, next), h as u32));
        }
    }
    keys.sort_unstable();
    keys
}

/// Reject a Stage-2 candidate group if any of its edges (Stage-1 interior OR
/// Stage-2 seam) geometrically coincides with 2+ other triangles' edges in
/// `grid`, or if the comparison budget runs out (conservative skip).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn group_has_nonmanifold_edge(
    v: &View<'_>, grid: &[u64], group: &[usize], budget: &mut usize,
) -> bool {
    for &t in group {
        let base = t * 3;
        for hi_slot in base..base + 3 {
            let next = next_slot(hi_slot);
            if g(v.indices, hi_slot) == g(v.indices, next)
                || slot_vid(v, hi_slot) == slot_vid(v, next)
            {
                continue;
            }
            let (pa0, pb0) = (slot_pt(v, hi_slot), slot_pt(v, next));
            let (hashes, hlen) = neighbor_hashes(pa0, pb0);
            let mut matches = 0u32;
            for &h in hashes.get(..hlen).unwrap_or(&[]) {
                let prefix = (h as u64) << 32;
                let mut k = lower_bound(grid, prefix);
                while let Some(&entry) = grid.get(k) {
                    if (entry >> 32) != (h as u64) { break; }
                    k += 1;
                    let hj = (entry & 0xFFFF_FFFF) as usize;
                    if hi_slot / 3 == hj / 3 { continue; }
                    if *budget == 0 { return true; }
                    *budget -= 1;
                    #[cfg(test)]
                    super::tests::note_stage2_edge_cmp();
                    let (pa1, pb1) = (slot_pt(v, hj), slot_pt(v, next_slot(hj)));
                    if edges_coincide(pa0, pb0, pa1, pb1) {
                        matches += 1;
                        if matches >= 2 { return true; }
                    }
                }
            }
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn axis_res_sq(a: f32, b: f32) -> f64 {
    let r = ((a as f64 - b as f64).abs() - ulp_capped(a.abs().max(b.abs()))).max(0.0);
    r * r
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn close_pts(pa: &[f32; 3], pb: &[f32; 3]) -> bool {
    axis_res_sq(pa[0], pb[0]) + axis_res_sq(pa[1], pb[1]) + axis_res_sq(pa[2], pb[2]) <= BASE_TOL_SQ
}
