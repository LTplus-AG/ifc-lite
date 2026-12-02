// SPDX-License-Identifier: MPL-2.0
use super::{EntityDecoder, EntityIndexStore};
use crate::{slot, DecodedEntity, IfcType};
use rustc_hash::FxHashMap;

/// Opaque representation-context memo for successive decoders of one
/// immutable byte slice and index. Only indexed decodes can populate it.
#[derive(Default)]
pub struct RepresentationContextCache<'a> {
    source: Option<(&'a [u8], EntityIndexStore)>,
    entries: FxHashMap<u32, bool>,
}

impl RepresentationContextCache<'_> {
    fn matches(&self, content: &[u8], index: &EntityIndexStore) -> bool {
        self.source.as_ref().is_some_and(|(bytes, bound_index)| {
            std::ptr::eq(*bytes, content) && bound_index.same_index(index)
        })
    }
}

impl<'a> EntityDecoder<'a> {
    /// Borrow the memo's entries for a fresh, indexed, resident decoder.
    /// A different byte slice or index starts with an empty memo.
    pub fn borrow_representation_context_cache(
        &mut self,
        cache: &mut RepresentationContextCache<'a>,
    ) {
        let Some(index) = self.entity_index.as_ref() else {
            return;
        };
        if self.sharing_representation_contexts
            || self.sparse_misses.is_some()
            || !self.cache.is_empty()
            || !self.representation_contexts.is_empty()
        {
            return;
        }
        if !cache.matches(self.content, index) {
            cache.entries.clear();
            cache.source = Some((self.content, index.clone()));
        }
        std::mem::swap(&mut self.representation_contexts, &mut cache.entries);
        self.sharing_representation_contexts = true;
        self.check_record_spans = true;
    }

    /// Return warmed entries if the decoder still reads from the same
    /// source and its derived state has not been invalidated.
    pub fn return_representation_context_cache(
        &mut self,
        cache: &mut RepresentationContextCache<'a>,
    ) {
        if !std::mem::take(&mut self.sharing_representation_contexts) {
            return;
        }
        self.check_record_spans = self.source_bundle.is_some();
        if self.entity_index.as_ref().is_some_and(|index| cache.matches(self.content, index)) {
            cache.entries = std::mem::take(&mut self.representation_contexts);
        }
    }
}

impl EntityDecoder<'_> {
    /// Forget what was memoized from decoded records (the context
    /// dimensions below). Every index, source cache or entity cache swap calls
    /// this, since the replacement may answer the same id differently.
    pub(crate) fn clear_derived_state(&mut self) {
        self.representation_contexts.clear();
        self.sharing_representation_contexts = false;
        self.check_record_spans = self.source_bundle.is_some();
    }

    /// Whether this representation context can carry 3D geometry. Read
    /// context kind and dimension even if an unrelated REAL (e.g. Precision)
    /// overflows. An absent or unreadable context keeps legacy admission.
    pub fn representation_context_is_3d(&mut self, id: u32) -> bool {
        if let Some(&is_3d) = self.representation_contexts.get(&id) {
            return is_3d;
        }
        let Ok(context) = self.decode_by_id_lossless(id) else {
            // Do not cache decoder misses: a sparse source may supply the record.
            return true;
        };
        let is_3d = match local_context_is_3d(&context) {
            false => false,
            true if context.ifc_type == IfcType::IfcGeometricRepresentationSubContext => {
                // CoordinateSpaceDimension is derived from ParentContext,
                // which cannot itself be a subcontext (ParentNoSub).
                let Some(parent) =
                    context.ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT)
                else {
                    return true;
                };
                let Ok(parent) = self.decode_by_id_lossless(parent) else {
                    return true;
                };
                local_context_is_3d(&parent)
            }
            true => true,
        };
        self.representation_contexts.insert(id, is_3d);
        is_3d
    }
}

fn local_context_is_3d(context: &DecodedEntity) -> bool {
    let plan = context
        .ifc_type
        .is_subtype_of(IfcType::IfcGeometricRepresentationContext)
        && context
            .string_at(slot::IfcRepresentationContext::CONTEXT_TYPE)
            .is_some_and(|name| name.trim().eq_ignore_ascii_case("Plan"));
    let planar = context.ifc_type == IfcType::IfcGeometricRepresentationContext
        && context.int_at(slot::IfcGeometricRepresentationContext::COORDINATE_SPACE_DIMENSION)
            == Some(2);
    !plan && !planar
}

#[cfg(test)]
#[path = "representation_context_tests.rs"]
mod tests;
