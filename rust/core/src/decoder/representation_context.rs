// SPDX-License-Identifier: MPL-2.0
use super::EntityDecoder;
use crate::{slot, DecodedEntity, IfcType};

impl EntityDecoder<'_> {
    /// Forget what was memoized from decoded records (the context
    /// dimensions below). Every index, source cache or entity cache swap calls
    /// this, since the replacement may answer the same id differently.
    pub(crate) fn clear_derived_state(&mut self) {
        self.representation_contexts.clear();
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
