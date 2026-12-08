// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Structural analysis element representations (#4206). Deliberately
//! not folded into [`crate::representation::is_body_representation`]: an
//! `IfcStructuralCurveMember`'s `'Edge'` and an `IfcStructuralSurfaceMember`'s
//! `'Face'` representation are reference topology, not body geometry, and
//! must not become eligible for void probing or material-layer slicing.
//! RTC detection handles structural Face topology explicitly because its
//! boundary coordinates can themselves carry the model's georeference. Mirrors
//! `super::annotation::accepts`, the same OR-escape-hatch pattern used for
//! `IfcAnnotation` fills.

use ifc_lite_core::{DecodedEntity, IfcType};

/// Whether `element`'s `rep_type` should be meshed as structural reference
/// topology.
///
/// Accepts `IfcStructuralCurveMember` (including its varying subtype) with
/// representation type `'Edge'`, and `IfcStructuralSurfaceMember` with
/// representation type `'Face'`; either with `'Undefined'`, the topology
/// representation type that states no kind (AxisVM writes it for every
/// member, #9668), since the items' own types then route them; or with
/// `'MappedRepresentation'`, whose mapped items reach the same topology.
/// Point and surface connections remain out of scope.
pub(crate) fn accepts(element: &DecodedEntity, rep_type: &str) -> bool {
    match rep_type {
        "Edge" => element.ifc_type.is_subtype_of(IfcType::IfcStructuralCurveMember),
        "Face" => element.ifc_type.is_subtype_of(IfcType::IfcStructuralSurfaceMember),
        "Undefined" | "MappedRepresentation" => {
            element.ifc_type.is_subtype_of(IfcType::IfcStructuralCurveMember)
                || element.ifc_type.is_subtype_of(IfcType::IfcStructuralSurfaceMember)
        }
        _ => false,
    }
}
