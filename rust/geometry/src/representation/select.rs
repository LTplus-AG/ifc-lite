// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which of a product's representations a caller means: the single canonical
//! definition of which `IfcShapeRepresentation`s carry renderable body geometry
//! ([`Select::Meshed`]) and the other questions asked of the same list.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use smallvec::SmallVec;

/// Whether an `IfcShapeRepresentation.RepresentationType` names a meshable
/// body/surface (as opposed to a curve/axis/annotation/footprint/box). This is
/// the SINGLE canonical definition of "renderable 3D geometry", shared by the
/// element meshing path (`processing.rs`), the void probe (opening extraction),
/// RTC-offset detection, and material-layer slicing so every site agrees on what
/// counts as real geometry. Drift here is a bug: an element meshed as body but
/// judged non-body by RTC detection casts a spurious origin vote (see
/// `rtc_offset::sample_element_translation`).
///
/// `MappedRepresentation` is included (its `IfcMappedItem`s expand to real
/// solids); callers that specifically mean DIRECT (non-mapped) geometry use
/// [`is_direct_body_representation`] instead.
pub(crate) fn is_body_representation(rep_type: &str) -> bool {
    matches!(
        rep_type,
        "Body"
            | "SweptSolid"
            | "Brep"
            | "CSG"
            | "Clipping"
            | "Tessellation"
            | "MappedRepresentation"
            | "SolidModel"
            | "SurfaceModel"
            | "SurfaceOrSolidModel"
            | "Surface3D"
            | "AdvancedSurface"
            | "SectionedSurface"
            | "AdvancedSweptSolid"
            | "AdvancedBrep"
    )
}

/// Whether a `RepresentationType` names DIRECT (non-mapped) body geometry, i.e.
/// [`is_body_representation`] minus the `MappedRepresentation` sentinel. Used to
/// decide whether an element's `MappedRepresentation` duplicates geometry it
/// already carries directly (and so can be skipped to avoid double-meshing).
pub(crate) fn is_direct_body_representation(rep_type: &str) -> bool {
    rep_type != "MappedRepresentation" && is_body_representation(rep_type)
}

/// Whether a near-origin element with this `RepresentationType` may cast a
/// "no-shift" `(0,0,0)` RTC vote when the vertex probe can't cheaply read a
/// coordinate.
///
/// The cheap RTC probe cannot read control points or stations on these
/// surfaces. Voting their placement can suppress a legitimate rebase on
/// IFC4X3 corridor models (#1526).
fn is_rtc_votable_representation(rep_type: &str) -> bool {
    !matches!(rep_type, "Surface3D" | "AdvancedSurface" | "SectionedSurface")
        && is_body_representation(rep_type)
}

/// The string that should drive body-representation filtering for an
/// `IfcShapeRepresentation`: `RepresentationType` (attribute 2) when present
/// and non-blank, else the `RepresentationIdentifier` (attribute 1).
///
/// CATIA exports write `IFCSHAPEREPRESENTATION(#ctx,'Body','',(items))` —
/// the TYPE is an empty string while the IDENTIFIER carries 'Body'. Filtering
/// on the raw type alone vetoes the whole representation and the element
/// meshes to zero triangles (issue #1661: both reported walls). A `$` (null)
/// type never reached the filter, so only the empty-string spelling was
/// affected.
pub(crate) fn effective_rep_type(shape_rep: &DecodedEntity) -> Option<&str> {
    [2usize, 1].into_iter().find_map(|idx| {
        shape_rep
            .get(idx)
            .and_then(|a| a.as_string())
            .filter(|s| !s.trim().is_empty())
    })
}

/// Opening Reference geometry describes an existing hole. Callers that
/// classify Reference-only openings need the identifier even when the
/// representation also declares a geometric type (#4433).
pub(crate) fn effective_element_rep_type<'a>(element: &DecodedEntity, shape_rep: &'a DecodedEntity) -> Option<&'a str> {
    if element.ifc_type.is_subtype_of(IfcType::IfcOpeningElement)
        && shape_rep.get_string(1).is_some_and(|id| id.eq_ignore_ascii_case("Reference")) {
        return Some("Reference");
    }
    effective_rep_type(shape_rep)
}

/// Which of a product's representations a caller means. The variants are the
/// distinct questions the router asks of one `Representations` list; each is a
/// filter over the same list, in list order.
#[non_exhaustive]
#[derive(Clone, Copy)]
pub enum Select {
    /// What the mesh path renders ([`meshed_representations`]): the one
    /// definition of "what renders".
    Meshed,
    /// `IfcShapeRepresentation`s whose effective type is body geometry, with no
    /// mapped-duplicate exclusion (material-layer slicing).
    Body,
    /// What may cast an RTC vote: `IfcShapeRepresentation`s of an
    /// RTC-votable body type, plus a structural `Face` topology representation.
    RtcVotable,
    /// Every representation.
    Any,
    /// A caller predicate over `(element, representation, effective type)`.
    Where(fn(&DecodedEntity, &DecodedEntity, Option<&str>) -> bool),
}

