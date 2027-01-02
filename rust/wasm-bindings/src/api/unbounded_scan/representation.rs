// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded representation lists and map hints for streamed products.

use super::core::UnboundedStreamScannerCore;
use super::parse::{decoded_attr, parse_f64_at, parse_opt_ref_at, parse_ref_list_at, top_level_attr, RefAttr};
use super::wire::*;
use ifc_lite_core::slot::{IfcGeometricRepresentationContext, IfcGeometricRepresentationSubContext,
    IfcProductDefinitionShape, IfcRepresentation, IfcRepresentationContext};
use ifc_lite_core::IfcType;

// Each list uses two words. Pack the role and effective type above the
// count (at most 64) or incomplete marker. The second word is the full
// start offset. A referenced context precedes the items in the same slab.
// Excluded shapes (0, 0) have no items or type flags.
const COUNT_BITS: u32 = 8;
const COUNT_MASK: u32 = (1 << COUNT_BITS) - 1;
const INCOMPLETE_LIST: u32 = COUNT_MASK;
const ROLE_MASK: u32 = 3;
const LEGACY: u32 = 0;
const DIRECT: u32 = 1;
const MAPPED: u32 = 2;
const FALLBACK: u32 = 3;
const DIRECT_TYPE: u32 = 1 << 2;
const MAPPED_TYPE: u32 = 1 << 3;
const UNKNOWN_TYPE: u32 = 1 << 4;
const HAS_CONTEXT: u32 = 1 << 5;
const CONDITIONAL: u32 = 1 << 6;

pub(super) enum Context {
    Model,
    Planar,
    Parent { id: u32, clipped: bool },
    Unknown,
}

impl Context {
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn uncertain(&self) -> bool {
        matches!(self, Self::Unknown | Self::Parent { clipped: true, .. })
    }
}

struct Shape<'a> {
    class: u32,
    items: Option<&'a [u32]>,
}

const BODY_REP_PIPE: &[u8] = b"|Body|SweptSolid|Brep|CSG|Clipping|Tessellation|MappedRepresentation|SolidModel|Surface|SurfaceModel|SurfaceOrSolidModel|Surface3D|AdvancedSurface|SectionedSurface|AdvancedSweptSolid|AdvancedBrep|";

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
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
#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn body_shape_rep_role(body: &[u8], clipped: &[u32], truncated: bool) -> (Option<u32>, bool) {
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
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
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

/// Items drawable for every product. A bare IfcFace requires a member check.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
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
    )
}

pub(super) enum RepresentationList {
    Shapes,
    Items(u32),
}

