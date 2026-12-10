// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunk-local placement resolution, 2D/3D `Axis2Placement` decoding, and
//! `Body` representation-map hints for [`super::UnboundedStreamScanner`].

use super::core::{
    UnboundedStreamScannerCore, MAX_PLACEMENT_HOPS, MAX_SHARED_PLACEMENTS, M_AXES, M_CONTAIN,
    M_DIR_SPANS, M_MAPPED_ITEMS, M_OMITTED_SHARED, M_PLACEMENTS, M_POINT_SPANS, M_PROD_SHAPES,
    M_SHAPE_REPS, M_SHARED_PLACE, PROD_STRIDE, V_AXIS_QUADS, V_DIR_PAIRS, V_PLACE_PAIRS,
    V_POINT_PAIRS, V_PRODUCTS, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS, V_SCRATCH_REFS,
    V_SHAPE_REP_ITEMS, V_SHAPE_REP_PAIRS, V_SHARED_PARENTS, V_SPATIAL_PLACE_IDS,
};
use super::parse::{
    parse_opt_ref_at, parse_vec3_body, trim_step_trivia, unquoted_attr_slice, RefAttr,
    IDENTITY_AFFINE,
};
use super::wire::*;
use ifc_lite_geometry::placement::Axis2Placement;

const AXIS_FLAG_PLANAR: u32 = 1;
const AXIS_FLAG_REFUSED: u32 = 2;

const BODY_REP_TYPES: &[&[u8]] = &[
    b"Body", b"SweptSolid", b"Brep", b"CSG", b"Clipping", b"Tessellation",
    b"MappedRepresentation", b"SolidModel", b"Surface", b"SurfaceModel",
    b"SurfaceOrSolidModel", b"Surface3D", b"AdvancedSurface",
    b"SectionedSurface", b"AdvancedSweptSolid", b"AdvancedBrep",
];

