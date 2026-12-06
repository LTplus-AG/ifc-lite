// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which of a product's representations a caller means: the single canonical
//! definition of which `IfcShapeRepresentation`s carry renderable body geometry
//! ([`Select::Meshed`]) and the other questions asked of the same list.

use super::tiers::{BodyTier, Tiers};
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
            | "Surface"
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
    !matches!(rep_type, "Surface" | "Surface3D" | "AdvancedSurface" | "SectionedSurface")
        && is_body_representation(rep_type)
}

/// Whether an RTC-votable `rep` may cast that vote: it holds an item other
/// than a bare surface. A surface item (bounded, elementary, swept or
/// B-spline) carries its own coordinates, which the vertex probe does not
/// read, so a rep of surfaces alone abstains as a surface rep type does.
/// So does a structural member's topology rep of edges, loops, paths or
/// mapped items alone: the probe reads an edge's vertex, through a map too,
/// when it can, so one reaching this fallback carries coordinates it could
/// not read (#12087 review). A curve member's shape rep typed `Edge` abstains
/// whatever it holds: only its edges are meshed, and the probe read none. A
/// body shape rep of bare edges still votes, as before that review.
pub(crate) fn casts_origin_vote(rep: &DecodedEntity, decoder: &mut EntityDecoder) -> bool {
    if rep.ifc_type == IfcType::IfcShapeRepresentation && is_edge_typed(rep) {
        return false;
    }
    let mut items = super::rep_item_ids(rep).peekable();
    // A rep with no items votes as before; only all-surface reps and
    // topology reps of edges, loops, paths or mapped items alone abstain.
    if items.peek().is_none() {
        return true;
    }
    // Only a topology rep's items abstain this way; the one compare also spares every
    // body rep three parent-chain walks (fzk-haus preprocess Ir).
    let topology = rep.ifc_type == IfcType::IfcTopologyRepresentation;
    items.any(|id| {
        decoder.decode_by_id(id).map_or(true, |item| {
            !(item.ifc_type.is_subtype_of(IfcType::IfcSurface)
                || item.ifc_type.as_str().eq_ignore_ascii_case("IFCCONICALSURFACE")
                || topology
                    && (item.ifc_type == IfcType::IfcMappedItem
                        || [IfcType::IfcEdge, IfcType::IfcLoop, IfcType::IfcPath].into_iter().any(|t| item.ifc_type.is_subtype_of(t))))
        })
    })
}

/// Whether `rep`'s [`effective_rep_type`] is `Edge`, the type
/// `Select::admits_non_body` admits a curve member's shape rep under. A type
/// that starts with a non-blank character is its own effective type, so the
/// common case skips the trim and the identifier fallback (fzk-haus
/// preprocess Ir).
fn is_edge_typed(rep: &DecodedEntity) -> bool {
    match rep.string_at(slot::IfcRepresentation::REPRESENTATION_TYPE) {
        Some(ty) if ty.starts_with(|c: char| !c.is_whitespace()) => ty == "Edge",
        _ => effective_rep_type(rep) == Some("Edge"),
    }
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
    let non_blank = |index| shape_rep.get_string(index).filter(|value| !value.trim().is_empty());
    non_blank(2).or_else(|| {
        let identifier = non_blank(1)?;
        let trimmed = identifier.trim();
        if trimmed.eq_ignore_ascii_case("Body") || trimmed.eq_ignore_ascii_case("Body-FallBack") {
            Some("Body")
        } else if trimmed.eq_ignore_ascii_case("Surface") {
            Some("Surface")
        } else {
            Some(identifier)
        }
    })
}

/// Opening Reference geometry describes an existing hole. Callers that
/// classify Reference-only openings need the identifier even when the
/// representation also declares a geometric type (#4433).
pub(crate) fn effective_element_rep_type<'a>(element: &DecodedEntity, shape_rep: &'a DecodedEntity) -> Option<&'a str> {
    if element.ifc_type.is_subtype_of(IfcType::IfcOpeningElement)
        && shape_rep.get_string(1).is_some_and(|id| id.trim().eq_ignore_ascii_case("Reference")) {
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
    /// definition of "what renders". When a product has an alternative to its
    /// Body (a mapped Body beside a direct one, or `Body-FallBack`), this is
    /// the tier predicted to draw when a decoder can read item types
    /// ([`meshed_representations_with_context`]); without one,
    /// [`meshed_representations`] keeps the preferred tier. The mesh program
    /// itself tries the tiers in order and moves on when one yields no
    /// triangles.
    Meshed,
    /// `IfcShapeRepresentation`s whose effective type is body geometry, with no
    /// mapped-duplicate exclusion (material-layer slicing).
    Body,
    /// What may cast an RTC vote: `IfcShapeRepresentation`s of an
    /// RTC-votable body type, plus a structural member's `Face` or `Edge`
    /// topology representation and a curve member's shape rep typed `Edge`.
    /// Every body tier, the predicted one first: all tiers describe the same
    /// object, so a later tier's vertex is evidence when the drawn tier has
    /// none the probe can read.
    RtcVotable,
    /// Every representation.
    Any,
    /// A caller predicate over `(element, representation, effective type)`.
    Where(fn(&DecodedEntity, &DecodedEntity, Option<&str>) -> bool),
}