impl UnboundedStreamScannerCore {
    // Keep only local context data. Re-read the parent when resolving a
    // product so a replacement or a late definition takes effect immediately.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn capture_context(&mut self, id: u32, counted: bool, out: &mut ChunkOutput) {
        const LIMIT: usize = 16_384;
        if self.contexts.len() >= LIMIT && !self.contexts.contains_key(&id) {
            if !counted { out.truncated_record_count += 1; }
            return;
        }
        let context = self.read_context(counted);
        if context.uncertain() && !counted { out.truncated_record_count += 1; }
        self.contexts.insert(id, context);
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn read_context(&self, truncated: bool) -> Context {
        if self.rec_ifc_type == IfcType::IfcRepresentationContext { return Context::Model; }
        let body = &self.rec_body;
        let kind = decoded_attr(body, IfcRepresentationContext::CONTEXT_TYPE.index(), self.v(V_CLIPPED_STRINGS));
        if kind.as_deref().is_some_and(|s| s.trim().eq_ignore_ascii_case("Plan")) {
            return Context::Planar;
        }
        if self.rec_ifc_type == IfcType::IfcGeometricRepresentationContext {
            let slot = IfcGeometricRepresentationContext::COORDINATE_SPACE_DIMENSION.index();
            if parse_f64_at(body, slot) == Some(2.0) { return Context::Planar; }
            if kind.is_none() || (truncated && top_level_attr(body, slot).is_none()) { return Context::Unknown; }
            return Context::Model;
        }
        let slot = IfcGeometricRepresentationSubContext::PARENT_CONTEXT.index();
        if truncated && top_level_attr(body, slot).is_none() { return Context::Unknown; }
        match parse_opt_ref_at(body, slot) {
            RefAttr::Valid(id) => Context::Parent { id, clipped: kind.is_none() },
            RefAttr::Absent if kind.is_none() => Context::Unknown,
            RefAttr::Absent => Context::Model,
            RefAttr::Refused => Context::Unknown,
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn context_is_3d(&self, id: u32) -> Option<bool> {
        // ParentNoSub limits the canonical check to one parent, even on cycles.
        let local = self.contexts.get(&id)?;
        if let Context::Parent { id, .. } = local {
            let parent = self.contexts.get(id)?;
            // A planar parent rules out even a clipped local ContextType.
            if matches!(parent, Context::Planar) { return Some(false); }
            if parent.uncertain() { return None; }
        }
        (!local.uncertain()).then_some(!matches!(local, Context::Planar))
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn capture_ref_list(&mut self, id: u32, list: RepresentationList, counted: bool, out: &mut ChunkOutput) {
        let (slot, limit, map, pairs, items, mut tag) = match list {
            RepresentationList::Shapes => (IfcProductDefinitionShape::REPRESENTATIONS.index(),
                32, M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS, 0),
            RepresentationList::Items(role) => (IfcRepresentation::ITEMS.index(),
                64, M_SHAPE_REPS, V_SHAPE_REP_PAIRS,
                V_SHAPE_REP_ITEMS, role << COUNT_BITS),
        };
        let start = self.v(items).len() as u32;
        if map == M_SHAPE_REPS {
            match parse_opt_ref_at(&self.rec_body, IfcRepresentation::CONTEXT_OF_ITEMS.index()) {
                RefAttr::Absent => {}
                RefAttr::Valid(ctx) => {
                    tag |= HAS_CONTEXT << COUNT_BITS;
                    self.v_push(items, ctx);
                }
                RefAttr::Refused => tag |= CONDITIONAL << COUNT_BITS,
            }
        }
        let mut refs = std::mem::take(self.vm(V_SCRATCH_REFS));
        // DecodedEntity's shallow ID iterators skip refused members. The
        // streaming hint must retain that uncertainty until product emission.
        let refused = parse_ref_list_at(&self.rec_body, slot, &mut refs);
        if counted || refused || refs.len() > limit || (tag >> COUNT_BITS) & CONDITIONAL != 0 {
            if !counted { out.truncated_record_count += 1; }
            // Preserve the role but never let a later product use a partial list.
            self.put_pair(map, pairs, id, tag | INCOMPLETE_LIST, start);
        } else {
            self.v_extend(items, &refs);
            self.put_pair(map, pairs, id, tag | refs.len() as u32, start);
        }
        *self.vm(V_SCRATCH_REFS) = refs;
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn is_placement_item(&self, id: u32) -> bool {
        self.m_get(M_POINT_SPANS, id).is_some()
            || self.m_get(M_DIR_SPANS, id).is_some()
            || self.m_get(M_AXES, id).is_some()
            || self.m_get(M_EVICTED_NON_DRAWABLE, id).is_some()
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn shape(&self, id: u32) -> Option<Shape<'_>> {
        let Some((packed, start)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, id) else {
            // A forward reference could still introduce a primary direct Body.
            return Some(Shape { class: DIRECT | CONDITIONAL, items: None });
        };
        if packed == 0 { return None; }
        let mut class = packed >> COUNT_BITS;
        let count = packed & COUNT_MASK;
        let mut slab = self.v(V_SHAPE_REP_ITEMS).get(start as usize..).unwrap_or_default();
        if class & HAS_CONTEXT != 0 {
            let Some((&ctx, rest)) = slab.split_first() else {
                return Some(Shape { class: class | CONDITIONAL, items: None });
            };
            match self.context_is_3d(ctx) {
                Some(false) => return None,
                Some(true) => {}
                None => class |= CONDITIONAL,
            }
            slab = rest;
        }
        let items = if count == INCOMPLETE_LIST { None } else { slab.get(..count as usize) };
        Some(Shape { class, items })
    }

    /// Some(0) is a known direct body or no eligible representation. None
    /// means a missing dependency could change which representation wins.
    #[cfg(test)]
    pub(super) fn resolve_rep_map_id(&self, prod_rep_id: u32, member: bool) -> Option<u32> {
        self.resolve_rep_hint(prod_rep_id, member).map(|(map, _)| map)
    }

    /// The first drawable determines the map hint. Borrow the winning
    /// representation from that item onward for bounds (#14545). An empty
    /// slice means no drawable or no agreement on the items. A missing
    /// dependency that could change the map itself returns None.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn resolve_rep_hint(&self, prod_rep_id: u32, member: bool) -> Option<(u32, &[u32])> {
        let (count, start) = self.get_pair(M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, prod_rep_id)?;
        if count == INCOMPLETE_LIST { return None; }
        let reps = self.v(V_PROD_SHAPE_REPS).get(start as usize..)?.get(..count as usize)?;
        let shapes = reps.iter().filter_map(|&sr| self.shape(sr));
        // As in Tiers::indices, admit contexts and filter mapped peers before
        // checking drawability. A direct type with a missing context can only
        // *possibly* filter a mapped peer.
        let (mut primary, mut possible_primary) = (false, false);
        let (mut legacy, mut fallback) = (0, 0);
        for shape in shapes.clone() {
            let conditional = shape.class & CONDITIONAL != 0;
            let kind = if conditional && shape.class & DIRECT_TYPE != 0 { UNKNOWN_TYPE } else { shape.class };
            match shape.class & ROLE_MASK {
                LEGACY => legacy |= kind,
                FALLBACK => fallback |= kind,
                _ if conditional => possible_primary = true,
                _ => primary = true,
            }
        }
        if primary { return self.select_hint(shapes, true, fallback, member); }
        let mut hint = self.select_hint(shapes.clone(), false, legacy | fallback, member)?;
        // Even a point-only primary can suppress a legacy winner. Compare
        // both admissions only if a context could change that decision.
        if possible_primary {
            let other = self.select_hint(shapes, true, fallback, member)?;
            if other.0 != hint.0 { return None; }
            if other.1 != hint.1 { hint.1 = &[]; }
        }
        Some(hint)
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn select_hint<'a>(&self, shapes: impl Iterator<Item = Shape<'a>>, primary: bool, types: u32, member: bool) -> Option<(u32, &'a [u32])> {
        let mut best_tier = 4;
        let mut best: (u32, &[u32]) = (0, &[]);
        let mut unknown_tier = u32::MAX;
        for Shape { class, items } in shapes {
            if best_tier == DIRECT { break; }
            let tier = match class & ROLE_MASK {
                LEGACY if primary => continue,
                LEGACY => FALLBACK,
                role => role,
            };
            if tier >= best_tier { continue; }
            let mapped = class & MAPPED_TYPE != 0;
            if mapped && types & DIRECT_TYPE != 0 { continue; }
            let Some(items) = items else {
                unknown_tier = unknown_tier.min(tier);
                continue;
            };
            for (start, &item) in items.iter().enumerate() {
                let map = if let Some(map) = self.drawable_map_id(item) {
                    map
                } else if self.face_set_list(item).is_some() {
                    0
                } else if let Some(kind) = self.non_drawable_kind(item) {
                    if kind != MEMBER_FACE || !member { continue; }
                    0
                } else {
                    if !self.is_placement_item(item) { unknown_tier = unknown_tier.min(tier); }
                    continue;
                };
                // Even a later clipped type could filter a mapped winner.
                if class & CONDITIONAL != 0 || (mapped && types & UNKNOWN_TYPE != 0) {
                    unknown_tier = unknown_tier.min(tier);
                }
                best_tier = tier;
                best = (map, &items[start..]);
                break;
            }
        }
        (unknown_tier > best_tier).then_some(best)
    }
}