/// IFC4.3 IfcShapeRepresentation tables A and B define purpose and item type
/// independently. The 3D view prefers Body and uses Body-FallBack in its
/// absence. For legacy unnamed or application-defined shapes and standalone
/// analytical surfaces, retain type-based admission when there is no Body.
/// A mapped occurrence takes its role from the containing representation.
/// https://standards.buildingsmart.org/IFC/DEV/IFC4_3/HTML/lexical/IfcShapeRepresentation.html
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum BodyRole {
    Primary,
    Alternative,
}

fn body_role(rep: &DecodedEntity) -> Option<BodyRole> {
    if rep.ifc_type != IfcType::IfcShapeRepresentation {
        return None;
    }
    let id = rep.string_at(slot::IfcRepresentation::REPRESENTATION_IDENTIFIER)
        .unwrap_or_default().trim();
    if id.eq_ignore_ascii_case("Body") {
        return Some(BodyRole::Primary);
    }
    if [
        "Clearance", "Box", "Axis", "FootPrint", "Reference", "Lighting",
        "Annotation", "Profile", "CoG", "Survey", "Plan",
    ].iter().any(|aux| id.eq_ignore_ascii_case(aux)) {
        return None;
    }
    Some(BodyRole::Alternative)
}

fn contextual_body_role(
    rep: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<BodyRole> {
    body_role(rep).filter(|_| is_3d_context(rep, decoder))
}

pub(super) fn body_roles(
    representations: &[DecodedEntity],
    decoder: &mut EntityDecoder,
) -> SmallVec<[Option<BodyRole>; 2]> {
    representations.iter().map(|rep| contextual_body_role(rep, decoder)).collect()
}

fn is_3d_context(rep: &DecodedEntity, decoder: &mut EntityDecoder) -> bool {
    let Some(context) = rep.ref_at(slot::IfcRepresentation::CONTEXT_OF_ITEMS)
        .and_then(|id| decoder.decode_by_id(id).ok())
    else {
        return true;
    };
    if is_plan_context(&context) {
        return false;
    }
    if context.ifc_type == IfcType::IfcGeometricRepresentationSubContext {
        // IFC derives CoordinateSpaceDimension from ParentContext, which
        // cannot itself be a subcontext (ParentNoSub). Read one hop only.
        return context.ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT)
            .and_then(|id| decoder.decode_by_id(id).ok())
            .is_none_or(|parent| !is_plan_context(&parent) && !is_2d_context(&parent));
    }
    !is_2d_context(&context)
}

fn is_plan_context(context: &DecodedEntity) -> bool {
    context.ifc_type.is_subtype_of(IfcType::IfcGeometricRepresentationContext)
        && context.string_at(slot::IfcRepresentationContext::CONTEXT_TYPE)
            .is_some_and(|name| name.trim().eq_ignore_ascii_case("Plan"))
}

fn is_2d_context(context: &DecodedEntity) -> bool {
    context.ifc_type == IfcType::IfcGeometricRepresentationContext
        && context.int_at(slot::IfcGeometricRepresentationContext::COORDINATE_SPACE_DIMENSION) == Some(2)
}

