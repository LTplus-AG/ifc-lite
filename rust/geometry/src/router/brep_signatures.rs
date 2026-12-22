// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Completed faceted-BREP signatures shared across one model's routers.

use super::*;

/// Model-scoped memo of completed fast BREP signatures, keyed by express id.
/// Create a fresh cache for every source/model; identical ids in different
/// models must never share this cache. Quality, scale, RTC and frame policy are folded later.
#[derive(Clone, Default)]
pub struct SharedBrepSignatureCache(Arc<Mutex<FxHashMap<u32, u128>>>);

impl GeometryRouter {
    /// Create a fresh signature cache for ONE immutable loaded model.
    pub fn new_brep_signature_cache() -> SharedBrepSignatureCache {
        SharedBrepSignatureCache::default()
    }

    /// Reuse completed BREP signatures across routers of the SAME source model.
    /// Attach a fresh cache when replacing the source, just like the item cache.
    pub fn enable_shared_brep_signature_cache(&mut self, cache: SharedBrepSignatureCache) {
        self.execution_owner.changed();
        self.shared_brep_signatures = Some(cache);
    }

    fn meshed_item_key(&self, structural: u128, rtc: (f64, f64, f64)) -> u128 {
        // Bit 0 is the frame policy; bit 1 the small-cut policy, which decides
        // whether a Boolean item's cut runs. Default keys keep bit 1 clear.
        let policy = u64::from(self.local_frame_enabled()) | (u64::from(self.skip_small_cuts()) << 1);
        let structural = super::content_hash::fold(structural, policy);
        super::content_hash::key_with_params(structural, self.tessellation_quality().to_index(), self.unit_scale(), rtc)
    }

    /// The key an empty boolean result claims under, beside its item id. The id
    /// already names the content, so this holds only the mesh settings, and the
    /// model's RTC offset even inside a cut frame: an item met in both frames
    /// claims once (#14192).
    pub(super) fn item_claim_key(&self) -> u128 {
        self.meshed_item_key(0, self.config.rtc_offset)
    }

    /// [`Self::item_dedup_key_in_frame`] at the model RTC offset.
    #[cfg(test)]
    pub(super) fn item_dedup_key(&self, item: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<u128> {
        self.item_dedup_key_in_frame(item, decoder, self.rtc_offset())
    }

    /// Cache key for an item: its structural hash combined with the router params
    /// that change the meshed output (tessellation quality / unit scale / RTC / frame and
    /// small-cut policy), or
    /// `None` when dedup is disabled (skips the hash walk so disabled = zero
    /// overhead). The quality fold is what keeps `setTessellationQuality` correct —
    /// the shared cache persists across quality changes on a worker, so the key
    /// must distinguish them (#976). `rtc` is the offset in the item's own frame
    /// (metres): an element-frame rebase (#5698) is a different mesh from the
    /// model-frame one.
    pub(super) fn item_dedup_key_in_frame(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
        rtc: (f64, f64, f64),
    ) -> Option<u128> {
        self.item_dedup_cache.as_ref()?;
        // Keep the proven default types; mapped items have their own cache.
        let base = matches!(
            item.ifc_type,
            IfcType::IfcFacetedBrep
                | IfcType::IfcBooleanResult
                | IfcType::IfcBooleanClippingResult
                | IfcType::IfcExtrudedAreaSolid
        );
        // Additive, flagged OFF by default: faceset / surface-model families. Their
        // generic byte signature (`sig_walk_bytes`) is already complete; gated so a
        // low-reuse model never pays the hash for no payback (the #1177 trap).
        let extra = Self::build_dedup_extra_enabled()
            && matches!(
                item.ifc_type,
                IfcType::IfcPolygonalFaceSet
                    | IfcType::IfcTriangulatedFaceSet
                    | IfcType::IfcShellBasedSurfaceModel
                    | IfcType::IfcFaceBasedSurfaceModel
            );
        if !(base || extra) {
            return None;
        }
        // #7911: a surviving polygonal sibling now produces a nonempty partial
        // mesh when a face record is absent. Do not cache that partial result:
        // a fresh router must rebuild it and report the absent face itself.
        // Keep the generic hash sentinel and other diagnostic/cache contracts.
        if item.ifc_type == IfcType::IfcPolygonalFaceSet
            && polygonal_has_absent_face(item, decoder)
        {
            return None;
        }
        // #1909: retain the large-BREP bypass. A completed shared hit already
        // passed this threshold and can skip even the face-count traversal.
        if item.ifc_type == IfcType::IfcFacetedBrep {
            if let Some(cache) = &self.shared_brep_signatures {
                let hit = cache.0.lock().unwrap_or_else(|e| e.into_inner()).get(&item.id).copied();
                if let Some(signature) = hit {
                    return Some(self.meshed_item_key(signature, rtc));
                }
            }
            if let Some(face_count) = super::content_hash::faceted_brep_face_count(decoder, item.id) {
                if face_count > super::content_hash::FACETED_BREP_DEDUP_FACE_LIMIT {
                    return None;
                }
            }
        }
        // Only a completed fast BREP walk is context-independent. Never publish
        // generic recursive hashes, depth cutoffs, cycle sentinels or refusals.
        if item.ifc_type == IfcType::IfcFacetedBrep {
            if let Some(cache) = &self.shared_brep_signatures {
                if super::content_hash::is_faceted_brep(decoder, item.id) {
                    if let Some(signature) = super::content_hash::try_faceted_brep_signature(decoder, item.id) {
                        self.content_sig_memo.borrow_mut().insert(item.id, signature);
                        cache.0.lock().unwrap_or_else(|e| e.into_inner()).insert(item.id, signature);
                        return Some(self.meshed_item_key(signature, rtc));
                    }
                }
                let mut memo = self.content_sig_memo.borrow_mut();
                let mut refused = self.content_hash_oversized_ref_drops.borrow_mut();
                let signature = super::content_hash::item_signature_after_failed_brep(decoder, item.id, &mut memo, &mut refused);
                return Some(self.meshed_item_key(signature, rtc));
            }
        }
        let structural = {
            let mut memo = self.content_sig_memo.borrow_mut();
            let mut refused = self.content_hash_oversized_ref_drops.borrow_mut();
            super::content_hash::item_signature(decoder, item.id, &mut memo, &mut refused)
        };
        Some(self.meshed_item_key(structural, rtc))
    }

}

/// Only absent records qualify, exactly as in polygonal lowering. Present
/// malformed records retain their existing error path. This bounded list scan
/// borrows decoded input and is reached only for an enabled dedup family.
fn polygonal_has_absent_face(item: &DecodedEntity, decoder: &mut EntityDecoder) -> bool {
    item.attr(ifc_lite_core::slot::IfcPolygonalFaceSet::FACES)
        .and_then(|faces| faces.as_list())
        .is_some_and(|faces| faces.iter().any(|face| {
            face.as_entity_ref().is_some_and(|id| decoder.get_raw_bytes(id).is_none())
        }))
}

#[cfg(test)]
#[path = "brep_signatures_tests.rs"]
mod tests;
