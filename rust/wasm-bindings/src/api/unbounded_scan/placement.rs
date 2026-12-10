// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunk-local placement resolution, 2D/3D `Axis2Placement` decoding, and
//! `Body` representation-map hints for [`super::UnboundedStreamScanner`].

use super::core::{
    UnboundedStreamScannerCore, MAX_PLACEMENT_HOPS, MAX_SHARED_PLACEMENTS, PROD_STRIDE,
};
use super::parse::{
    parse_opt_ref_at, parse_vec3_body, trim_step_trivia, unquoted_attr_slice, RefAttr,
    IDENTITY_AFFINE,
};
use super::wire::*;
use ifc_lite_geometry::placement::Axis2Placement;

const AXIS_FLAG_PLANAR: u32 = 1;
const AXIS_FLAG_REFUSED: u32 = 2;

const BODY_REP_PIPE: &[u8] = b"|Body|SweptSolid|Brep|CSG|Clipping|Tessellation|MappedRepresentation|SolidModel|Surface|SurfaceModel|SurfaceOrSolidModel|Surface3D|AdvancedSurface|SectionedSurface|AdvancedSweptSolid|AdvancedBrep|";

#[inline(never)]
fn in_pipe_list(haystack: &[u8], needle: &[u8]) -> bool {
    let mut i = 1usize;
    while i < haystack.len() {
        let mut j = i;
        while j < haystack.len() && haystack[j] != b'|' { j += 1; }
        if &haystack[i..j] == needle { return true; }
        i = j + 1;
    }
    false
}

#[inline(never)]
fn eq_ascii_lower(a: &[u8], lower: &[u8]) -> bool {
    if a.len() != lower.len() { return false; }
    for (&x, &y) in a.iter().zip(lower.iter()) {
        if x.to_ascii_lowercase() != y { return false; }
    }
    true
}

/// True iff an `IfcShapeRepresentation` carries Body geometry (slot 1 identifier is
/// `'Body'` / `'Body-FallBack'`, or absent/blank with a body `RepresentationType`).
#[inline(never)]
pub(super) fn is_body_shape_rep(body: &[u8]) -> bool {
    if let Some(raw) = unquoted_attr_slice(body, 1) {
        let t = trim_step_trivia(raw);
        if !t.is_empty() {
            return eq_ascii_lower(t, b"body") || eq_ascii_lower(t, b"body-fallback");
        }
    }
    match unquoted_attr_slice(body, 2).map(trim_step_trivia) {
        Some(t) if !t.is_empty() => in_pipe_list(BODY_REP_PIPE, t),
        _ => true,
    }
}

/// Build an orthonormal 3x4 affine matrix via the canonical [`Axis2Placement::matrix`] frame.
#[inline(never)]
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

#[inline(never)]
fn compose_affine(p: &[f64; 12], l: &[f64; 12]) -> [f64; 12] {
    let mut out = [0.0f64; 12];
    for r in 0..3 {
        let pr = r * 4;
        for c in 0..3 {
            out[pr + c] = p[pr] * l[c] + p[pr + 1] * l[4 + c] + p[pr + 2] * l[8 + c];
        }
        out[pr + 3] = p[pr] * l[3] + p[pr + 1] * l[7] + p[pr + 2] * l[11] + p[pr + 3];
    }
    out
}

impl UnboundedStreamScannerCore {
    #[inline(never)]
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