/// IFC4.3 IfcShapeRepresentation tables A and B define purpose and item type
/// independently. The 3D view prefers Body and uses Body-FallBack in its
/// absence or when no Body yields a mesh (see [`super::tiers`]). Unnamed and
/// application-defined shapes and standalone analytical surfaces keep
/// type-based admission in the absence of an admitted Body.
/// A mapped occurrence takes its role from the containing representation.
/// https://standards.buildingsmart.org/IFC/DEV/IFC4_3/HTML/lexical/IfcShapeRepresentation.html
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum BodyRole {
    Primary,
    Fallback,
    Legacy,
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
    if id.eq_ignore_ascii_case("Body-FallBack") {
        return Some(BodyRole::Fallback);
    }
    let named = |ids: &[&str]| ids.iter().any(|aux| id.eq_ignore_ascii_case(aux));
    // Table 1 defines these as 3D volumes beside the body, never the body.
    if named(&["Clearance", "Box", "Reference"]) {
        return None;
    }
    // Point, curve, 2D and light-source identifiers. A direct solid or surface
    // RepresentationType contradicts them; the geometry it names is what the
    // items are, so the shape is admitted like an unnamed one. A mapped type
    // takes its kind from the mapped source and so does not contradict.
    if named(&["Axis", "FootPrint", "Lighting", "Annotation", "Profile", "CoG"]) {
        let ty = rep.string_at(slot::IfcRepresentation::REPRESENTATION_TYPE).unwrap_or_default().trim();
        return is_direct_body_representation(ty).then_some(BodyRole::Legacy);
    }
    Some(BodyRole::Legacy)
}