/// True iff an `IfcShapeRepresentation` carries Body geometry (slot 1 identifier is
/// `'Body'` / `'Body-FallBack'`, or absent/blank with a body `RepresentationType`).
#[inline(never)]
pub(super) fn is_body_shape_rep(body: &[u8]) -> bool {
    if let Some(raw) = unquoted_attr_slice(body, 1) {
        let t = trim_step_trivia(raw);
        if !t.is_empty() {
            return t.eq_ignore_ascii_case(b"Body") || t.eq_ignore_ascii_case(b"Body-FallBack");
        }
    }
    match unquoted_attr_slice(body, 2).map(trim_step_trivia) {
        Some(t) if !t.is_empty() => BODY_REP_TYPES.contains(&t),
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
        if let Some(&slot) = self.maps[M_AXES].get(&id) {
            let base = (slot as usize) * 4;
            self.vecs[V_AXIS_QUADS][base..base + 4].copy_from_slice(&[pt, ax, rd, flags]);
            return;
        }
        let slot = (self.vecs[V_AXIS_QUADS].len() / 4) as u32;
        self.vecs[V_AXIS_QUADS].extend_from_slice(&[pt, ax, rd, flags]);
        self.maps[M_AXES].insert(id, slot);
    }

    /// Insert or update a shared placement. Returns `2` when newly inserted,
    /// `1` when an existing ID was updated in place, or `0` when at capacity.
    #[inline(never)]
    pub(super) fn insert_shared_placement(&mut self, id: u32, parent: u32, mat: &[f64]) -> u8 {
        if let Some(&slot) = self.maps[M_SHARED_PLACE].get(&id) {
            let idx = slot as usize;
            self.vecs[V_SHARED_PARENTS][idx] = parent;
            self.shared_place_mats[idx * 12..idx * 12 + 12].copy_from_slice(mat);
            return 1;
        }
        if self.maps[M_SHARED_PLACE].len() >= MAX_SHARED_PLACEMENTS {
            return 0;
        }
        let slot = self.vecs[V_SHARED_PARENTS].len() as u32;
        self.vecs[V_SHARED_PARENTS].push(parent);
        self.shared_place_mats.extend_from_slice(mat);
        self.maps[M_SHARED_PLACE].insert(id, slot);
        2
    }

    /// Record a unique omitted shared placement once across chunks; returns `true` on first omission.
    #[inline(never)]
    pub(super) fn record_omitted_shared_placement(&mut self, pid: u32) -> bool {
        if self.maps[M_OMITTED_SHARED].contains_key(&pid) { return false; }
        if self.maps[M_OMITTED_SHARED].len() < MAX_SHARED_PLACEMENTS {
            self.maps[M_OMITTED_SHARED].insert(pid, 1);
        }
        true
    }

    #[inline(never)]
    fn get_shared_placement(&self, id: u32) -> Option<(u32, [f64; 12])> {
        let slot = *self.maps[M_SHARED_PLACE].get(&id)? as usize;
        let mut m = [0.0f64; 12];
        m.copy_from_slice(&self.shared_place_mats[slot * 12..slot * 12 + 12]);
        Some((self.vecs[V_SHARED_PARENTS][slot], m))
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
        if parent == 0 { self.vecs[V_SPATIAL_PLACE_IDS].push(id); }
    }

        #[inline(never)]
    fn parse_slab_vec3(&self, map: usize, pairs: usize, slab: &[u8], id: u32) -> Option<[f64; 3]> {
        let (s, e) = self.get_pair(map, pairs, id)?;
        parse_vec3_body(&slab[s as usize..e as usize])
    }

        #[inline(never)]
    fn local_affine_for_axis(&self, axis_id: u32) -> Option<[f64; 12]> {
        if axis_id == 0 { return None; }
        let slot = (*self.maps[M_AXES].get(&axis_id)? as usize) * 4;
        let (pt_id, ax_id, rd_id, flags) = (
            self.vecs[V_AXIS_QUADS][slot],
            self.vecs[V_AXIS_QUADS][slot + 1],
            self.vecs[V_AXIS_QUADS][slot + 2],
            self.vecs[V_AXIS_QUADS][slot + 3],
        );
        if (flags & AXIS_FLAG_REFUSED) != 0 || pt_id == 0 { return None; }
        let origin = self.parse_slab_vec3(M_POINT_SPANS, V_POINT_PAIRS, &self.point_slab, pt_id)?;
        let planar = (flags & AXIS_FLAG_PLANAR) != 0;
        let axis = if planar || ax_id == 0 { None } else { Some(self.parse_slab_vec3(M_DIR_SPANS, V_DIR_PAIRS, &self.dir_slab, ax_id)?) };
        let ref_dir = if rd_id == 0 { None } else { Some(self.parse_slab_vec3(M_DIR_SPANS, V_DIR_PAIRS, &self.dir_slab, rd_id)?) };
        let mat = build_axis2_affine(origin, axis, ref_dir, planar);
        for v in mat {
            if !v.is_finite() { return None; }
        }
        Some(mat)
    }

        #[inline(never)]
    fn resolve_rep_map_id(&self, prod_rep_id: u32) -> u32 {
        let Some((rs, re)) = self.get_pair(M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, prod_rep_id) else { return 0; };
        for &sr in &self.vecs[V_PROD_SHAPE_REPS][rs as usize..re as usize] {
            if let Some((is, ie)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr) {
                for &item in &self.vecs[V_SHAPE_REP_ITEMS][is as usize..ie as usize] {
                    if let Some(&rm) = self.maps[M_MAPPED_ITEMS].get(&item) { return rm; }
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
        // Reuse M_CONTAIN (already flushed & cleared) as parent_counts and V_SCRATCH_REFS as promote list.
        self.maps[M_CONTAIN].clear();
        let n_place = self.vecs[V_PLACE_PAIRS].len() / 2;
        for slot in 0..n_place {
            let parent = self.vecs[V_PLACE_PAIRS][slot * 2];
            if parent != 0 { self.inc_contain(parent, 1); }
        }
        let mut promote = std::mem::take(&mut self.vecs[V_SCRATCH_REFS]);
        promote.clear();
        promote.extend_from_slice(&self.vecs[V_SPATIAL_PLACE_IDS]);
        for (&pid, &cnt) in &self.maps[M_CONTAIN] {
            if cnt >= 2 && self.maps[M_PLACEMENTS].contains_key(&pid) { promote.push(pid); }
        }
        self.maps[M_CONTAIN].clear();
        promote.sort_unstable();
        promote.dedup();
        for &pid in &promote {
            if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, pid) {
                if let Some(mat) = self.local_affine_for_axis(axis_id) {
                    let res = self.insert_shared_placement(pid, parent, &mat);
                    if res == 2 {
                        out.push(COL_SHARED_PLACE_IDS, pid);
                        out.push(COL_SHARED_PLACE_PARENTS, parent);
                        out.shared_place_mats.extend_from_slice(&mat);
                    } else if res == 0 && self.record_omitted_shared_placement(pid) {
                        out.truncated_record_count += 1;
                    }
                }
            }
        }
        promote.clear();
        self.vecs[V_SCRATCH_REFS] = promote;
        for p in self.vecs[V_PRODUCTS].chunks_exact(PROD_STRIDE) {
            let (mut cur, mut acc, mut unresolved) = (p[2], IDENTITY_AFFINE, if p[7] != 0 { p[0] } else { 0u32 });
            if unresolved == 0 {
                for _ in 0..MAX_PLACEMENT_HOPS {
                    if cur == 0 { break; }
                    let Some((parent, mat)) = self.step_placement(cur) else { unresolved = cur; break; };
                    acc = compose_affine(&mat, &acc);
                    cur = parent;
                }
                if unresolved == 0 && cur != 0 { unresolved = cur; }
            }
            let rep_map_id = self.resolve_rep_map_id(p[3]);
            let (mut fx, mut fy, mut fz) = (acc[3] as f32, acc[7] as f32, acc[11] as f32);
            if !(fx.is_finite() && fy.is_finite() && fz.is_finite()) {
                if unresolved == 0 { unresolved = if p[2] != 0 { p[2] } else { p[0] }; }
                (fx, fy, fz) = (0.0, 0.0, 0.0);
            }
            out.prod_world_xyz.extend_from_slice(&[fx, fy, fz]);
            for (c, v) in [
                (COL_PROD_IDS, p[0]), (COL_PROD_RGBA8, p[1]),
                (COL_PROD_UNRESOLVED_PARENT, unresolved), (COL_PROD_REP_MAP_IDS, rep_map_id),
                (COL_PROD_START_LO, p[4]), (COL_PROD_START_HI, p[5]), (COL_PROD_LENS, p[6]),
            ] { out.push(c, v); }
        }
    }
}