    /// Insert or update a shared placement. Returns `2` when newly inserted,
    /// `1` when an existing ID was updated in place, or `0` when at capacity.
    #[inline(never)]
    pub(super) fn insert_shared_placement(&mut self, id: u32, parent: u32, mat: &[f64]) -> u8 {
        if let Some(slot) = self.m_get(M_SHARED_PLACE, id) {
            let idx = slot as usize;
            if let Some(p) = self.vm(V_SHARED_PARENTS).get_mut(idx) { *p = parent; }
            if let Some(dst) = self.shared_place_mats.get_mut(idx * 12..idx * 12 + 12) {
                dst.copy_from_slice(mat);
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

    /// Record a unique omitted shared placement once across chunks; returns `true` on first omission.
    #[inline(never)]
    pub(super) fn record_omitted_shared_placement(&mut self, pid: u32) -> bool {
        if self.m_get(M_OMITTED_SHARED, pid).is_some() { return false; }
        if self.m(M_OMITTED_SHARED).len() < MAX_SHARED_PLACEMENTS {
            self.m_put(M_OMITTED_SHARED, pid, 1);
        }
        true
    }

    #[inline(never)]
    fn get_shared_placement(&self, id: u32) -> Option<(u32, [f64; 12])> {
        let slot = self.m_get(M_SHARED_PLACE, id)? as usize;
        let slice = self.shared_place_mats.get(slot * 12..slot * 12 + 12)?;
        let mut m = [0.0f64; 12];
        m.copy_from_slice(slice);
        Some((*self.v(V_SHARED_PARENTS).get(slot)?, m))
    }

    #[inline(never)]
    pub(super) fn capture_axis(&mut self, id: u32, planar: bool) {
        let body = self.rec_body.as_slice();
        let mut flags = if planar { AXIS_FLAG_PLANAR } else { 0 };
        let pt = match parse_opt_ref_at(body, 0) {
            RefAttr::Valid(p) => p,
            _ => { self.put_axis(id, 0, 0, 0, flags | AXIS_FLAG_REFUSED); return; }
        };
        let mut opt_dir = |slot| match parse_opt_ref_at(body, slot) {
            RefAttr::Valid(r) => r,
            RefAttr::Absent => 0,
            RefAttr::Refused => { flags |= AXIS_FLAG_REFUSED; 0 }
        };
        let (ax, rd) = if planar { (0, opt_dir(1)) } else { (opt_dir(1), opt_dir(2)) };
        self.put_axis(id, pt, ax, rd, flags);
    }

    #[inline(never)]
    pub(super) fn capture_local_placement(&mut self, id: u32) {
        let body = self.rec_body.as_slice();
        let parent = match parse_opt_ref_at(body, 0) {
            RefAttr::Valid(p) => p,
            RefAttr::Absent => 0,
            RefAttr::Refused => { self.put_pair(M_PLACEMENTS, V_PLACE_PAIRS, id, 0, 0); return; }
        };
        let rel = match parse_opt_ref_at(body, 1) {
            RefAttr::Valid(r) => r,
            _ => { self.put_pair(M_PLACEMENTS, V_PLACE_PAIRS, id, 0, 0); return; }
        };
        self.put_pair(M_PLACEMENTS, V_PLACE_PAIRS, id, parent, rel);
        if parent == 0 { self.v_push(V_SPATIAL_PLACE_IDS, id); }
    }

    #[inline(never)]
    fn parse_slab_vec3(&self, map: usize, pairs: usize, slab: &[u8], id: u32) -> Option<[f64; 3]> {
        let (s, e) = self.get_pair(map, pairs, id)?;
        parse_vec3_body(slab.get(s as usize..e as usize)?)
    }

    #[inline(never)]
    fn local_affine_for_axis(&self, axis_id: u32) -> Option<[f64; 12]> {
        if axis_id == 0 { return None; }
        let slot = (self.m_get(M_AXES, axis_id)? as usize) * 4;
        let &[pt_id, ax_id, rd_id, flags] = self.v(V_AXIS_QUADS).get(slot..slot + 4)? else { return None; };
        if (flags & AXIS_FLAG_REFUSED) != 0 || pt_id == 0 { return None; }
        let origin = self.parse_slab_vec3(M_POINT_SPANS, V_POINT_PAIRS, &self.point_slab, pt_id)?;
        let planar = (flags & AXIS_FLAG_PLANAR) != 0;
        let axis = if planar || ax_id == 0 { None } else { Some(self.parse_slab_vec3(M_DIR_SPANS, V_DIR_PAIRS, &self.dir_slab, ax_id)?) };
        let ref_dir = if rd_id == 0 { None } else { Some(self.parse_slab_vec3(M_DIR_SPANS, V_DIR_PAIRS, &self.dir_slab, rd_id)?) };
        let mat = build_axis2_affine(origin, axis, ref_dir, planar);
        mat.iter().all(|v| v.is_finite()).then_some(mat)
    }

    #[inline(never)]
    fn resolve_rep_map_id(&self, prod_rep_id: u32) -> u32 {
        let Some((rs, re)) = self.get_pair(M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, prod_rep_id) else { return 0; };
        let Some(reps) = self.v(V_PROD_SHAPE_REPS).get(rs as usize..re as usize) else { return 0; };
        for &sr in reps {
            if let Some((is, ie)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr) {
                if let Some(items) = self.v(V_SHAPE_REP_ITEMS).get(is as usize..ie as usize) {
                    for &item in items {
                        if let Some(rm) = self.m_get(M_MAPPED_ITEMS, item) { return rm; }
                    }
                }
            }
        }
        0
    }

    #[inline(never)]
    fn step_placement(&self, cur: u32) -> Option<(u32, [f64; 12])> {
        if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, cur) {
            if parent != cur {
                if let Some(m) = self.local_affine_for_axis(axis_id) { return Some((parent, m)); }
            }
        }
        self.get_shared_placement(cur).filter(|&(p, _)| p != cur)
    }

    #[inline(never)]
    pub(super) fn resolve_chunk_products(&mut self, out: &mut ChunkOutput) {
        self.m_clear(M_CONTAIN);
        let n_place = self.v(V_PLACE_PAIRS).len() / 2;
        for slot in 0..n_place {
            if let Some(&parent) = self.v(V_PLACE_PAIRS).get(slot * 2) {
                if parent != 0 { self.inc_contain(parent, 1); }
            }
        }
        let mut promote = std::mem::take(self.vm(V_SCRATCH_REFS));
        promote.clear();
        extend_u32(&mut promote, self.v(V_SPATIAL_PLACE_IDS));
        map_keys_ge(self.m(M_CONTAIN), 2, &mut promote);
        self.m_clear(M_CONTAIN);
        sort_u32(&mut promote);
        let mut prev_pid = 0u32;
        for &pid in &promote {
            if pid == prev_pid { continue; }
            prev_pid = pid;
            if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, pid) {
                if let Some(mat) = self.local_affine_for_axis(axis_id) {
                    let res = self.insert_shared_placement(pid, parent, &mat);
                    if res == 2 {
                        out.push(COL_SHARED_PLACE_IDS, pid);
                        out.push(COL_SHARED_PLACE_PARENTS, parent);
                        extend_f64(&mut out.shared_place_mats, &mat);
                    } else if res == 0 && self.record_omitted_shared_placement(pid) {
                        out.truncated_record_count += 1;
                    }
                }
            }
        }
        promote.clear();
        *self.vm(V_SCRATCH_REFS) = promote;
        for p in self.v(V_PRODUCTS).chunks_exact(PROD_STRIDE) {
            let &[pid, rgba, place, rep, s_lo, s_hi, rlen, refused] = p else { continue; };
            let (mut cur, mut acc, mut unresolved) = (place, IDENTITY_AFFINE, if refused != 0 { pid } else { 0u32 });
            if unresolved == 0 {
                for _ in 0..MAX_PLACEMENT_HOPS {
                    if cur == 0 { break; }
                    let Some((parent, mat)) = self.step_placement(cur) else { unresolved = cur; break; };
                    acc = compose_affine(&mat, &acc);
                    cur = parent;
                }
                if unresolved == 0 && cur != 0 { unresolved = cur; }
            }
            let rep_map_id = self.resolve_rep_map_id(rep);
            let (mut fx, mut fy, mut fz) = (acc[3] as f32, acc[7] as f32, acc[11] as f32);
            if !(fx.is_finite() && fy.is_finite() && fz.is_finite()) {
                if unresolved == 0 { unresolved = if place != 0 { place } else { pid }; }
                (fx, fy, fz) = (0.0, 0.0, 0.0);
            }
            out.push_product([fx, fy, fz], [pid, rgba, unresolved, rep_map_id, s_lo, s_hi, rlen]);
        }
    }
}
