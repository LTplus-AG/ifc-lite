// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Operand coordinate snapping with fold protection for [`super::mesh_to_tris`].

use super::solid_boolean::{cross3, dot3, sub3};
use super::Tri;
use crate::mesh::Mesh;
use rustc_hash::FxHashMap;

/// f32-near-coplanar reconciliation snap grid, in the CALLER's unit — NOT
/// metres (#2684): 15 µm on the METRE path (`router/voids`), 15 nm on the
/// FILE-UNIT boolean path. Past |c| = 128 CALLER UNITS the f32 spacing is
/// itself a multiple of the grid, so every f32 is already on it and the snap
/// is INERT — 12.8 cm in a millimetre file (so all of it), 128 m in a metre
/// one. `csg/plane_eps.rs` records the same divergence for the clipper's
/// floor; `tests/snap_grid_unit_denomination.rs` measures both. A POWER OF TWO
/// so `(c/G).round()*G` is EXACT f64 ⇒ bit-deterministic across
/// x86_64/aarch64/wasm. Real IFC is f32-authored, so an intended-flush face is
/// NOT coplanar after import; the grid is what makes it so.
///
/// Canonical definition — `tritri` and `arrangement` size their near-coplanar
/// bands to the scatter envelope this snap produces, so they import this
/// constant rather than mirroring it.
pub(crate) const SNAP_GRID: f64 = 1.0 / 65536.0;

/// Finer exact-predicate grid scale (`2^36`, matching `kernel::fixed::FINE`),
/// used only for vertices whose coarse `SNAP_GRID` rounding would invert or
/// flatten a non-degenerate triangle (#14980).
const FINE_SCALE: f64 = 68_719_476_736.0;
/// Above `2^17`, f64 spacing is already `>= 2^-35`, so every finite value is
/// already on the `FINE_SCALE` grid without scaling.
const FINE_LIMIT: f64 = 131_072.0;

#[inline]
pub(crate) fn snap(c: f64) -> f64 {
    (c / SNAP_GRID).round() * SNAP_GRID
}

#[inline]
fn fine_snap(c: f64) -> f64 {
    if c == 0.0 {
        0.0
    } else if c.abs() >= FINE_LIMIT {
        c
    } else {
        (c * FINE_SCALE).round() / FINE_SCALE
    }
}

#[inline]
fn pos_key(p: [f64; 3]) -> [u64; 3] {
    p.map(|x| if x == 0.0 { 0 } else { x.to_bits() })
}

#[inline]
fn raw_vertex(m: &Mesh, scale: f64, i: u32) -> Option<[f64; 3]> {
    // Checked: a wasm32 index past 2^32/3 must drop, not wrap (#7688).
    let b = (i as usize).checked_mul(3)?;
    let p = m.positions.get(b..b.checked_add(3)?)?;
    let c = if scale == 1.0 {
        [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]
    } else {
        [f64::from(p[0]) * scale, f64::from(p[1]) * scale, f64::from(p[2]) * scale]
    };
    c.iter().all(|v| v.is_finite()).then_some(c)
}

#[inline]
fn pow2_normalized(n: [f64; 3]) -> [f64; 3] {
    let m = n[0].abs().max(n[1].abs()).max(n[2].abs());
    if m == 0.0 || !m.is_finite() {
        return n;
    }
    let e = (m.to_bits() >> 52) & 0x7ff;
    let s = f64::from_bits((2046 - e).max(1) << 52);
    [n[0] * s, n[1] * s, n[2] * s]
}

/// Did snapping invert a non-degenerate triangle's normal or flatten three
/// still-distinct vertices to collinearity? Vertex-welding collapses
/// (`cur[i] == cur[j]`) preserve manifold edge balance and are allowed.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn tri_folded_or_flattened(raw: &Tri, cur: &Tri) -> bool {
    if cur[0] == cur[1] || cur[1] == cur[2] || cur[2] == cur[0] {
        return false;
    }
    let n_raw = cross3(sub3(raw[1], raw[0]), sub3(raw[2], raw[0]));
    if n_raw == [0.0; 3] || !n_raw.iter().all(|v| v.is_finite()) {
        return false;
    }
    let n_cur = cross3(sub3(cur[1], cur[0]), sub3(cur[2], cur[0]));
    if !n_cur.iter().all(|v| v.is_finite()) {
        return false;
    }
    if n_cur == [0.0; 3] {
        return true;
    }
    dot3(pow2_normalized(n_raw), pow2_normalized(n_cur)) <= 0.0
}

const PINNED: u32 = u32::MAX;
const V_ACTIVE: u8 = 1;
const V_ADJ_PINNED: u8 = 2;

/// Strict O(T) fold-repair worklist with per-vertex pinned-triangle blocker counts.
/// Reuses `FxHashMap<[u64; 3], u32>` (`get`/`insert` only, matching `Interner`)
/// during construction so wasm32 instantiates zero new hash-map types.
struct FoldState {
    raw_tris: Vec<Tri>,
    tri_vids: Vec<[u32; 3]>,
    has_pinned: Vec<bool>,
    vflags: Vec<u8>,
    fine: Vec<[f64; 3]>,
    uses: Vec<Vec<usize>>,
    blocks: Vec<u8>,
    blockers: Vec<u32>,
    waiters: Vec<Vec<usize>>,
    ready_vids: Vec<u32>,
    queue: Vec<usize>,
    in_queue: Vec<bool>,
}

