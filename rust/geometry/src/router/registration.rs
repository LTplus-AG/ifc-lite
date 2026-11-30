// SPDX-License-Identifier: MPL-2.0
//! Processor replacement and the origin contract used by construction planning.
use super::{GeometryProcessor, GeometryRouter, ProcessorOrigin};
use crate::processors::StructuralMemberItem;
use ifc_lite_core::{slot, DecodedEntity, IfcType};
use std::rc::Rc;

impl GeometryRouter {
    /// Register a geometry processor
    pub fn register(&mut self, processor: Box<dyn GeometryProcessor>) {
        self.register_with_origin(processor, ProcessorOrigin::Custom);
    }

    pub(super) fn register_with_origin(
        &mut self,
        processor: Box<dyn GeometryProcessor>,
        origin: ProcessorOrigin,
    ) {
        self.execution_owner.changed();
        let processor_rc: Rc<dyn GeometryProcessor> = Rc::from(processor);
        for ifc_type in processor_rc.supported_types() {
            self.processors.insert(ifc_type, Rc::clone(&processor_rc), origin);
        }
    }

    /// Classify dispatch without initializing a processor or touching its log.
    pub(crate) fn processor_origin(&self, ifc_type: &IfcType) -> Option<ProcessorOrigin> {
        self.processors.origin(ifc_type)
    }

    /// Whether `item` of `element` takes the structural member-face processor
    /// (#9668): a face of a structural member, the length unit admitted (as
    /// `processor_for` requires), and that type's processor the built-in one
    /// or none (a registered or configured processor still wins). The item
    /// walk and the element-frame rebase both decide with this.
    pub(crate) fn member_face_selected(&self, item: &DecodedEntity, element: &DecodedEntity) -> bool {
        // The item type first: every other item pays only these compares.
        crate::processors::MEMBER_FACE_TYPES.contains(&item.ifc_type)
            && element.ifc_type.is_subtype_of(IfcType::IfcStructuralMember)
            && self.member_rule_admitted(&item.ifc_type)
    }

    /// The structural member rules' shared admission: the length unit admitted
    /// (as `processor_for` requires) and the item type's processor the
    /// built-in one or none, so a registered or configured processor wins.
    fn member_rule_admitted(&self, item_type: &IfcType) -> bool {
        !self.length_unit_refused
            && matches!(self.processor_origin(item_type), None | Some(ProcessorOrigin::Builtin))
    }

    /// The structural member rule `item` of `element` takes, if any: a face of
    /// a structural member (see [`Self::member_face_selected`]) with a surface
    /// member's `Thickness`, or an edge of a structural member with the tube
    /// half-width in file units and, on a curve member, its `Axis`. Both admit
    /// as [`Self::member_rule_admitted`].
    pub(crate) fn structural_member_item(&self, item: &DecodedEntity, element: &DecodedEntity)
        -> Option<StructuralMemberItem> {
        if self.member_face_selected(item, element) {
            let thickness = element
                .ifc_type
                .is_subtype_of(IfcType::IfcStructuralSurfaceMember)
                .then(|| element.get_float(slot::IfcStructuralSurfaceMember::THICKNESS.index()))
                .flatten()
                .filter(|thickness| thickness.is_finite() && *thickness > 0.0);
            return Some(StructuralMemberItem::Face { thickness });
        }
        let edge = crate::processors::structural_edge::EDGE_TYPES.contains(&item.ifc_type)
            && element.ifc_type.is_subtype_of(IfcType::IfcStructuralMember)
            && self.member_rule_admitted(&item.ifc_type);
        edge.then(|| {
            let scale = self.unit_scale();
            let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
            StructuralMemberItem::Edge {
                axis: element
                    .ifc_type
                    .is_subtype_of(IfcType::IfcStructuralCurveMember)
                    .then(|| element.get_ref(slot::IfcStructuralCurveMember::AXIS.index()))
                    .flatten(),
                half_width: crate::processors::structural_edge::TUBE_HALF_WIDTH_M / scale,
            }
        })
    }
}