pub(super) fn contextual_body_role(
    rep: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<BodyRole> {
    body_role(rep).filter(|_| {
        rep.ref_at(slot::IfcRepresentation::CONTEXT_OF_ITEMS)
            .is_none_or(|id| decoder.representation_context_is_3d(id))
    })
}

pub(super) fn body_roles(
    representations: &[DecodedEntity],
    decoder: &mut EntityDecoder,
) -> SmallVec<[Option<BodyRole>; 2]> {
    representations.iter().map(|rep| contextual_body_role(rep, decoder)).collect()
}

impl Select {
    pub(super) fn representations<'a>(
        self,
        element: &DecodedEntity,
        representations: &'a [DecodedEntity],
        roles: &[Option<BodyRole>],
        tiers: &Tiers,
    ) -> smallvec::IntoIter<[&'a DecodedEntity; 2]> {
        let reps = representations.iter().zip(roles.iter().copied());
        let selected: SmallVec<[&DecodedEntity; 2]> = match self {
            Self::Any => representations.iter().collect(),
            Self::Where(keep) => representations
                .iter()
                .filter(|rep| keep(element, rep, effective_element_rep_type(element, rep)))
                .collect(),
            _ if is_drawing_camera_annotation(element) => SmallVec::new(),
            Self::Meshed => tiers.select(representations, element, tiers.drawn),
            Self::RtcVotable => {
                let mut votable: SmallVec<[(BodyTier, &DecodedEntity); 2]> = reps
                    .zip(&tiers.slots)
                    .filter_map(|((rep, role), slot)| {
                        let ty = effective_element_rep_type(element, rep);
                        let admitted = ty.is_some_and(|ty| self.admits_non_body(element, rep, ty))
                            || (role.is_some() && self.admits_body(ty));
                        slot.filter(|_| admitted).map(|slot| (slot.tier, rep))
                    })
                    .collect();
                // Stable: list order within a tier, the drawn tier first.
                votable.sort_by_key(|(tier, _)| (*tier != tiers.drawn, *tier));
                votable.into_iter().map(|(_, rep)| rep).collect()
            }
            Self::Body => {
                // Primary bodies, with no mapped-duplicate exclusion; any
                // admitted body shape when there is no Body.
                let body: SmallVec<[(&DecodedEntity, BodyRole); 2]> = reps
                    .filter_map(|(rep, role)| {
                        role.filter(|_| self.admits_body(effective_element_rep_type(element, rep))).map(|role| (rep, role))
                    })
                    .collect();
                let has_primary = reps_have_primary(element, representations, roles);
                body.into_iter()
                    .filter(|(_, role)| !has_primary || *role == BodyRole::Primary)
                    .map(|(rep, _)| rep)
                    .collect()
            }
        };
        selected.into_iter()
    }

    pub(super) fn admits_non_body(self, element: &DecodedEntity, rep: &DecodedEntity, rep_type: &str) -> bool {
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
            // A member's topology votes, and so does a curve member's edge
            // written as a shape rep (both abstain when the edge does not
            // read, `casts_origin_vote`); a mapped face votes through its map,
            // as a direct one does. A mapped curve member's shape rep does not:
            // the origin-vote abstain reads its IfcMappedItem, not the edge.
            Self::RtcVotable => {
                // One subtype walk per rep: the arm runs for every rep of
                // every sampled element (fzk-haus preprocess Ir).
                let member = match rep.ifc_type {
                    IfcType::IfcTopologyRepresentation => IfcType::IfcStructuralMember,
                    IfcType::IfcShapeRepresentation if rep_type == "MappedRepresentation" => {
                        IfcType::IfcStructuralSurfaceMember
                    }
                    IfcType::IfcShapeRepresentation if rep_type == "Edge" => IfcType::IfcStructuralCurveMember,
                    _ => return false,
                };
                element.ifc_type.is_subtype_of(member) && structural::accepts(element, rep_type)
            }
            _ => false,
        }
    }

    pub(super) fn admits_body(self, rep_type: Option<&str>) -> bool {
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

/// Whether `rep` is admitted by the mesher on the annotation path (fill-only
/// `Annotation2D` / `Surface2D` or tessellated annotation panel), using the
/// same [`effective_element_rep_type`] fallback that `Select::Meshed` uses.
pub fn is_annotation_meshed_representation(element: &DecodedEntity, rep: &DecodedEntity) -> bool {
    if rep.ifc_type != IfcType::IfcShapeRepresentation {
        return false;
    }
    let Some(rep_type) = effective_element_rep_type(element, rep) else {
        return false;
    };
    crate::router::annotation::accepts(element, rep_type)
        || crate::router::annotation::accepts_tessellated_panel(element, rep, rep_type)
}

/// Select product representations by their attributes when only the decoded
/// representations are available. File-backed callers also resolve contexts
/// through [`meshed_representations_with_context`] or `ProductShape::select`.
/// With no decoder to read item types, a product with an alternative to its
/// Body keeps the preferred tier here.
pub fn meshed_representations<'a>(
    element: &DecodedEntity,
    representations: &'a [DecodedEntity],
) -> impl Iterator<Item = &'a DecodedEntity> {
    let roles: SmallVec<[Option<BodyRole>; 2]> = representations.iter().map(body_role).collect();
    let tiers = Tiers::new(element, representations, &roles);
    Select::Meshed.representations(element, representations, &roles, &tiers)
}

/// Select the same representations that the product mesh path renders,
/// including the source's context check, the predicted body tier and the
/// independent annotation and structural topology paths. For callers with
/// their own shallow list reader.
pub fn meshed_representations_with_context<'a>(
    element: &DecodedEntity,
    representations: &'a [DecodedEntity],
    decoder: &mut EntityDecoder,
) -> impl Iterator<Item = &'a DecodedEntity> {
    let roles = body_roles(representations, decoder);
    let tiers = Tiers::predicted(element, representations, &roles, decoder);
    Select::Meshed.representations(element, representations, &roles, &tiers)
}

/// Whether a primary Body is admitted, so unnamed shapes and Body-FallBack
/// stand aside.
fn reps_have_primary(element: &DecodedEntity, representations: &[DecodedEntity], roles: &[Option<BodyRole>]) -> bool {
    representations.iter().zip(roles).any(|(rep, role)| {
        *role == Some(BodyRole::Primary) && Select::Meshed.admits_body(effective_element_rep_type(element, rep))
    })
}
