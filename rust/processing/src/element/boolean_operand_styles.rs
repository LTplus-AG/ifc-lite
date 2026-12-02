// SPDX-License-Identifier: MPL-2.0
//! Item-local style inheritance along a boolean's FirstOperand spine.
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::{Mutex, MutexGuard};

/// Memoized against one immutable style index and source. Each unstyled boolean
/// on a walked spine caches the same nearest style or miss, so later lookups
/// starting at any of those nodes do not walk its suffix again.
#[derive(Default)]
pub(crate) struct BooleanOperandStyles {
    sources: Mutex<FxHashMap<u32, Option<u32>>>,
}

impl BooleanOperandStyles {
    fn lock(&self) -> MutexGuard<'_, FxHashMap<u32, Option<u32>>> {
        self.sources.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn cached(&self, id: u32) -> Option<Option<u32>> {
        self.lock().get(&id).copied()
    }

    /// The nearest styled FirstOperand of an unstyled result. Like geometry's
    /// left spine, this walk is iterative and ends at the first repeated id.
    /// SecondOperand contributes no style. The lock is not held while the
    /// walk decodes; a racing worker that walks the same spine computes the
    /// same answer, and the first insert is kept.
    pub(crate) fn source(
        &self,
        result: &DecodedEntity,
        has_style: &dyn Fn(u32) -> bool,
        decoder: &mut EntityDecoder,
    ) -> Option<u32> {
        if !is_boolean_result(&result.ifc_type) {
            return None;
        }
        if let Some(cached) = self.cached(result.id) {
            return cached;
        }

        let mut visited = FxHashSet::default();
        visited.insert(result.id);
        let mut first = result.ref_at(slot::IfcBooleanResult::FIRST_OPERAND);
        let source = loop {
            let Some(next) = first else { break None };
            if visited.contains(&next) {
                break None;
            }
            if let Some(cached) = self.cached(next) {
                break cached;
            }
            let Ok(operand) = decoder.decode_by_id(next) else {
                break None;
            };
            if !is_boolean_operand(&operand.ifc_type) {
                break None;
            }
            if has_style(next) {
                break Some(next);
            }
            if !is_boolean_result(&operand.ifc_type) {
                break None;
            }
            visited.insert(next);
            first = operand.ref_at(slot::IfcBooleanResult::FIRST_OPERAND);
        };

        let mut sources = self.lock();
        for id in visited {
            sources.entry(id).or_insert(source);
        }
        source
    }
}

fn is_boolean_result(ifc_type: &IfcType) -> bool {
    matches!(
        ifc_type,
        IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult
    )
}

/// IFC4/IFC4X3 IfcBooleanOperand SELECT. Subtypes cover nested results,
/// swept and BRep solids, and the tessellated face sets.
fn is_boolean_operand(ifc_type: &IfcType) -> bool {
    [
        IfcType::IfcSolidModel,
        IfcType::IfcHalfSpaceSolid,
        IfcType::IfcBooleanResult,
        IfcType::IfcCsgPrimitive3D,
        IfcType::IfcTessellatedFaceSet,
    ]
    .into_iter()
    .any(|root| ifc_type.is_subtype_of(root))
}
