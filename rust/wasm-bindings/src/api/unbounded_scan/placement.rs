// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunk-local placement resolution and 2D/3D `Axis2Placement` decoding.

use super::core::{
    UnboundedStreamScannerCore, MAX_PLACEMENT_HOPS, MAX_SHARED_PLACEMENTS, PROD_STRIDE,
};
use super::parse::{
    parse_opt_ref, parse_opt_ref_at, parse_vec3_body, top_level_attr,
    RefAttr, IDENTITY_AFFINE,
};
use super::wire::*;
use ifc_lite_geometry::placement::Axis2Placement;

// Row index (parent id on replay), partial affine and local first/min/max.
const PENDING_STRIDE: usize = 1 + 12 + 9;
const MAX_PENDING_POINTS: usize = 65_536;
const MAX_REPLAY_BATCH: usize = 16_384;
const AXIS_FLAG_PLANAR: u32 = 1;
const AXIS_FLAG_REFUSED: u32 = 2;
// A replacement keeps its slot reserved while its new dependencies are
// unresolved. Slots are bounded by MAX_SHARED_PLACEMENTS (65,536).
pub(super) const STALE_SLOT: u32 = 1 << 31;

/// Build an orthonormal 3x4 affine matrix via the canonical [`Axis2Placement::matrix`] frame.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn build_axis2_affine(
    origin: [f64; 3],
    axis: Option<[f64; 3]>,
    ref_dir: Option<[f64; 3]>,
    planar: bool,
) -> [f64; 12] {
    let (loc, ax) = if planar { ([origin[0], origin[1], 0.0], Some([0.0, 0.0, 1.0])) } else { (origin, axis) };
    let m = Axis2Placement { location: loc, axis: ax, ref_direction: ref_dir, planar }.matrix();
    [
        m[(0, 0)], m[(0, 1)], m[(0, 2)], m[(0, 3)],
        m[(1, 0)], m[(1, 1)], m[(1, 2)], m[(1, 3)],
        m[(2, 0)], m[(2, 1)], m[(2, 2)], m[(2, 3)],
    ]
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn compose_affine_into(p: &[f64; 12], acc: &mut [f64; 12]) {
    let mut tmp = [0.0f64; 12];
    for r in 0..3 {
        let pr = r * 4;
        for c in 0..3 {
            tmp[pr + c] = p[pr] * acc[c] + p[pr + 1] * acc[4 + c] + p[pr + 2] * acc[8 + c];
        }
        tmp[pr + 3] = p[pr] * acc[3] + p[pr + 1] * acc[7] + p[pr + 2] * acc[11] + p[pr + 3];
    }
    *acc = tmp;
}

impl UnboundedStreamScannerCore {
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn put_axis(&mut self, id: u32, pt: u32, ax: u32, rd: u32, flags: u32) {
        if let Some(slot) = self.m_get(M_AXES, id) {
            let base = (slot as usize) * 4;
            if let Some(dst) = self.vm(V_AXIS_QUADS).get_mut(base..base + 4) {
                dst.copy_from_slice(&[pt, ax, rd, flags]);
            }
            return;
        }
        let slot = (self.v(V_AXIS_QUADS).len() / 4) as u32;
        self.v_extend(V_AXIS_QUADS, &[pt, ax, rd, flags]);
        self.m_put(M_AXES, id, slot);
    }

    /// Insert or update a shared placement. Returns `2` when new or replaced,
    /// `1` when an existing ID was updated in place, or `0` when at capacity.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn insert_shared_placement(&mut self, id: u32, parent: u32, mat: &[f64]) -> u8 {
        if let Some(slot) = self.m_get(M_SHARED_PLACE, id) {
            let idx = (slot & !STALE_SLOT) as usize;
            if let Some(p) = self.vm(V_SHARED_PARENTS).get_mut(idx) { *p = parent; }
            if let Some(dst) = self.shared_place_mats.get_mut(idx * 12..idx * 12 + 12) {
                dst.copy_from_slice(mat);
            }
            if slot & STALE_SLOT != 0 {
                self.m_put(M_SHARED_PLACE, id, slot & !STALE_SLOT);
                return 2;
            }
            return 1;
        }
        if self.m(M_SHARED_PLACE).len() >= MAX_SHARED_PLACEMENTS {
            return 0;
        }
        let slot = self.v(V_SHARED_PARENTS).len() as u32;
        self.v_push(V_SHARED_PARENTS, parent);
        extend_f64(&mut self.shared_place_mats, mat);
        self.m_put(M_SHARED_PLACE, id, slot);
        2
    }

    /// Deduplicate omissions across retries of the same placement definition.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn record_omitted_shared_placement(&mut self, pid: u32) -> bool {
        if self.m_get(M_OMITTED_SHARED, pid).is_some() { return false; }
        if self.m(M_OMITTED_SHARED).len() < MAX_SHARED_PLACEMENTS {
            self.m_put(M_OMITTED_SHARED, pid, 1);
        }
        true
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn get_shared_placement(&self, id: u32, out: &mut [f64; 12]) -> Option<u32> {
        let slot = self.shared_slot(id)?;
        out.copy_from_slice(self.shared_place_mats.get(slot * 12..slot * 12 + 12)?);
        self.v(V_SHARED_PARENTS).get(slot).copied()
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn shared_slot(&self, id: u32) -> Option<usize> {
        let slot = self.m_get(M_SHARED_PLACE, id)?;
        (slot & STALE_SLOT == 0).then_some(slot as usize)
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn capture_axis(&mut self, id: u32, planar: bool, out: &mut ChunkOutput, counted: bool) {
        self.wake_placements(id);
        let body = self.rec_body.as_slice();
        let mut flags = if planar { AXIS_FLAG_PLANAR } else { 0 };
        let pt = match parse_opt_ref_at(body, 0) {
            RefAttr::Valid(p) => p,
            _ => {
                if !counted { out.truncated_record_count += 1; }
                self.put_axis(id, 0, 0, 0, flags | AXIS_FLAG_REFUSED);
                return;
            }
        };
        let mut opt_dir = |slot| match top_level_attr(body, slot) {
            Some(tok) => match parse_opt_ref(tok) {
                RefAttr::Valid(r) => r,
                RefAttr::Absent => 0,
                RefAttr::Refused => { flags |= AXIS_FLAG_REFUSED; 0 }
            },
            None => { flags |= AXIS_FLAG_REFUSED; 0 }
        };
        let (ax, rd) = if planar { (0, opt_dir(1)) } else { (opt_dir(1), opt_dir(2)) };
        if (flags & AXIS_FLAG_REFUSED) != 0 && !counted { out.truncated_record_count += 1; }
        self.put_axis(id, pt, ax, rd, flags);
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn capture_local_placement(&mut self, id: u32, out: &mut ChunkOutput, mut counted: bool) {
        let body = self.rec_body.as_slice();
        let (parent, axis, refused) = match (parse_opt_ref_at(body, 0), parse_opt_ref_at(body, 1)) {
            (RefAttr::Valid(p), RefAttr::Valid(a)) => (p, a, false),
            (RefAttr::Absent, RefAttr::Valid(a)) => (0, a, false),
            _ => (0, 0, true),
        };
        if refused && !counted {
            out.truncated_record_count += 1;
            counted = true;
        }
        // Remove the retry keys while the old axis is still available.
        let pending = self.m_get(M_PENDING_PLACE, id).is_some();
        if pending { self.forget_pending(id); }
        let shared = self.m_get(M_SHARED_PLACE, id);
        if let Some(slot) = shared {
            self.forget_shared_inputs(id);
            self.m_put(M_SHARED_PLACE, id, slot | STALE_SLOT);
        }
        self.store_placement(id, parent, axis, counted);
        // Only a new STEP definition resets the previous omission here.
        // Its presence still requests a retry, even for a non-root replacement.
        let omitted = self.maps[M_OMITTED_SHARED].remove(&id).is_some();
        if pending || shared.is_some() || omitted || (parent == 0 && axis != 0) {
            self.queue_placement(id, 0, out, counted);
        }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn parse_slab_vec3(&self, is_dir: bool, id: u32) -> Option<[f64; 3]> {
        let (map, pairs, slab) = if is_dir {
            (M_DIR_SPANS, V_DIR_PAIRS, self.dir_slab.as_slice())
        } else {
            (M_POINT_SPANS, V_POINT_PAIRS, self.point_slab.as_slice())
        };
        let (s, e) = self.get_pair(map, pairs, id)?;
        parse_vec3_body(slab.get(s as usize..e as usize)?)
    }

    /// Return the input to retry, including present but refused coordinate leaves.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn local_affine_for_axis(&self, axis_id: u32, out: &mut [f64; 12]) -> Result<(), u32> {
        if axis_id == 0 { return Err(axis_id); }
        let slot = self.m_get(M_AXES, axis_id).ok_or(axis_id)?;
        let base = (slot as usize) * 4;
        let Some(&[pt_id, ax_id, rd_id, flags]) = self.v(V_AXIS_QUADS).get(base..base + 4) else {
            return Err(axis_id);
        };
        if (flags & AXIS_FLAG_REFUSED) != 0 || pt_id == 0 { return Err(axis_id); }
        let origin = self.parse_slab_vec3(false, pt_id).ok_or(pt_id)?;
        let planar = (flags & AXIS_FLAG_PLANAR) != 0;
        let axis = if planar || ax_id == 0 { None } else {
            Some(self.parse_slab_vec3(true, ax_id).ok_or(ax_id)?)
        };
        let ref_dir = if rd_id == 0 { None } else {
            Some(self.parse_slab_vec3(true, rd_id).ok_or(rd_id)?)
        };
        *out = build_axis2_affine(origin, axis, ref_dir, planar);
        if out.iter().all(|v| v.is_finite()) { Ok(()) } else { Err(axis_id) }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn step_placement(&self, cur: u32, out: &mut [f64; 12]) -> Option<u32> {
        if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, cur) {
            if parent != cur && self.local_affine_for_axis(axis_id, out).is_ok() { return Some(parent); }
        }
        self.get_shared_placement(cur, out).filter(|&p| p != cur)
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn is_shared_settled(&self, pid: u32) -> bool {
        // An omission deduplicates loss reports, never a retry of a definition.
        self.shared_slot(pid).is_some()
    }

    /// Continue at the first missing parent without replaying the child chain.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn follow_placement(&self, mut cur: u32, acc: &mut [f64; 12]) -> u32 {
        let mut mat = [0.0; 12];
        for _ in 0..MAX_PLACEMENT_HOPS {
            if cur == 0 { break; }
            let Some(parent) = self.step_placement(cur, &mut mat) else { break; };
            compose_affine_into(&mat, acc);
            cur = parent;
        }
        cur
    }

    /// Each request is a missing placement, the partial affine below it and
    /// the original first point and box. Unknown points never become zeros.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn resolve_late_products(&self, requests: &[f64]) -> Vec<f32> {
        if !requests.len().is_multiple_of(PENDING_STRIDE) || requests.len() / PENDING_STRIDE > MAX_REPLAY_BATCH {
            return Vec::new();
        }
        let mut result = vec![f32::NAN; requests.len() / PENDING_STRIDE * 12];
        for (input, row) in requests.chunks_exact(PENDING_STRIDE).zip(result.chunks_exact_mut(12)) {
            let parent = input[0] as u32;
            if parent == 0 || f64::from(parent) != input[0] { continue; }
            let mut acc = IDENTITY_AFFINE;
            acc.copy_from_slice(&input[1..13]);
            if self.follow_placement(parent, &mut acc) != 0 { continue; }
            let origin = [acc[3] as f32, acc[7] as f32, acc[11] as f32];
            if !origin.iter().all(|v| v.is_finite()) { continue; }
            row[..3].copy_from_slice(&origin);
            if let Some(points) = input[13..].first_chunk::<9>().filter(|p| p.iter().all(|v| v.is_finite())) {
                row[3..].copy_from_slice(&Self::placed_points(points, &acc));
            }
        }
        result
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn resolve_chunk_products(&mut self, out: &mut ChunkOutput) {
        self.promote_shared_placements(out);
        for p in self.v(V_PRODUCTS).chunks_exact(PROD_STRIDE) {
            let &[pid, rgba, place, rep, s_lo, s_hi, rlen, flags] = p else { continue; };
            // A missing or refused ObjectPlacement has no parent to look up. Keep
            // the product's own id until its mesh supplies bounds (#14994).
            let mut acc = IDENTITY_AFFINE;
            let mut unresolved = if place == 0 { pid } else { self.follow_placement(place, &mut acc) };
            // prodRepMapIds is an optional single-pass hint; missing or evicted
            // representation hints do not lose the product or its block span,
            // and real record defects are already counted when parsed (#15083).
            let (rep_map_id, items) = self.resolve_rep_hint(rep, flags & PRODUCT_MEMBER != 0).unwrap_or_default();
            let (mut fx, mut fy, mut fz) = (acc[3] as f32, acc[7] as f32, acc[11] as f32);
            if !(fx.is_finite() && fy.is_finite() && fz.is_finite()) {
                if unresolved == 0 { unresolved = if place != 0 { place } else { pid }; }
                (fx, fy, fz) = (0.0, 0.0, 0.0);
            }
            let mut points = [f32::NAN; 9];
            if let Some(local) = self.local_points(items) {
                if unresolved == 0 {
                    points = Self::placed_points(&local, &acc);
                } else if unresolved != pid && out.pending_points.len() < MAX_PENDING_POINTS * PENDING_STRIDE
                    && [acc[3], acc[7], acc[11]].iter().all(|&v| (v as f32).is_finite())
                {
                    // At most 11 MiB of data per push. The public world-space
                    // column stays unknown until the missing chain resolves.
                    extend_f64(&mut out.pending_points, &[(out.prod_world_xyz.len() / 3) as f64]);
                    extend_f64(&mut out.pending_points, &acc);
                    extend_f64(&mut out.pending_points, &local);
                }
            }
            out.push_product([fx, fy, fz], points, [pid, rgba, unresolved, rep_map_id, s_lo, s_hi, rlen]);
        }
    }
}
