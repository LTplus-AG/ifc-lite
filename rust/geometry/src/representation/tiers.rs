// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The order in which the mesh path tries a product's body representations,
//! and the reader-side prediction of which one it draws.
//!
//! IFC4.3 `IfcShapeRepresentation`: the 3D view prefers `Body` and uses
//! `Body-FallBack` when no Body is usable. A mapped Body that duplicates a
//! direct Body (#4699) is not drawn with it, but it is still a Body, so it is
//! tried before `Body-FallBack`. The mesh program walks the tiers in order and
//! moves on only when a tier yields no triangles. Readers that cannot mesh
//! (RTC vote, void and opening probes, export walks, appearance edits) take
//! [`Tiers::drawn`], predicted once per product shape.

use super::select::{
    effective_element_rep_type, is_body_representation, is_direct_body_representation, BodyRole, Select,
};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
use smallvec::SmallVec;

/// Items read per tier before the prediction stops looking and assumes the
/// tier draws. Prediction runs before the mesh walk charges its budget, so it
/// must stay a constant cost per product.
const PREDICTION_ITEMS: usize = 16;

/// One pass of the mesh path over a product's body representations.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Default)]
pub(crate) enum BodyTier {
    /// The admitted Body (or, absent one, every admitted shape), together
    /// with the annotation and structural representations drawn beside it.
    #[default]
    Preferred,
    /// A mapped Body set aside because the product also has a direct Body.
    Mapped,
    /// `Body-FallBack`.
    FallBack,
}

/// Where one representation is drawn: its tier, and whether it reached that
/// tier as body geometry (`body`) or as an annotation/structural shape.
#[derive(Clone, Copy)]
pub(super) struct Slot {
    pub(super) tier: BodyTier,
    pub(super) body: bool,
}

/// Per-representation tiers of one product, and the tier readers take.
#[derive(Default)]
pub(super) struct Tiers {
    pub(super) slots: SmallVec<[Option<Slot>; 2]>,
    pub(super) drawn: BodyTier,
}

impl Tiers {
    /// Classify `representations` without predicting: readers that cannot
    /// decode items keep the preferred tier.
    pub(super) fn new(element: &DecodedEntity, representations: &[DecodedEntity], roles: &[Option<BodyRole>]) -> Self {
        Self { slots: classify(element, representations, roles), drawn: BodyTier::Preferred }
    }

    /// Classify and predict the drawn tier from the item types.
    pub(super) fn predicted(
        element: &DecodedEntity,
        representations: &[DecodedEntity],
        roles: &[Option<BodyRole>],
        decoder: &mut EntityDecoder,
    ) -> Self {
        let mut tiers = Self::new(element, representations, roles);
        tiers.drawn = tiers.predict(element, representations, decoder);
        tiers
    }

    /// The tiers present, in the order the mesh program tries them.
    pub(super) fn present(&self) -> SmallVec<[BodyTier; 3]> {
        let tried = [BodyTier::Preferred, BodyTier::Mapped, BodyTier::FallBack];
        tried.into_iter().filter(|&tier| self.slots.iter().flatten().any(|slot| slot.tier == tier)).collect()
    }

    /// The tier the mesh program tries after `tier`, if any.
    pub(super) fn after(&self, tier: BodyTier) -> Option<BodyTier> {
        self.present().into_iter().find(|next| *next > tier)
    }

