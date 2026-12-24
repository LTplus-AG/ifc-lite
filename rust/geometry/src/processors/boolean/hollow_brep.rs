// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcFacetedBrepWithVoids` / `IfcAdvancedBrepWithVoids` as a solid: its
//! Outer shell minus its Voids.
//!
//! The voids are taken out by the subtraction a cutter of these types uses
//! ([`subtract_voids`]), so the item, the base and the cutter of a boolean
//! are the same solid. The subtraction orients each shell itself: files wind
//! a void shell either way.
//!
//! Voids that cannot be read or subtracted leave the Outer shell, and the item
//! is counted: losing a cavity is a smaller error than losing the element.

use super::super::advanced_face::note_face_refused;
use super::brep_void_plan::{subtract_voids, void_refs, ShellKind, ShellPlan};
use crate::{Mesh, Result, TessellationQuality};
use ifc_lite_core::{AttributeValue, DecodedEntity, EntityDecoder, IfcType};

#[derive(Debug, Clone)]
pub(crate) struct HollowBrepPlan {
    outer: ShellPlan,
    /// `None` when a void shell did not read.
    voids: Option<Vec<ShellPlan>>,
    length_unit_scale: f64,
    solid_type: IfcType,
}

impl HollowBrepPlan {
    /// The plan of a `*BrepWithVoids` that lists voids; `None` for any other
    /// brep, which is its Outer shell alone.
    pub(in crate::processors) fn lower(
        solid: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc_file_units: Option<(f64, f64, f64)>,
    ) -> Option<Result<Self>> {
        let kind = ShellKind::of_hollow(&solid.ifc_type)?;
        let voids = void_refs(solid)?;
        let outer = match ShellPlan::outer(solid, kind, decoder, quality, rtc_file_units) {
            Ok(outer) => outer,
            Err(error) => return Some(Err(error)),
        };
        let voids = voids
            .iter()
            .map(|value| Self::void(value, kind, decoder, quality, rtc_file_units))
            .collect();
        Some(Ok(Self {
            outer,
            voids,
            length_unit_scale: decoder.length_unit_scale(),
            solid_type: solid.ifc_type.clone(),
        }))
    }

    fn void(
        value: &AttributeValue,
        kind: ShellKind,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc_file_units: Option<(f64, f64, f64)>,
    ) -> Option<ShellPlan> {
        ShellPlan::lower(value.as_entity_ref()?, kind, decoder, quality, rtc_file_units).ok()
    }

    pub(crate) fn evaluate(self) -> Result<Mesh> {
        let outer = self.outer.evaluate()?;
        if outer.is_empty() {
            return Ok(outer);
        }
        let rtc_applied = outer.rtc_applied;
        let voids = self.voids.and_then(|voids| {
            voids
                .into_iter()
                .map(|void| void.evaluate().ok().filter(|mesh| !mesh.is_empty()))
                .collect::<Option<Vec<Mesh>>>()
        });
        let hollow = match voids {
            Some(voids) => subtract_voids(outer, &voids, self.length_unit_scale),
            None => Err((outer, String::new())),
        };
        let mut mesh = hollow.map(|(mesh, _)| mesh).unwrap_or_else(|(outer, _)| {
            note_face_refused(&self.solid_type);
            outer
        });
        mesh.rtc_applied = rtc_applied;
        Ok(mesh)
    }
}
