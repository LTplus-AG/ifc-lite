// SPDX-License-Identifier: MPL-2.0

//! Swept disk dimensions in file units and bounds in directrix parameters.

use crate::{Error, Result};
use ifc_lite_core::{slot::IfcSweptDiskSolid, DecodedEntity, EntityDecoder};

pub(super) struct DiskParameters {
    pub(super) directrix: DecodedEntity,
    pub(super) radius: f64,
    pub(super) inner_radius: Option<f64>,
    pub(super) start_param: Option<f64>,
    pub(super) end_param: Option<f64>,
}

impl DiskParameters {
    pub(super) fn read(entity: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Self> {
        // Public processor calls can bypass router dispatch. Generated indices
        // preserve the existing shape checks on records of unknown ownership.
        let directrix_attr = entity
            .attr(IfcSweptDiskSolid::DIRECTRIX.index())
            .ok_or_else(|| Error::geometry("SweptDiskSolid missing Directrix".to_string()))?;

        let radius = entity
            .real_at(IfcSweptDiskSolid::RADIUS.index())
            .ok_or_else(|| Error::geometry("SweptDiskSolid missing Radius".to_string()))?;

        // InnerRadius (optional): a hollow tube's bore. Only a bore strictly
        // inside the outer wall bounds an annulus; a non-positive, non-finite,
        // or at-or-past-`radius` value cannot, and the sweep meshes as a rod.
        let inner_radius = entity
            .real_at(IfcSweptDiskSolid::INNER_RADIUS.index())
            .filter(|&r| r.is_finite() && r > 0.0 && r < radius);

        // StartParam / EndParam (optional IfcParameterValue), in the directrix's
        // own IFC parametrisation. Without honoring these, files that intend e.g.
        // only the first leg to be swept render every segment — the common rebar
        // case where a 2 m bar reads as 12 m with hooks unfolded.
        let start_param = entity.real_at(IfcSweptDiskSolid::START_PARAM.index());
        let end_param = entity.real_at(IfcSweptDiskSolid::END_PARAM.index());

        let directrix = decoder
            .resolve_ref(directrix_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve Directrix".to_string()))?;
        let (start_param, end_param) = crate::sweep_range::effective_range(
            directrix.ifc_type.clone(), start_param, end_param, decoder,
        );
        Ok(Self { directrix, radius, inner_radius, start_param, end_param })
    }
}