    /// The representations of one tier, in list order. Within a tier a mapped
    /// representation is dropped when direct body geometry is present (#4699).
    pub(super) fn select<'a>(&self, representations: &'a [DecodedEntity], element: &DecodedEntity, tier: BodyTier)
        -> SmallVec<[&'a DecodedEntity; 2]> {
        self.indices(representations, element, tier).into_iter().map(|index| &representations[index]).collect()
    }

    /// The drawn tier's representations that reach it as body geometry of a
    /// body or surface type: [`Self::select`] of [`Self::drawn`] without the
    /// annotation and structural shapes drawn beside the body.
    pub(super) fn drawn_body<'a>(&self, representations: &'a [DecodedEntity], element: &DecodedEntity)
        -> SmallVec<[&'a DecodedEntity; 2]> {
        self.indices(representations, element, self.drawn).into_iter()
            .filter(|&index| self.slots[index].is_some_and(|slot| slot.body))
            .map(|index| &representations[index])
            .filter(|rep| effective_element_rep_type(element, rep).is_some_and(is_body_representation))
            .collect()
    }

    fn indices(&self, representations: &[DecodedEntity], element: &DecodedEntity, tier: BodyTier)
        -> SmallVec<[usize; 2]> {
        let ty = |index: usize| effective_element_rep_type(element, &representations[index]);
        let in_tier: SmallVec<[(usize, bool); 2]> = self.slots.iter().enumerate()
            .filter_map(|(index, slot)| slot.filter(|slot| slot.tier == tier).map(|slot| (index, slot.body)))
            .collect();
        let direct = in_tier.iter().any(|&(index, body)| body && ty(index).is_some_and(is_direct_body_representation));
        in_tier.into_iter()
            .filter(|&(index, _)| !(direct && ty(index) == Some("MappedRepresentation")))
            .map(|(index, _)| index)
            .collect()
    }

    /// The first tier holding something the mesh program can draw: an
    /// annotation or structural shape, a mapped item, or an item with a
    /// processor. This is a prediction from item types alone: a tier whose
    /// supported items mesh empty (a zero-depth extrusion, a degenerate face
    /// set, an unsupported CSG primitive) predicts as drawn, while the mesh
    /// program moves past it. An unreadable item counts as drawable, because
    /// the mesh program fails the product on it rather than falling back. A
    /// tier with more than [`PREDICTION_ITEMS`] undrawable items also counts.
    fn predict(&self, element: &DecodedEntity, representations: &[DecodedEntity], decoder: &mut EntityDecoder)
        -> BodyTier {
        let present = self.present();
        if present.len() < 2 {
            return present.first().copied().unwrap_or_default();
        }
        let member = element.ifc_type.is_subtype_of(IfcType::IfcStructuralMember);
        let drawable = |item: &DecodedEntity| {
            item.ifc_type == IfcType::IfcMappedItem
                || crate::router::builtin_family(&item.ifc_type).is_some()
                || (member && crate::processors::MEMBER_FACE_TYPES.contains(&item.ifc_type))
        };
        for &tier in &present {
            let mut items = 0;
            for index in self.indices(representations, element, tier) {
                if !self.slots[index].is_some_and(|slot| slot.body) {
                    return tier;
                }
                for id in super::rep_item_ids(&representations[index]) {
                    if items == PREDICTION_ITEMS {
                        return tier;
                    }
                    items += 1;
                    if decoder.decode_by_id(id).map_or(true, |item| drawable(&item)) {
                        return tier;
                    }
                }
            }
        }
        present[0]
    }
}

/// Which pass draws each representation; `None` for one no pass draws.
fn classify(element: &DecodedEntity, representations: &[DecodedEntity], roles: &[Option<BodyRole>])
    -> SmallVec<[Option<Slot>; 2]> {
    if super::is_drawing_camera_annotation(element) {
        return representations.iter().map(|_| None).collect();
    }
    let types: SmallVec<[Option<&str>; 2]> =
        representations.iter().map(|rep| effective_element_rep_type(element, rep)).collect();
    let non_body = |index: usize| {
        types[index].is_some_and(|ty| Select::Meshed.admits_non_body(element, &representations[index], ty))
    };
    let body = |index: usize| !non_body(index) && roles[index].is_some() && Select::Meshed.admits_body(types[index]);
    let primary = |index: usize| body(index) && roles[index] == Some(BodyRole::Primary);
    let has_primary = (0..representations.len()).any(primary);
    let direct_primary =
        (0..representations.len()).any(|index| primary(index) && types[index].is_some_and(is_direct_body_representation));
    (0..representations.len())
        .map(|index| {
            if non_body(index) {
                return Some(Slot { tier: BodyTier::Preferred, body: false });
            }
            if !body(index) {
                return None;
            }
            let tier = match roles[index]? {
                _ if !has_primary => BodyTier::Preferred,
                BodyRole::Primary if direct_primary && types[index] == Some("MappedRepresentation") => BodyTier::Mapped,
                BodyRole::Primary => BodyTier::Preferred,
                BodyRole::Fallback => BodyTier::FallBack,
                // An unnamed shape never stands in for an admitted Body.
                BodyRole::Legacy => return None,
            };
            Some(Slot { tier, body: true })
        })
        .collect()
}
