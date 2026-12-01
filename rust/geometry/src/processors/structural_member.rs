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
use nalgebra::Matrix3;

/// What an item of a structural member takes from its member.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum StructuralMemberItem {
    /// An edge of any `IfcStructuralMember`.
    Edge {
        /// A curve member's `Axis` (`IfcDirection` id); IFC2X3 has none.
        axis: Option<u32>,
        /// The tube's half-width, in file units.
        half_width: f64,
        /// Set when the edge is reached through mapped items: the inverse of
        /// their linear part, taking `axis` from the member's frame into the
        /// mapped source's, where the tube is built.
        to_source: Option<Matrix3<f64>>,
    },
    /// A face of any `IfcStructuralMember`.
    Face {
        /// An `IfcStructuralSurfaceMember`'s `Thickness`, in file units, when
        /// set and positive: the face becomes a slab centred on it.
        thickness: Option<f64>,
    },
}

impl StructuralMemberItem {
    /// The rule for an item reached through mapped items whose composed
    /// mapping has `linear` as its linear part: the item is meshed in the
    /// source's frame and the mapping places it after, so the member's sizes
    /// and `Axis` are carried into that frame here, keeping the mapping
    /// applied once. A non-uniform scale is taken at its mean (cube root of
    /// the determinant); a singular mapping takes no rule.
    pub(crate) fn through_mapping(self, linear: &Matrix3<f64>) -> Option<Self> {
        let scale = linear.determinant().abs().cbrt();
        let inverse = linear.try_inverse().filter(|_| scale.is_finite() && scale > 0.0)?;
        Some(match self {
            Self::Edge { axis, half_width, .. } => {
                Self::Edge { axis, half_width: half_width / scale, to_source: Some(inverse) }
            }
            Self::Face { thickness } => Self::Face { thickness: thickness.map(|thickness| thickness / scale) },
        })
    }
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
            StructuralMemberItem::Edge { axis, half_width, to_source } => {
                super::structural_edge::lower_member_edge(entity, decoder, quality, axis, half_width, to_source)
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
            StructuralMemberItem::Edge { axis, half_width, to_source } => {
                Ok(super::structural_edge::lower_member_edge(entity, decoder, quality, axis, half_width, to_source)?
                    .evaluate())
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
