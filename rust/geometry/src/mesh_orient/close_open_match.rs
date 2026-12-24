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
fn f32_order_key(x: f32) -> u32 {
    let b = x.to_bits();
    if (b & 0x8000_0000) != 0 { !b } else { b ^ 0x8000_0000 }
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
) {
    let mut keys: Vec<u64> = Vec::with_capacity(n);
    for ei in 0..n {
        let si = g(work, edge_base + ei * 2) as usize;
        let (pa, pb) = oriented_pts(v, flip, si);
        keys.push(((f32_order_key(pa[0].min(pb[0])) as u64) << 32) | (ei as u64));
    }
    keys.sort_unstable();
    for i in 0..n {
        let ei = (keys.get(i).copied().unwrap_or(0) & 0xFFFF_FFFF) as usize;
        let si = g(work, edge_base + ei * 2) as usize;
        let (pa0, pb0) = oriented_pts(v, flip, si);
        let x_limit = pa0[0].min(pb0[0]) + MAX_AXIS_DIFF_F32;
        for j in (i + 1)..n {
            let ej = (keys.get(j).copied().unwrap_or(0) & 0xFFFF_FFFF) as usize;
            let sj = g(work, edge_base + ej * 2) as usize;
            let (pa1, pb1) = oriented_pts(v, flip, sj);
            let x1 = pa1[0].min(pb1[0]);
            if x1 > x_limit || x1.is_nan() { break; }
            if si / 3 == sj / 3 { continue; }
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

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edges_coincide(pa0: &[f32; 3], pb0: &[f32; 3], pa1: &[f32; 3], pb1: &[f32; 3]) -> bool {
    (close_pts(pa0, pb1) && close_pts(pb0, pa1)) || (close_pts(pa0, pa1) && close_pts(pb0, pb1))
}

/// Reject a Stage-2 candidate group if any of its edges (Stage-1 interior OR
/// Stage-2 seam) geometrically coincides with 2+ other triangles' edges in the
/// mesh — catching 4-way non-manifold junctions (e.g. touching cubes) whose
/// grid-split 2+2 pairing hid the non-manifoldness from Stage 1.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn group_has_nonmanifold_edge(
    v: &View<'_>, group: &[usize], lo: &[f64; 3], hi: &[f64; 3],
) -> bool {
    let ntri = v.indices.len() / 3;
    let mut is_grp = vec![false; ntri];
    for &t in group {
        if let Some(slot) = is_grp.get_mut(t) { *slot = true; }
    }
    let pad = (MAX_AXIS_DIFF_F32 as f64) + TWO_HALF_CELLS;
    let mut keys: Vec<u64> = Vec::with_capacity(group.len().saturating_mul(3));
    for t in 0..ntri {
        let base = t * 3;
        for h in base..base + 3 {
            let next = next_slot(h);
            if g(v.indices, h) == g(v.indices, next) || slot_vid(v, h) == slot_vid(v, next) {
                continue;
            }
            let (pa, pb) = (slot_pt(v, h), slot_pt(v, next));
            if (pa[0].max(pb[0]) as f64) < lo[0] - pad || (pa[0].min(pb[0]) as f64) > hi[0] + pad
                || (pa[1].max(pb[1]) as f64) < lo[1] - pad || (pa[1].min(pb[1]) as f64) > hi[1] + pad
                || (pa[2].max(pb[2]) as f64) < lo[2] - pad || (pa[2].min(pb[2]) as f64) > hi[2] + pad
            {
                continue;
            }
            keys.push(((f32_order_key(pa[0].min(pb[0])) as u64) << 32) | (h as u64));
        }
    }
    keys.sort_unstable();
    for i in 0..keys.len() {
        let hi_slot = (keys.get(i).copied().unwrap_or(0) & 0xFFFF_FFFF) as usize;
        if !is_grp.get(hi_slot / 3).copied().unwrap_or(false) { continue; }
        let (pa0, pb0) = (slot_pt(v, hi_slot), slot_pt(v, next_slot(hi_slot)));
        let x0 = pa0[0].min(pb0[0]);
        let mut matches = 0u32;
        let mut j = i;
        while j > 0 {
            j -= 1;
            let hj = (keys.get(j).copied().unwrap_or(0) & 0xFFFF_FFFF) as usize;
            let (pa1, pb1) = (slot_pt(v, hj), slot_pt(v, next_slot(hj)));
            if x0 - pa1[0].min(pb1[0]) > MAX_AXIS_DIFF_F32 { break; }
            if hi_slot / 3 != hj / 3 && edges_coincide(pa0, pb0, pa1, pb1) {
                matches += 1;
                if matches >= 2 { return true; }
            }
        }
        for k in (i + 1)..keys.len() {
            let hk = (keys.get(k).copied().unwrap_or(0) & 0xFFFF_FFFF) as usize;
            let (pa1, pb1) = (slot_pt(v, hk), slot_pt(v, next_slot(hk)));
            if pa1[0].min(pb1[0]) - x0 > MAX_AXIS_DIFF_F32 { break; }
            if hi_slot / 3 != hk / 3 && edges_coincide(pa0, pb0, pa1, pb1) {
                matches += 1;
                if matches >= 2 { return true; }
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
