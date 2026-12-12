// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunk-local placement resolution, 2D/3D `Axis2Placement` decoding, and
//! `Body` representation-map hints for [`super::UnboundedStreamScanner`].

use super::core::{
    UnboundedStreamScannerCore, MAX_PLACEMENT_HOPS, MAX_SHARED_PLACEMENTS, PROD_STRIDE,
};
use super::parse::{
    decoded_attr, parse_opt_ref, parse_opt_ref_at, parse_vec3_body, top_level_attr,
    RefAttr, IDENTITY_AFFINE,
};
use super::wire::*;
use ifc_lite_core::{slot::IfcRepresentation, IfcType};
use ifc_lite_geometry::placement::Axis2Placement;

const AXIS_FLAG_PLANAR: u32 = 1;
const AXIS_FLAG_REFUSED: u32 = 2;
// A replacement keeps its slot reserved while its new dependencies are
// unresolved. Slots are bounded by MAX_SHARED_PLACEMENTS (65,536).
pub(super) const STALE_SLOT: u32 = 1 << 31;
// Keep all 30 item-offset bits. A zero tag marks a legacy list.
// Excluded shapes use (0, 0), which has no items and cannot win.
pub(super) const REP_ROLE_SHIFT: u32 = 30;
const REP_OFFSET_MASK: u32 = (1 << REP_ROLE_SHIFT) - 1;
const LEGACY: u32 = 0;
const DIRECT: u32 = 1;
const MAPPED: u32 = 2;
const FALLBACK: u32 = 3;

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

/// On clipping, preserve the strongest role still possible from the other
/// label. Never use a partial spelling to admit or exclude a representation.
pub(super) fn body_shape_rep_role(body: &[u8], clipped: &[u32], truncated: bool) -> (Option<u32>, bool) {
    // A cut before the identifier can conceal a primary. A complete $
    // establishes that this representation is not a primary Body.
    let label = |slot| {
        if truncated && top_level_attr(body, slot).is_none() { None }
        else { decoded_attr(body, slot, clipped) }
    };
    let identifier = label(IfcRepresentation::REPRESENTATION_IDENTIFIER.index());
    let rep_type = label(IfcRepresentation::REPRESENTATION_TYPE.index());
    let id = identifier.as_deref().unwrap_or("Body").trim().as_bytes();
    let ty = rep_type.as_deref().map(|v| v.trim().as_bytes());
    (body_role(id, ty), identifier.is_none() || rep_type.is_none())
}

/// Classify the labels before assigning a tier, as in Select::Meshed.
#[inline(never)]
fn body_role(id: &[u8], ty: Option<&[u8]>) -> Option<u32> {
    let named = |name: &[u8]| id.eq_ignore_ascii_case(name);
    if named(b"Clearance") || named(b"Box") || named(b"Reference") { return None; }
    let primary = named(b"Body");
    let fallback = named(b"Body-FallBack");
    let role = if primary { DIRECT } else if fallback { FALLBACK } else { LEGACY };
    let Some(raw_ty) = ty else { return Some(role); };
    let eff_ty = if !raw_ty.is_empty() {
        raw_ty
    } else if primary || fallback {
        b"Body"
    } else if named(b"Surface") {
        b"Surface"
    } else {
        id
    };
    if !eff_ty.is_empty() && !in_pipe_list(BODY_REP_PIPE, eff_ty) { return None; }
    if primary && eff_ty == b"MappedRepresentation" { return Some(MAPPED); }
    if named(b"Axis") || named(b"FootPrint") || named(b"Lighting")
        || named(b"Annotation") || named(b"Profile") || named(b"CoG")
    {
        return (!raw_ty.is_empty() && raw_ty != b"MappedRepresentation").then_some(LEGACY);
    }
    Some(role)
}

