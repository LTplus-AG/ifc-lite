// SPDX-License-Identifier: MPL-2.0
//! The structural member item rule (#4206, #9668). An analysis member's
//! topology needs the member itself to mesh meaningfully: a curve member's
//! edge is a tube framed by its `Axis`, and a surface member's face is a slab
//! of its `Thickness`. The product walk reads those from the member
//! (`GeometryRouter::structural_member_item`) and the item is meshed with this
//! processor instead of the registered one. Not registered itself.

use crate::program::constructor::Constructor;
use crate::program::OwnedConstructor;
use crate::router::GeometryProcessor;
use crate::{Mesh, Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

/// What an item of a structural member takes from its member.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum StructuralMemberItem {
    /// An edge of an `IfcStructuralCurveMember`.
    Edge {
        /// The member's `Axis` (`IfcDirection` id); IFC2X3 has none.
        axis: Option<u32>,
        /// The tube's half-width, in file units.
        half_width: f64,
    },
    /// A face of any `IfcStructuralMember`.
    Face {
        /// An `IfcStructuralSurfaceMember`'s `Thickness`, in file units, when
        /// set and positive: the face becomes a slab centred on it.
        thickness: Option<f64>,
    },
}

pub(crate) struct StructuralMemberProcessor(pub(crate) StructuralMemberItem);

impl GeometryProcessor for StructuralMemberProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<Result<OwnedConstructor>> {
        Some(match self.0 {
            // Edges keep the plain frame, as the registered edge processor
            // does: the item walk then lowers this same processor without RTC.
            StructuralMemberItem::Edge { .. } if rtc_file_units.is_some() => return None,
            StructuralMemberItem::Edge { axis, half_width } => {
                super::structural_edge::lower_member_edge(entity, decoder, quality, axis, half_width)
                    .map(|plan| OwnedConstructor::new(Constructor::Edge(plan)))
            }
            StructuralMemberItem::Face { thickness } => {
                super::structural_face_plan::lower_member_face(entity, decoder, quality, rtc_file_units, thickness)
                    .map(|plan| OwnedConstructor::new(Constructor::FaceSurface(plan)))
            }
        })
    }

    fn process(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder, _schema: &IfcSchema,
        quality: TessellationQuality) -> Result<Mesh> {
        match self.0 {
            StructuralMemberItem::Edge { axis, half_width } => {
                Ok(super::structural_edge::lower_member_edge(entity, decoder, quality, axis, half_width)?.evaluate())
            }
            StructuralMemberItem::Face { thickness } => {
                super::structural_face_plan::lower_member_face(entity, decoder, quality, None, thickness)?.evaluate()
            }
        }
    }

    fn supported_types(&self) -> Vec<IfcType> {
        match self.0 {
            StructuralMemberItem::Edge { .. } => super::structural_edge::EDGE_TYPES.to_vec(),
            StructuralMemberItem::Face { .. } => super::MEMBER_FACE_TYPES.to_vec(),
        }
    }
}
