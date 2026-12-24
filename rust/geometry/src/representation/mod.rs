// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The structural home of a product's representations: the
//! `Representation(6) → IfcProductDefinitionShape.Representations(2) → Items(3)`
//! chain, which representations a caller means ([`Select`]) and a visitor walk
//! over the items and the `IfcMappedItem`s among them ([`RepresentationWalk`]).
//!
//! Decoder-only: this module meshes nothing and owns no cache. The router,
//! RTC-vote probes and the layer slicer are all callers of it.

pub(crate) mod first_seen;
pub(crate) mod mapped_transform;
pub(crate) mod product_budget;
mod refusal;
mod select;
pub(crate) mod source_facts;
pub(crate) mod structural;
mod tiers;
pub(crate) use tiers::BodyTier;
mod type_maps;
pub use type_maps::retain_body_type_maps;
pub use structural::{mapped_item_representation_id, pds_representation_ids, product_shape_id, rep_item_ids};
pub(crate) mod unwrap;
mod walk;
pub use select::{
    is_non_body_meshed_representation, meshed_representations,
    meshed_representations_with_context, Select,
};
pub(crate) use walk::ProductFallback;
pub use walk::{Flow, MappedLevel, NestedMaps, RepresentationWalk, WalkCtx, WalkBudgetRefusal, WalkRefusal, WalkVisitor, MAX_WALK_LEVELS};

pub(crate) use select::{
    casts_origin_vote, effective_element_rep_type, effective_rep_type, is_body_representation,
    is_drawing_camera_annotation,
};

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// Why a product's shape chain could not be read. [`ShapeError`] converts into
/// the geometry [`Error`](crate::Error) with the exact message text the strict
/// element paths have always reported.
#[derive(Debug)]
pub enum ShapeError {
    /// The product has no attribute 6 at all.
    NoRepresentationAttribute { element: u32 },
    /// Attribute 6 is a reference that does not resolve.
    Unresolved,
    /// Attribute 6 resolves to something other than an `IfcProductDefinitionShape`.
    NotAProductDefinitionShape(IfcType),
    /// The `IfcProductDefinitionShape` has no `Representations` attribute.
    MissingRepresentations,
    /// A representation has no `Items` attribute.
    MissingItems,
    /// The decoder failed on a reference.
    Decode(ifc_lite_core::Error),
}

impl From<ifc_lite_core::Error> for ShapeError {
    fn from(error: ifc_lite_core::Error) -> Self {
        ShapeError::Decode(error)
    }
}

impl From<ShapeError> for crate::Error {
    fn from(error: ShapeError) -> Self {
        match error {
            ShapeError::NoRepresentationAttribute { element } => crate::Error::geometry(format!(
                "Element #{element} has no representation attribute"
            )),
            ShapeError::Unresolved => {
                crate::Error::geometry("Failed to resolve representation".to_string())
            }
            ShapeError::NotAProductDefinitionShape(found) => crate::Error::geometry(format!(
                "Expected IfcProductDefinitionShape, got {found}"
            )),
            ShapeError::MissingRepresentations => crate::Error::geometry(
                "IfcProductDefinitionShape missing Representations".to_string(),
            ),
            ShapeError::MissingItems => {
                crate::Error::geometry("IfcShapeRepresentation missing Items".to_string())
            }
            ShapeError::Decode(error) => crate::Error::CoreError(error),
        }
    }
}

/// `IfcProductDefinitionShape.Representations` of a product, decoded once.
pub struct ProductShape {
    /// The `IfcProductDefinitionShape`'s id.
    pub id: u32,
    representations: Vec<DecodedEntity>,
    body_roles: smallvec::SmallVec<[Option<select::BodyRole>; 2]>,
    tiers: tiers::Tiers,
}