/// Whether `ty` is drawable under `tiers::Tiers::predict` (`IfcMappedItem`, builtin processor, or member face).
#[inline(never)]
pub(super) fn is_drawable_rep_item(ty: &IfcType) -> bool {
    matches!(
        ty,
        IfcType::IfcMappedItem
            | IfcType::IfcExtrudedAreaSolid | IfcType::IfcExtrudedAreaSolidTapered
            | IfcType::IfcTriangulatedFaceSet | IfcType::IfcTriangulatedIrregularNetwork
            | IfcType::IfcPolygonalFaceSet | IfcType::IfcFacetedBrep | IfcType::IfcFacetedBrepWithVoids
            | IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult
            | IfcType::IfcSweptDiskSolid | IfcType::IfcRevolvedAreaSolid
            | IfcType::IfcSurfaceCurveSweptAreaSolid | IfcType::IfcFixedReferenceSweptAreaSolid
            | IfcType::IfcSectionedSolidHorizontal | IfcType::IfcAdvancedBrep | IfcType::IfcAdvancedBrepWithVoids
            | IfcType::IfcBSplineSurfaceWithKnots | IfcType::IfcRationalBSplineSurfaceWithKnots
            | IfcType::IfcShellBasedSurfaceModel | IfcType::IfcFaceBasedSurfaceModel
            | IfcType::IfcBlock | IfcType::IfcSphere | IfcType::IfcCsgSolid
            | IfcType::IfcAlignment | IfcType::IfcEdge | IfcType::IfcEdgeCurve | IfcType::IfcOrientedEdge
            | IfcType::IfcFaceSurface | IfcType::IfcAdvancedFace | IfcType::IfcSurfaceOfLinearExtrusion
            | IfcType::IfcCurveBoundedPlane | IfcType::IfcRectangularTrimmedSurface | IfcType::IfcCurveBoundedSurface
            | IfcType::IfcFace | IfcType::IfcFaceOuterBound | IfcType::IfcFaceBound
            | IfcType::IfcClosedShell | IfcType::IfcOpenShell
    )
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

    /// Insert or update a shared placement. Returns `2` when new or replaced,
    /// `1` when an existing ID was updated in place, or `0` when at capacity.
    #[inline(never)]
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
    #[inline(never)]
    pub(super) fn record_omitted_shared_placement(&mut self, pid: u32) -> bool {
        if self.m_get(M_OMITTED_SHARED, pid).is_some() { return false; }
        if self.m(M_OMITTED_SHARED).len() < MAX_SHARED_PLACEMENTS {
            self.m_put(M_OMITTED_SHARED, pid, 1);
        }
        true
    }

    #[inline(never)]
    fn get_shared_placement(&self, id: u32, out: &mut [f64; 12]) -> Option<u32> {
        let slot = self.shared_slot(id)?;
        out.copy_from_slice(self.shared_place_mats.get(slot * 12..slot * 12 + 12)?);
        self.v(V_SHARED_PARENTS).get(slot).copied()
    }

    fn shared_slot(&self, id: u32) -> Option<usize> {
        let slot = self.m_get(M_SHARED_PLACE, id)?;
        (slot & STALE_SLOT == 0).then_some(slot as usize)
    }

    #[inline(never)]
    pub(super) fn capture_axis(&mut self, id: u32, planar: bool) {
        self.wake_placements(id);
        let body = self.rec_body.as_slice();
        let mut flags = if planar { AXIS_FLAG_PLANAR } else { 0 };
        let pt = match parse_opt_ref_at(body, 0) {
            RefAttr::Valid(p) => p,
            _ => { self.put_axis(id, 0, 0, 0, flags | AXIS_FLAG_REFUSED); return; }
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
        self.put_axis(id, pt, ax, rd, flags);
    }

    #[inline(never)]
    pub(super) fn capture_local_placement(&mut self, id: u32, out: &mut ChunkOutput, counted: bool) {
        let body = self.rec_body.as_slice();
        let (parent, axis) = match (parse_opt_ref_at(body, 0), parse_opt_ref_at(body, 1)) {
            (RefAttr::Valid(p), RefAttr::Valid(a)) => (p, a),
            (RefAttr::Absent, RefAttr::Valid(a)) => (0, a),
            _ => (0, 0),
        };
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

    #[inline(never)]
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
    #[inline(never)]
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

    #[inline(never)]
    fn is_known_non_drawable(&self, id: u32) -> bool {
        self.m_get(M_POINT_SPANS, id).is_some()
            || self.m_get(M_DIR_SPANS, id).is_some()
            || self.m_get(M_AXES, id).is_some()
            || self.m_get(M_NON_DRAWABLE, id).is_some()
            || self.m_get(M_EVICTED_NON_DRAWABLE, id).is_some()
    }

    /// Some(0) is a known direct body or no eligible representation. None
    /// means a missing dependency could change which representation wins.
    #[inline(never)]
    fn resolve_rep_map_id(&self, prod_rep_id: u32) -> Option<u32> {
        let (rs, re) = self.get_pair(M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, prod_rep_id)?;
        if re == INCOMPLETE_LIST { return None; }
        let reps = self.v(V_PROD_SHAPE_REPS).get(rs as usize..re as usize)?;
        // At most 32 representations. Admission precedes drawability, so a
        // later point-only Body must also exclude an earlier legacy map.
        let has_primary = reps.iter().any(|&sr| {
            self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr)
                .is_some_and(|(start, _)| matches!(start >> REP_ROLE_SHIFT, DIRECT | MAPPED))
        });
        let (mut best_tier, mut best_map) = (4u32, 0u32);
        let mut unknown_tier = u32::MAX;
        for &sr in reps {
            if best_tier == DIRECT && best_map != 0 { break; }
            let Some((raw_s, ie)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr) else {
                // Even an already known fallback could be superseded by a Body.
                unknown_tier = DIRECT;
                continue;
            };
            let tier = match raw_s >> REP_ROLE_SHIFT {
                LEGACY if has_primary || ie == 0 => continue,
                LEGACY => FALLBACK, // No primary: both compete in document order.
                role => role,
            };
            if tier > best_tier || (tier == best_tier && best_map != 0) { continue; }
            if ie == INCOMPLETE_LIST {
                unknown_tier = unknown_tier.min(tier);
                continue;
            }
            let is = (raw_s & REP_OFFSET_MASK) as usize;
            let items = self.v(V_SHAPE_REP_ITEMS).get(is..ie as usize)?;
            for &item in items {
                if let Some(map) = self.m_get(M_DRAWABLE_ITEMS, item) {
                    best_tier = tier;
                    best_map = map;
                    if map != 0 { break; }
                } else if !self.is_known_non_drawable(item) {
                    unknown_tier = unknown_tier.min(tier);
                }
            }
        }
        // A map locks its tier in document order. Only earlier unknowns
        // in that tier, or unknowns in a stronger tier, can displace it.
        if unknown_tier <= best_tier {
            None
        } else {
            Some(best_map)
        }
    }

    #[inline(never)]
    fn step_placement(&self, cur: u32, out: &mut [f64; 12]) -> Option<u32> {
        if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, cur) {
            if parent != cur && self.local_affine_for_axis(axis_id, out).is_ok() { return Some(parent); }
        }
        self.get_shared_placement(cur, out).filter(|&p| p != cur)
    }

    #[inline(never)]
    pub(super) fn is_shared_settled(&self, pid: u32) -> bool {
        // An omission deduplicates loss reports, never a retry of a definition.
        self.shared_slot(pid).is_some()
    }

    #[inline(never)]
    pub(super) fn resolve_chunk_products(&mut self, out: &mut ChunkOutput) {
        self.promote_shared_placements(out);
        let mut mat = [0.0f64; 12];
        for p in self.v(V_PRODUCTS).chunks_exact(PROD_STRIDE) {
            let &[pid, rgba, place, rep, s_lo, s_hi, rlen, refused, counted] = p else { continue; };
            let (mut cur, mut acc, mut unresolved) = (place, IDENTITY_AFFINE, if refused != 0 { pid } else { 0u32 });
            if unresolved == 0 {
                for _ in 0..MAX_PLACEMENT_HOPS {
                    if cur == 0 { break; }
                    let Some(parent) = self.step_placement(cur, &mut mat) else { unresolved = cur; break; };
                    compose_affine_into(&mat, &mut acc);
                    cur = parent;
                }
                if unresolved == 0 && cur != 0 { unresolved = cur; }
            }
            let rep_map_id = self.resolve_rep_map_id(rep).unwrap_or_else(|| {
                if counted == 0 { out.truncated_record_count += 1; }
                0
            });
            let (mut fx, mut fy, mut fz) = (acc[3] as f32, acc[7] as f32, acc[11] as f32);
            if !(fx.is_finite() && fy.is_finite() && fz.is_finite()) {
                if unresolved == 0 { unresolved = if place != 0 { place } else { pid }; }
                (fx, fy, fz) = (0.0, 0.0, 0.0);
            }
            out.push_product([fx, fy, fz], [pid, rgba, unresolved, rep_map_id, s_lo, s_hi, rlen]);
        }
    }
}
