// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded representation lists and map hints for streamed products.

use super::core::UnboundedStreamScannerCore;
use super::parse::{decoded_attr, parse_ref_list_at, top_level_attr};
use super::wire::*;
use ifc_lite_core::{slot::{IfcProductDefinitionShape, IfcRepresentation}, IfcType};

// Each list uses two words. Pack the role and effective type above the
// count (at most 64), leaving the entire second word for the start offset
// or INCOMPLETE_LIST. Excluded shapes (0, 0) have no items or type flags.
const COUNT_BITS: u32 = 8;
const COUNT_MASK: u32 = (1 << COUNT_BITS) - 1;
const ROLE_MASK: u32 = 3;
const LEGACY: u32 = 0;
const DIRECT: u32 = 1;
const MAPPED: u32 = 2;
const FALLBACK: u32 = 3;
const DIRECT_TYPE: u32 = 1 << 2;
const MAPPED_TYPE: u32 = 1 << 3;
const UNKNOWN_TYPE: u32 = 1 << 4;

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
    let Some(raw_ty) = ty else { return Some(role | UNKNOWN_TYPE); };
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
    let mapped = eff_ty == b"MappedRepresentation";
    if primary { return Some(if mapped { MAPPED } else { DIRECT }); }
    let auxiliary = named(b"Axis") || named(b"FootPrint") || named(b"Lighting")
        || named(b"Annotation") || named(b"Profile") || named(b"CoG");
    if auxiliary && (raw_ty.is_empty() || mapped) { return None; }
    // An unlabeled shape can draw a solid without excluding mapped peers.
    let kind = if mapped { MAPPED_TYPE } else if eff_ty.is_empty() { 0 } else { DIRECT_TYPE };
    Some(role | kind)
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

pub(super) enum RepresentationList {
    Shapes,
    Items(u32),
}

impl UnboundedStreamScannerCore {
    #[inline(never)]
    pub(super) fn capture_ref_list(&mut self, id: u32, list: RepresentationList, counted: bool, out: &mut ChunkOutput) {
        let (slot, limit, map, pairs, items, tag) = match list {
            RepresentationList::Shapes => (IfcProductDefinitionShape::REPRESENTATIONS.index(),
                32, M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS, 0),
            RepresentationList::Items(role) => (IfcRepresentation::ITEMS.index(),
                64, M_SHAPE_REPS, V_SHAPE_REP_PAIRS,
                V_SHAPE_REP_ITEMS, role << COUNT_BITS),
        };
        let mut refs = std::mem::take(self.vm(V_SCRATCH_REFS));
        // DecodedEntity's shallow ID iterators skip refused members. The
        // streaming hint must retain that uncertainty until product emission.
        let refused = parse_ref_list_at(&self.rec_body, slot, &mut refs);
        if counted || refused || refs.len() > limit {
            if !counted { out.truncated_record_count += 1; }
            // Preserve the role but never let a later product use a partial list.
            self.put_pair(map, pairs, id, tag, INCOMPLETE_LIST);
        } else {
            let start = self.v(items).len() as u32;
            self.v_extend(items, &refs);
            self.put_pair(map, pairs, id, tag | refs.len() as u32, start);
        }
        *self.vm(V_SCRATCH_REFS) = refs;
    }

    #[inline(never)]
    fn is_known_non_drawable(&self, id: u32) -> bool {
        self.m_get(M_POINT_SPANS, id).is_some()
            || self.m_get(M_DIR_SPANS, id).is_some()
            || self.m_get(M_AXES, id).is_some()
            || self.m_get(M_NON_DRAWABLE, id).is_some()
            || self.m_get(M_EVICTED_NON_DRAWABLE, id).is_some()
    }

    // As in Tiers::indices, direct types exclude mapped peers before
    // drawability is tested. Primary Bodies have separate direct and mapped
    // tiers. Only the fallback tier can mix the two, with legacy shapes
    // participating only when no primary was admitted.
    fn fallback_types(&self, reps: &[u32]) -> (bool, u32) {
        let (mut primary, mut legacy, mut fallback) = (false, 0, 0);
        for &sr in reps {
            if let Some((packed, _)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr) {
                let class = packed >> COUNT_BITS;
                match class & ROLE_MASK {
                    LEGACY => legacy |= class,
                    FALLBACK => fallback |= class,
                    _ => primary = true,
                }
            }
        }
        (primary, if primary { fallback } else { fallback | legacy })
    }

    /// Some(0) is a known direct body or no eligible representation. None
    /// means a missing dependency could change which representation wins.
    #[inline(never)]
    pub(super) fn resolve_rep_map_id(&self, prod_rep_id: u32) -> Option<u32> {
        let (count, start) = self.get_pair(M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, prod_rep_id)?;
        if start == INCOMPLETE_LIST { return None; }
        let reps = self.v(V_PROD_SHAPE_REPS).get(start as usize..)?.get(..count as usize)?;
        let (has_primary, types) = self.fallback_types(reps);
        // The tier locks the first drawable item, even for a zero map ID.
        let (mut best_tier, mut best_map) = (4u32, 0u32);
        let mut unknown_tier = u32::MAX;
        for &sr in reps {
            if best_tier == DIRECT { break; }
            let Some((packed, start)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr) else {
                unknown_tier = DIRECT;
                continue;
            };
            let class = packed >> COUNT_BITS;
            let tier = match class & ROLE_MASK {
                LEGACY if has_primary => continue,
                LEGACY => FALLBACK,
                role => role,
            };
            if tier >= best_tier { continue; }
            let mapped = class & MAPPED_TYPE != 0;
            if mapped && types & DIRECT_TYPE != 0 { continue; }
            if start == INCOMPLETE_LIST {
                unknown_tier = unknown_tier.min(tier);
                continue;
            }
            let count = (packed & COUNT_MASK) as usize;
            let items = self.v(V_SHAPE_REP_ITEMS).get(start as usize..)?.get(..count)?;
            for &item in items {
                if let Some(map) = self.m_get(M_DRAWABLE_ITEMS, item) {
                    // Even a later clipped type could filter a mapped winner.
                    if mapped && types & UNKNOWN_TYPE != 0 { unknown_tier = unknown_tier.min(tier); }
                    best_tier = tier;
                    best_map = map;
                    break;
                } else if !self.is_known_non_drawable(item) {
                    unknown_tier = unknown_tier.min(tier);
                }
            }
        }
        (unknown_tier > best_tier).then_some(best_map)
    }
}
