// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The visitor walk over a product's representation items and the
//! `IfcMappedItem`s among them: `Items → MappingSource → MappedRepresentation →
//! Items`, in DFS pre-order and list order.
//!
//! Decoder-only. The walk meshes nothing and owns no cache; what a visit does
//! (mesh, vote, count, slice) is the caller's [`WalkVisitor`]. Mapped nesting
//! is bounded by a depth cap AND a path-scoped visited set (AGENTS.md "Bounding
//! walks"): the set is entered on `enter_map` and left on `leave_map`, so a
//! source reached twice along different branches is a shared DAG node, not a
//! cycle. The nesting is at most [`MAX_MAPPED_ITEM_DEPTH`](ifc_lite_core::MAX_MAPPED_ITEM_DEPTH)
//! levels for geometry callers. An explicit task stack avoids native recursion;
//! a finite expansion budget also bounds branching acyclic DAGs.

use super::{product_shape, Select, ShapeError};
use ifc_lite_core::slot::IfcRepresentationMap;
use ifc_lite_core::{DecodedEntity, EntityDecoder};

mod engine;

#[cfg(test)]
mod engine_tests;

/// What an `IfcMappedItem` among the items means to the walk.
#[derive(Clone, Copy)]
pub enum NestedMaps {
    /// Descend into every mapped item, in list order, to `max_depth` levels
    /// (the mesh walks). `max_levels` independently caps mapped-level attempts
    /// and materialized Items members across one walk. Every mapped attempt
    /// pays, since each expands a shared source. A first read of a distinct
    /// Items list pays only for its repeated references (#9102); every
    /// further read pays in full. Exhaustion reports [`WalkRefusal::Budget`]
    /// and stops globally.
    Expand { max_depth: u32, max_levels: u32 },
    /// A nested map ends the walk with [`WalkRefusal::TooDeep`] and nothing
    /// after it is visited: the source is not shareable (don't-bake instancing).
    Refuse,
    /// Hand the `IfcMappedItem` itself to `item` and do not descend (direct
    /// walks that delegate mapped items).
    Leaf,
    /// Descend into the FIRST mapped item of each level only, after the level's
    /// own non-mapped items; never branches (the RTC vote).
    FirstChain { max_depth: u32 },
}

/// A visitor's answer.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Flow {
    Continue,
    /// Do not descend into this mapped source (answer to `enter_map`); an
    /// ordinary item treats it as `Continue`.
    SkipChildren,
    /// End the whole walk.
    Stop,
}

pub use super::refusal::{WalkBudgetRefusal, WalkRefusal};

/// Recommended default for both independent Expand work meters.
pub const MAX_WALK_LEVELS: u32 = 1 << 16;

/// One `IfcMappedItem → IfcRepresentationMap → MappedRepresentation` level.
#[derive(Clone)]
pub struct MappedLevel {
    /// The `IfcMappedItem`.
    pub item: DecodedEntity,
    /// Its `IfcRepresentationMap`: the key of the shared source.
    pub map: DecodedEntity,
    /// The map's `MappedRepresentation`.
    pub mapped_rep: DecodedEntity,
}

impl MappedLevel {
    /// `MappingTarget · MappingOrigin` of this level, unscaled (file units);
    /// `None` when neither contributes. Callers scale: the router with its
    /// `scale_transform`, the symbolic walk with its unit scale.
    pub fn local_transform(
        &self,
        decoder: &mut EntityDecoder,
    ) -> crate::Result<Option<nalgebra::Matrix4<f64>>> {
        super::mapped_transform::mapped_item_local_transform(&self.item, &self.map, decoder)
    }
}

/// Where a visit happens.
pub struct WalkCtx<'a> {
    /// The product being walked; `None` when entered at a map or mapped item.
    pub element: Option<&'a DecodedEntity>,
    /// The representation holding the item; `None` when entered below the top.
    pub shape_rep: Option<&'a DecodedEntity>,
    /// The mapped levels entered so far, outermost first; empty for a direct item.
    pub path: &'a [MappedLevel],
}