impl FoldState {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn new(raw_tris: Vec<Tri>, tris: &[Tri]) -> Self {
        let len = tris.len();
        // Separate maps: `raw_ids` keys on RAW coordinates; `coarse_owner` keys on SNAPPED cells.
        let mut raw_ids: FxHashMap<[u64; 3], u32> = FxHashMap::default();
        let mut coarse_owner: FxHashMap<[u64; 3], u32> = FxHashMap::default();
        let mut tri_vids = Vec::with_capacity(len);
        let mut fine = Vec::new();
        for (raw, cur) in raw_tris.iter().zip(tris.iter()) {
            let mut vids = [PINNED; 3];
            for (k, (&p, &q)) in raw.iter().zip(cur.iter()).enumerate() {
                let rk = pos_key(p);
                let vid = if let Some(&id) = raw_ids.get(&rk) {
                    id
                } else if let Some(id) = u32::try_from(fine.len()).ok().filter(|&id| id != PINNED) {
                    raw_ids.insert(rk, id);
                    fine.push(p.map(fine_snap));
                    id
                } else {
                    PINNED
                };
                vids[k] = vid;
                let ck = pos_key(q);
                match coarse_owner.get(&ck).copied() {
                    None => { coarse_owner.insert(ck, vid); }
                    Some(owner) if owner != vid && owner != PINNED => { coarse_owner.insert(ck, PINNED); }
                    Some(_) => {}
                }
            }
            tri_vids.push(vids);
        }
        let v_count = fine.len();
        let (mut vflags, mut uses) = (vec![0u8; v_count], vec![Vec::new(); v_count]);
        let (mut has_pinned, mut queue, mut in_queue) = (vec![false; len], Vec::new(), vec![false; len]);
        for (ti, ((raw, cur), vids)) in raw_tris.iter().zip(tris.iter()).zip(&tri_vids).enumerate() {
            let mut pinned = [false; 3];
            for (k, &q) in cur.iter().enumerate() {
                let vid = vids[k];
                pinned[k] = vid == PINNED || coarse_owner.get(&pos_key(q)).copied() != Some(vid);
            }
            let tri_pinned = pinned[0] || pinned[1] || pinned[2];
            has_pinned[ti] = tri_pinned;
            let flag = V_ACTIVE | if tri_pinned { V_ADJ_PINNED } else { 0 };
            for (k, &vid) in vids.iter().enumerate() {
                if !pinned[k] {
                    let idx = vid as usize;
                    vflags[idx] |= flag;
                    uses[idx].push((ti << 2) | k);
                }
            }
            if tri_folded_or_flattened(raw, cur) {
                in_queue[ti] = true;
                queue.push(ti);
            }
        }
        let mut state = Self {
            raw_tris, tri_vids, has_pinned, vflags, fine, uses,
            blocks: vec![0; len],
            blockers: vec![0; v_count],
            waiters: vec![Vec::new(); v_count],
            ready_vids: Vec::new(),
            queue, in_queue,
        };
        for ti in 0..len {
            if state.has_pinned[ti] {
                state.refresh_blocks(ti, tris);
            }
        }
        state
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn refresh_blocks(&mut self, ti: usize, tris: &[Tri]) {
        let (raw, cur) = (self.raw_tris[ti], tris[ti]);
        let healthy = !tri_folded_or_flattened(&raw, &cur);
        let vids = self.tri_vids[ti];
        for (k, &vid) in vids.iter().enumerate() {
            if vid == PINNED {
                continue;
            }
            let idx = vid as usize;
            let dup = vids[..k].contains(&vid);
            let new_block = if !dup && healthy && self.vflags[idx] & V_ACTIVE != 0 {
                let mut trial = cur;
                trial[k] = self.fine[idx];
                tri_folded_or_flattened(&raw, &trial)
            } else {
                false
            };
            let bit = 1u8 << k;
            if new_block != ((self.blocks[ti] & bit) != 0) {
                self.blocks[ti] ^= bit;
                if new_block {
                    self.blockers[idx] += 1;
                } else {
                    self.blockers[idx] = self.blockers[idx].saturating_sub(1);
                    if self.blockers[idx] == 0 && !self.waiters[idx].is_empty() {
                        self.ready_vids.push(vid);
                    }
                }
            }
        }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn promote_vid(&mut self, vid: u32, tris: &mut [Tri]) {
        let idx = vid as usize;
        self.waiters[idx].clear();
        if self.vflags[idx] & V_ACTIVE == 0 {
            return;
        }
        self.vflags[idx] &= !V_ACTIVE;
        let fine = self.fine[idx];
        let uses = std::mem::take(&mut self.uses[idx]);
        for &packed in &uses {
            let adj_ti = packed >> 2;
            tris[adj_ti][packed & 3] = fine;
            if !self.in_queue[adj_ti] {
                self.in_queue[adj_ti] = true;
                self.queue.push(adj_ti);
            }
        }
        for &packed in &uses {
            let adj_ti = packed >> 2;
            if self.has_pinned[adj_ti] {
                self.refresh_blocks(adj_ti, tris);
            }
        }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn process_triangle(&mut self, ti: usize, tris: &mut [Tri]) {
        let raw = self.raw_tris[ti];
        if !tri_folded_or_flattened(&raw, &tris[ti]) {
            return;
        }
        let vids = self.tri_vids[ti];
        // Phase 1: promote free corners (not shared with any pinned-incident triangle).
        for vid in vids {
            if vid != PINNED && self.vflags[vid as usize] == V_ACTIVE {
                self.promote_vid(vid, tris);
            }
        }
        if !tri_folded_or_flattened(&raw, &tris[ti]) {
            return;
        }
        // Phase 2: promote unblocked pinned-adjacent corners; record waiters on blocked ones.
        for vid in vids {
            if vid == PINNED || self.vflags[vid as usize] & V_ACTIVE == 0 {
                continue;
            }
            let idx = vid as usize;
            if self.blockers[idx] > 0 {
                self.waiters[idx].push(ti);
                continue;
            }
            self.promote_vid(vid, tris);
            if !tri_folded_or_flattened(&raw, &tris[ti]) {
                break;
            }
        }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn run(mut self, tris: &mut [Tri]) {
        let (mut head, mut ready_head) = (0usize, 0usize);
        while head < self.queue.len() || ready_head < self.ready_vids.len() {
            while head < self.queue.len() {
                let ti = self.queue[head];
                head += 1;
                self.in_queue[ti] = false;
                self.process_triangle(ti, tris);
            }
            while ready_head < self.ready_vids.len() {
                let vid = self.ready_vids[ready_head];
                ready_head += 1;
                let idx = vid as usize;
                if self.blockers[idx] != 0 || self.vflags[idx] & V_ACTIVE == 0 {
                    continue;
                }
                let mut needs_vid = false;
                while let Some(w_ti) = self.waiters[idx].pop() {
                    if tri_folded_or_flattened(&self.raw_tris[w_ti], &tris[w_ti]) {
                        needs_vid = true;
                        break;
                    }
                }
                if needs_vid {
                    self.promote_vid(vid, tris);
                    break;
                }
            }
        }
    }
}

/// Promote vertices of snap-folded or snap-flattened triangles to `FINE_SCALE`
/// consistently by canonical raw position key in O(T) time (#14980). Distinct
/// raw vertices colliding onto one coarse `SNAP_GRID` cell stay pinned there;
/// free corners promote first, and temporarily blocked pinned-adjacent corners
/// wake automatically once their blocking pinned-incident triangles clear.
#[cold]
#[inline(never)]
fn repair_snap_folds(m: &Mesh, scale: f64, tris: &mut [Tri]) {
    let raw_tris: Vec<Tri> = m
        .indices
        .chunks_exact(3)
        .filter_map(|c| {
            Some([
                raw_vertex(m, scale, c[0])?,
                raw_vertex(m, scale, c[1])?,
                raw_vertex(m, scale, c[2])?,
            ])
        })
        .collect();
    FoldState::new(raw_tris, tris).run(tris);
}

/// Convert `m` into snapped kernel triangles, promoting only vertices whose
/// coarse `SNAP_GRID` snap would invert or flatten a non-degenerate triangle.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn mesh_to_tris_checked(m: &Mesh, scale: f64, drop_invalid: bool) -> Option<Vec<Tri>> {
    let mut tris = Vec::with_capacity(m.indices.len() / 3);
    let mut folded = false;
    for chunk in m.indices.chunks_exact(3) {
        let Some(raw) = raw_vertex(m, scale, chunk[0])
            .and_then(|a| Some([a, raw_vertex(m, scale, chunk[1])?, raw_vertex(m, scale, chunk[2])?]))
        else {
            if drop_invalid {
                continue;
            }
            return None;
        };
        let snapped = raw.map(|p| p.map(snap));
        if !folded && tri_folded_or_flattened(&raw, &snapped) {
            folded = true;
        }
        tris.push(snapped);
    }
    if folded {
        repair_snap_folds(m, scale, &mut tris);
    }
    Some(tris)
}

/// Strict `SNAP_GRID` conversion without fine-grid promotion, for operands that
/// are no opening cut and for `capped_host`, which counts in `SNAP_GRID` steps.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn mesh_to_tris_on_grid(m: &Mesh, scale: f64) -> Option<Vec<Tri>> {
    let mut tris = Vec::with_capacity(m.indices.len() / 3);
    for chunk in m.indices.chunks_exact(3) {
        let Some(raw) = raw_vertex(m, scale, chunk[0])
            .and_then(|a| Some([a, raw_vertex(m, scale, chunk[1])?, raw_vertex(m, scale, chunk[2])?]))
        else {
            if scale == 1.0 {
                continue;
            }
            return None;
        };
        tris.push(raw.map(|p| p.map(snap)));
    }
    Some(tris)
}