/// The shape of `element`: `Ok(None)` iff its `Representation` (attribute 6) is
/// `$`. Every other malformation is an `Err` carrying today's message text; the
/// probes that abstain on malformed input call `.ok().flatten()`, so the
/// leniency stays visible at the call site.
pub fn product_shape(element: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Option<ProductShape>, ShapeError> {
    product_shape_with_type_check(element, decoder, true)
}

// Opening probes historically admit the same slots on any shape record type.
// Keep that policy private: strict public product_shape admission is unchanged.
pub(crate) fn product_shape_unchecked(
    element: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Option<ProductShape>, ShapeError> {
    product_shape_with_type_check(element, decoder, false)
}

fn product_shape_with_type_check(
    element: &DecodedEntity,
    decoder: &mut EntityDecoder,
    check_type: bool,
) -> Result<Option<ProductShape>, ShapeError> {
    // Here and in `rep_items`, records arrive through file references, so read schema
    // positions without an owner check: a malformed record stays an Err, not a panic.
    let attr = element
        .attr(slot::IfcProduct::REPRESENTATION.index())
        .ok_or(ShapeError::NoRepresentationAttribute { element: element.id })?;
    if attr.is_null() {
        return Ok(None);
    }
    let shape = decoder.resolve_ref(attr)?.ok_or(ShapeError::Unresolved)?;
    // IFC2X3 types `Representation` as the then non-abstract
    // `IfcProductRepresentation`, and AxisVM writes one for every structural
    // curve member (#9668). Admitted for structural members only: elsewhere
    // it stays malformed (#7781).
    let bare_structural = shape.ifc_type == IfcType::IfcProductRepresentation
        && element.ifc_type.is_subtype_of(IfcType::IfcStructuralMember);
    if check_type && shape.ifc_type != IfcType::IfcProductDefinitionShape && !bare_structural {
        return Err(ShapeError::NotAProductDefinitionShape(shape.ifc_type));
    }
    let list = shape
        .attr(slot::IfcProductRepresentation::REPRESENTATIONS.index())
        .ok_or(ShapeError::MissingRepresentations)?;
    let representations = decoder.resolve_ref_list(list)?;
    let body_roles = select::body_roles(&representations, decoder);
    let tiers = tiers::Tiers::predicted(element, &representations, &body_roles, decoder);
    Ok(Some(ProductShape { id: shape.id, representations, body_roles, tiers }))
}

impl ProductShape {
    /// One body tier's representations: what one pass of the mesh program
    /// walks. `element` is the product this shape was read for.
    pub(crate) fn tier<'a>(&'a self, element: &DecodedEntity, tier: BodyTier)
        -> impl Iterator<Item = &'a DecodedEntity> + 'a {
        self.tiers.select(&self.representations, element, tier).into_iter()
    }

    /// The tier the mesh program tries when `tier` yields no triangles.
    pub(crate) fn tier_after(&self, tier: BodyTier) -> Option<BodyTier> {
        self.tiers.after(tier)
    }

    /// The predicted tier's body and surface representations, in list order:
    /// [`Select::Meshed`] without the annotation, panel and structural shapes
    /// drawn beside the body.
    pub(crate) fn drawn_body<'a>(&'a self, element: &DecodedEntity) -> impl Iterator<Item = &'a DecodedEntity> + 'a {
        self.tiers.drawn_body(&self.representations, element).into_iter()
    }

    /// Every representation, in list order.
    pub fn representations(&self) -> &[DecodedEntity] {
        &self.representations
    }

    /// The representations `select` admits for `element` (the product this
    /// shape was read for), in list order; [`Select::RtcVotable`] puts the
    /// drawn body tier first.
    pub fn select<'a>(
        &'a self,
        element: &DecodedEntity,
        select: Select,
    ) -> impl Iterator<Item = &'a DecodedEntity> + 'a {
        select.representations(element, &self.representations, &self.body_roles, &self.tiers)
    }
}

/// All representations the mesh program may attempt, including later body
/// tiers. The caller already admitted the product's representation list.
#[inline(never)]
pub(crate) fn topology_mesh_representations<'a>(
    element: &DecodedEntity,
    representations: &'a [DecodedEntity],
    decoder: &mut EntityDecoder<'_>,
) -> Vec<&'a DecodedEntity> {
    if product_budget::is_reference_only_opening(element, decoder) {
        return representations
            .iter()
            .filter(|rep| effective_element_rep_type(element, rep) == Some("Reference"))
            .collect();
    }
    let roles = select::body_roles(representations, decoder);
    let tiers = tiers::Tiers::new(element, representations, &roles);
    representations
        .iter()
        .zip(tiers.slots.iter())
        .filter_map(|(rep, slot)| slot.is_some().then_some(rep))
        .collect()
}

/// `Items` (attribute 3) of an `IfcShapeRepresentation`, an
/// `IfcTopologyRepresentation` or a mapped representation, decoded.
pub fn rep_items(
    rep: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Vec<DecodedEntity>, ShapeError> {
    let items = rep
        .attr(slot::IfcRepresentation::ITEMS.index())
        .ok_or(ShapeError::MissingItems)?;
    Ok(decoder.resolve_ref_list(items)?)
}

#[cfg(test)]
mod walk_tests;

#[cfg(test)]
mod work_budget_tests;

#[cfg(test)]
mod entry_policy_tests;

#[cfg(test)]
mod work_budget_regression_tests;