pub trait WalkVisitor {
    /// A representation of the product, before its items.
    fn shape_rep(&mut self, _rep: &DecodedEntity) -> Flow {
        Flow::Continue
    }
    /// A representation item. Under every policy but [`NestedMaps::Leaf`] it is
    /// never an `IfcMappedItem`.
    fn item(&mut self, item: &DecodedEntity, at: &WalkCtx<'_>, decoder: &mut EntityDecoder)
        -> Flow;
    /// The source and mapped representation resolved. Only `Continue` reads,
    /// charges and decodes its Items, after this callback; `SkipChildren` and
    /// `Stop` suppress those operations and their errors. The level entities
    /// are snapshots, but child references resolve through the decoder as
    /// mutated by this callback.
    fn enter_map(
        &mut self,
        _level: &MappedLevel,
        _at: &WalkCtx<'_>,
        _decoder: &mut EntityDecoder,
    ) -> Flow {
        Flow::Continue
    }
    /// Pairs every `enter_map`, whatever it answered and however the level's
    /// items ended.
    fn leave_map(&mut self, _level: &MappedLevel) {}
    /// A refused mapped item, or the holding representation for a root-list
    /// budget refusal. `ctx.path` excludes the refused level. Nested Items
    /// failures follow `enter_map` and are paired with `leave_map`; source,
    /// depth, cycle and level-budget failures occur before entry.
    /// Implementors must report refusal or explicitly abstain; `Ok(())` does
    /// not certify that every item was visited.
    fn refused(&mut self, item: &DecodedEntity, why: WalkRefusal, ctx: &WalkCtx<'_>);
    /// The model's known sources, for a visitor that ignores nested plain items.
    #[doc(hidden)]
    fn source_facts(&self) -> Option<&super::source_facts::SourceFactsStore> {
        None
    }
}

/// The walk: which representations ([`Select`]) and how mapped items nest.
pub struct RepresentationWalk {
    pub select: Select,
    pub nested: NestedMaps,
}

struct Run<'a, V> {
    visitor: &'a mut V,
    element: Option<&'a DecodedEntity>,
    /// The levels entered, outermost first: also the path-scoped visited set
    /// (at most `max_depth` entries, so a scan is the cheapest set).
    path: smallvec::SmallVec<[MappedLevel; 1]>,
    /// Mapped-level attempts admitted after depth/cycle checks (Expand only).
    levels: u32,
    /// Items members admitted before allocating/decoding a list, per occurrence.
    items: u32,
    /// Items lists this walk has read: a re-read pays in full (#9102).
    seen: super::first_seen::FirstSeen,
}

/// Charges already spent walking the earlier body tiers, and the tier to walk
/// next. Every tier spends from the same per-product allowance, including
/// repeated Items lists.
#[derive(Default)]
pub(crate) struct ProductFallback {
    levels: u32,
    items: u32,
    seen: super::first_seen::FirstSeen,
    tier: super::BodyTier,
}

impl RepresentationWalk {
    /// Walk the selected representations of `element`.
    pub fn product<V: WalkVisitor>(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        visitor: &mut V,
    ) -> Result<(), ShapeError> {
        let Some(shape) = product_shape(element, decoder)? else {
            return Ok(());
        };
        let mut run = Run {
            visitor,
            element: Some(element),
            path: smallvec::SmallVec::new(),
            levels: 0,
            items: 0,
            seen: Default::default(),
        };
        self.product_lists(
            shape.select(element, self.select),
            decoder,
            &mut run,
            |walk, run, rep, items, decoder| walk.items(run, Some(rep), &items, decoder),
        )
    }

    pub(crate) fn product_admission(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        visitor: &mut super::product_budget::ProductItems,
        fallback: Option<Box<ProductFallback>>,
    ) -> Result<(), ShapeError> {
        let Some(shape) = product_shape(element, decoder)? else {
            return Ok(());
        };
        let charges = fallback.map(|state| *state).unwrap_or_default();
        let mut run = Run {
            visitor,
            element: Some(element),
            path: smallvec::SmallVec::new(),
            levels: charges.levels,
            items: charges.items,
            seen: charges.seen,
        };
        // The mesh program walks body tiers in order, not the predicted one.
        if !matches!(self.select, Select::Meshed) {
            return self.product_lists(shape.select(element, self.select), decoder, &mut run, Self::admit_roots);
        }
        self.product_lists(shape.tier(element, charges.tier), decoder, &mut run, Self::admit_roots)?;
        if let Some(tier) = shape.tier_after(charges.tier).filter(|_| run.visitor.refusal.is_none()) {
            run.visitor.fallback = Some(Box::new(ProductFallback {
                levels: run.levels,
                items: run.items,
                seen: run.seen,
                tier,
            }));
        }
        Ok(())
    }