impl Select {
    pub(super) fn representations<'a>(
        self,
        element: &DecodedEntity,
        representations: &'a [DecodedEntity],
        roles: impl Iterator<Item = Option<BodyRole>>,
    ) -> impl Iterator<Item = &'a DecodedEntity> {
        let mut selected = SmallVec::<[(&DecodedEntity, Option<BodyRole>, Option<&str>); 2]>::new();
        let mut has_primary = false;
        for (rep, role) in representations.iter().zip(roles) {
            let rep_type = effective_element_rep_type(element, rep);
            match self {
                Self::Any => selected.push((rep, None, None)),
                Self::Where(keep) => {
                    if keep(element, rep, rep_type) {
                        selected.push((rep, None, None));
                    }
                }
                _ if is_drawing_camera_annotation(element) => break,
                _ if rep_type.is_some_and(|ty| self.admits_non_body(element, rep, ty)) => {
                    selected.push((rep, None, rep_type));
                }
                _ => {
                    if let Some(role) = role {
                        has_primary |= role == BodyRole::Primary;
                        if self.admits_body(rep_type) {
                            selected.push((rep, Some(role), rep_type));
                        }
                    }
                }
            }
        }
        // Deduplicate mapped geometry after filtering. A direct fallback or
        // auxiliary solid cannot stand in for a mapped Body.
        let eligible = move |role| role != Some(BodyRole::Alternative) || !has_primary;
        let direct = matches!(self, Self::Meshed) && selected.iter().any(|(_, role, ty)| {
            role.is_some() && eligible(*role) && ty.is_some_and(is_direct_body_representation)
        });
        selected.into_iter().filter_map(move |(rep, role, ty)| {
            (eligible(role) && !(direct && ty == Some("MappedRepresentation"))).then_some(rep)
        })
    }

    fn admits_non_body(self, element: &DecodedEntity, rep: &DecodedEntity, rep_type: &str) -> bool {
        use crate::router::{annotation, structural};
        match self {
            Self::Meshed => match rep.ifc_type {
                IfcType::IfcShapeRepresentation => {
                    annotation::accepts(element, rep_type)
                        || annotation::accepts_tessellated_panel(element, rep, rep_type)
                        || structural::accepts(element, rep_type)
                }
                IfcType::IfcTopologyRepresentation => structural::accepts(element, rep_type),
                _ => false,
            },
            Self::RtcVotable => {
                rep.ifc_type == IfcType::IfcTopologyRepresentation
                    && element.ifc_type.is_subtype_of(IfcType::IfcStructuralSurfaceMember)
                    && structural::accepts(element, rep_type)
            }
            _ => false,
        }
    }

    fn admits_body(self, rep_type: Option<&str>) -> bool {
        match self {
            Self::Meshed => rep_type.is_none_or(is_body_representation),
            Self::Body => rep_type.is_some_and(is_body_representation),
            Self::RtcVotable => rep_type.is_some_and(is_rtc_votable_representation),
            _ => false,
        }
    }
}

/// Whether `element` is a Bonsai drawing camera: an `IfcAnnotation` whose
/// `ObjectType` is `DRAWING`. Bonsai makes each
/// drawing (plan, section, elevation, schedule) such an annotation, with an
/// `EPset_Drawing` property set and the camera's extent as a box body; it is
/// the drawing's frame, never part of the building. Bonsai itself selects
/// drawings by this test: IfcOpenShell `src/bonsai/bonsai/bim/module/drawing/operator.py`
/// (`ObjectType == "DRAWING"` over `IfcAnnotation`) and `prop.py`
/// (`EPset_Drawing`). Other annotations (grid, text, markup) are untouched.
pub(crate) fn is_drawing_camera_annotation(element: &DecodedEntity) -> bool {
    element.ifc_type == IfcType::IfcAnnotation
        && element
            .string_at(slot::IfcAnnotation::OBJECT_TYPE)
            .is_some_and(|t| t.trim().eq_ignore_ascii_case("DRAWING"))
}

/// Select product representations by their attributes when only the decoded
/// representations are available. File-backed callers also resolve contexts
/// through [`meshed_representations_with_context`] or `ProductShape::select`.
pub fn meshed_representations<'a>(
    element: &DecodedEntity,
    representations: &'a [DecodedEntity],
) -> impl Iterator<Item = &'a DecodedEntity> {
    Select::Meshed.representations(element, representations, representations.iter().map(body_role))
}

/// Select the same representations that the product mesh path renders,
/// including the source's context check and the independent annotation and
/// structural topology paths. For callers with their own shallow list reader.
pub fn meshed_representations_with_context<'a>(
    element: &DecodedEntity,
    representations: &'a [DecodedEntity],
    decoder: &mut EntityDecoder,
) -> impl Iterator<Item = &'a DecodedEntity> {
    Select::Meshed.representations(element, representations, body_roles(representations, decoder).into_iter())
}

/// Filter already scheduled standalone type maps by their MappedRepresentation
/// roles. Inspect all authored siblings: an occurrence may already use the
/// Body map, in which case its alternate should not be emitted at the origin.
pub fn retain_body_type_maps(
    authored: &[u32],
    planned: &mut Vec<(u32, u8)>,
    decoder: &mut EntityDecoder,
) {
    if planned.is_empty() {
        return;
    }
    let mut has_primary = false;
    let mut roles = rustc_hash::FxHashMap::default();
    for &id in authored {
        let Some(rep) = decoder.decode_by_id(id).ok()
            .filter(|map| map.ifc_type == IfcType::IfcRepresentationMap)
            .and_then(|map| map.ref_at(slot::IfcRepresentationMap::MAPPED_REPRESENTATION))
            .and_then(|id| decoder.decode_by_id(id).ok())
        else {
            // Malformed sources retain their normal admission and diagnostics.
            continue;
        };
        let role = contextual_body_role(&rep, decoder);
        has_primary |= role == Some(BodyRole::Primary);
        roles.insert(id, role.filter(|_| effective_rep_type(&rep).is_none_or(is_body_representation)));
    }
    planned.retain(|(id, _)| match roles.get(id) {
        None | Some(Some(BodyRole::Primary)) => true,
        Some(Some(BodyRole::Alternative)) => !has_primary,
        Some(None) => false,
    });
}