    /// [`Self::product_admission`] of the tier predicted to draw alone
    /// (`Select::Meshed`, see [`super::tiers`]), never a later one: for readers
    /// that cannot mesh and so cannot see a tier yield no triangles.
    pub(crate) fn drawn_admission(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        visitor: &mut super::product_budget::ProductItems,
    ) -> Result<(), ShapeError> {
        let Some(shape) = product_shape(element, decoder)? else {
            return Ok(());
        };
        let mut run = Run {
            visitor,
            element: Some(element),
            path: smallvec::SmallVec::new(),
            levels: 0,
            items: 0,
            seen: Default::default(),
        };
        self.product_lists(shape.select(element, Select::Meshed), decoder, &mut run, Self::admit_roots)
    }

    fn product_lists<'r, V: WalkVisitor>(
        &self,
        representations: impl Iterator<Item = &'r DecodedEntity>,
        decoder: &mut EntityDecoder,
        run: &mut Run<'_, V>,
        mut visit: impl FnMut(
            &Self,
            &mut Run<'_, V>,
            &DecodedEntity,
            Vec<DecodedEntity>,
            &mut EntityDecoder,
        ) -> Flow,
    ) -> Result<(), ShapeError> {
        for rep in representations {
            if run.visitor.shape_rep(rep) == Flow::Stop {
                break;
            }
            let Some(items) = self.root_items(run, rep, decoder)? else {
                break;
            };
            if visit(self, run, rep, items, decoder) == Flow::Stop {
                break;
            }
        }
        Ok(())
    }

    /// Continue strict retained root admission without decoding or charging
    /// those members twice. Skipped representations have already paid too.
    pub(crate) fn admitted_product(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        visitor: &mut super::product_budget::ProductItems,
        roots: super::product_budget::AdmittedRoots,
    ) {
        let mut run = Run {
            visitor,
            element: Some(element),
            path: smallvec::SmallVec::new(),
            levels: 0,
            items: roots.items,
            seen: roots.seen,
        };
        for (rep, items) in roots.representations {
            if run.visitor.shape_rep(&rep) == Flow::Stop
                || self.admit_roots(&mut run, &rep, items, decoder) == Flow::Stop
            {
                break;
            }
        }
    }

    fn admit_roots(
        &self,
        run: &mut Run<'_, super::product_budget::ProductItems>,
        rep: &DecodedEntity,
        items: Vec<DecodedEntity>,
        decoder: &mut EntityDecoder,
    ) -> Flow {
        if items
            .iter()
            .all(|item| item.ifc_type != ifc_lite_core::IfcType::IfcMappedItem)
        {
            run.visitor.direct_items(items)
        } else {
            self.items(run, Some(rep), &items, decoder)
        }
    }

    /// Walk the items of an `IfcRepresentationMap`'s mapped representation (a
    /// shared source, a type's map).
    pub fn map<V: WalkVisitor>(
        &self,
        map: &DecodedEntity,
        decoder: &mut EntityDecoder,
        visitor: &mut V,
    ) -> Result<(), ShapeError> {
        let Some(rep) = map
            .get(IfcRepresentationMap::MAPPED_REPRESENTATION.index())
            .map(|a| decoder.resolve_ref(a))
            .transpose()?
            .flatten()
        else {
            return Err(ShapeError::MissingItems);
        };
        let mut run = Run {
            visitor,
            element: None,
            path: smallvec::SmallVec::new(),
            levels: 0,
            items: 0,
            seen: Default::default(),
        };
        let Some(items) = self.root_items(&mut run, &rep, decoder)? else {
            return Ok(());
        };
        self.items(&mut run, Some(&rep), &items, decoder);
        Ok(())
    }

    /// Walk from one `IfcMappedItem` (the item's own level is the first entered).
    pub fn mapped_item<V: WalkVisitor>(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
        visitor: &mut V,
    ) {
        let mut run = Run {
            visitor,
            element: None,
            path: smallvec::SmallVec::new(),
            levels: 0,
            items: 0,
            seen: Default::default(),
        };
        self.execute(&mut run, engine::Task::Enter(item.clone()), decoder);
    }

    /// Private continuation for roots already admitted for this product. This
    /// walk's actual traversal meters remain separate from product admission.
    pub(crate) fn items_of<V: WalkVisitor>(
        &self,
        rep: &DecodedEntity,
        items: &[DecodedEntity],
        decoder: &mut EntityDecoder,
        visitor: &mut V,
    ) {
        let mut run = Run {
            visitor,
            element: None,
            path: smallvec::SmallVec::new(),
            levels: 0,
            items: 0,
            seen: Default::default(),
        };
        self.items(&mut run, Some(rep), items, decoder);
    }
}
