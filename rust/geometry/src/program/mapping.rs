// SPDX-License-Identifier: MPL-2.0
//! Mapped-source control: one reached `IfcMappedItem` occurrence (merged and
//! cached, or styled into per-item sub-meshes), the shared registry entry of
//! one don't-bake source (#1623), or an orphan type's representation map.
//!
//! The walk is owned state, not recursion: the active source path is a stack
//! of [`Level`]s, innermost last, each with the [`Sink`] its items feed.
//! Source admission (mapping source, transform, cache entry, representation
//! items, textured face sets, MappingOrigin) and each plain item's selected
//! processor run as source steps; each item's ordered merge into its source's
//! accumulator, closing a source into frame parts (#6446), baking a styled
//! source's mapping and placing an occurrence are numerical steps. Router
//! effects (dropped-item records, cache publication, source and template
//! claims) apply only when a reply is accepted.
//!
//! A nested mapped item is entered as one more level; its placed parts merge
//! into the parent like an item's mesh, or, styled, its sub-meshes stay in the
//! walk's collection for the parent to bake. A nested failure is a recorded
//! drop; a program stop is terminal for the whole walk and unwinds through
//! each level's recovery check in turn.
use super::inner::{ProgramError, ProgramStage};
use super::inner_cache::{CacheControl, CacheReply};
use super::boolean::{fold_straight_points, is_boolean};
use super::item::{ItemControl, ItemStep};
use crate::processors::texture::ResolvedTextureMap;
use crate::router::frame_parts::SourceParts;
use crate::router::instancing::TemplateClaim;
use crate::router::mapped_item::{MappedOccurrence, StyledSource};
use crate::router::textured::{TexturedPart, TypeParts};
use crate::{GeometryRouter, Mesh, Result, styled_parts::StyledParts};
pub(super) use execute::MappingReply;
use ifc_lite_core::DecodedEntity;
use nalgebra::Matrix4;
use rustc_hash::FxHashMap;
use std::sync::Arc;

#[path = "mapping_type_root.rs"]
mod type_root;
use type_root::TypeMapRoot;
#[path = "mapping_failure.rs"]
mod failure;
use failure::MappingFailure;

type Textures<'a> = Option<&'a FxHashMap<u32, ResolvedTextureMap>>;

/// The walk a control drives, fixed at construction.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Walk {
    Occurrence,
    /// Only the shared-walk tests drive it alone; production reaches a
    /// shared level from a styled placeholder.
    #[cfg(test)]
    Shared,
    Styled,
    TypeMap,
}

/// What a source level's items feed, and how the level closes.
enum Sink {
    /// A mapped occurrence's source: published to its cache, then placed.
    Occurrence,
    /// The shared registry source: published, then the don't-bake
    /// placeholder that waited on it, if any.
    Shared(Option<Placeholder>),
    /// A type's representation map: its MappingOrigin, then its parts.
    TypeMap,
    /// A styled source: the sub-meshes its items added from `start`, baked
    /// by its mapping; re-tagged when it is the don't-bake template.
    Styled { start: usize, template: Option<Template> },
}

/// The don't-bake TEMPLATE occurrence, with its provisional claim if any.
pub(super) struct Template {
    claim: Option<TemplateClaim>,
}

/// A don't-bake occurrence's instance-only placeholder.
pub(super) struct Placeholder {
    /// The don't-bake `IfcMappedItem` occurrence itself: the placeholder's
    /// innermost occurrence (`crate::styled_parts`).
    item_id: u32,
    solid_id: u32,
    source_id: u32,
    transform: Option<Matrix4<f64>>,
}

/// One source on the active mapping path.
struct Level {
    /// The mapped item that reached this source; the path's cycle check reads
    /// these. A shared registry or type-map root has none.
    item_id: u32,
    source_id: u32,
    /// The scaled `MappingTarget` over `MappingOrigin`.
    transform: Option<Matrix4<f64>>,
    items: std::vec::IntoIter<DecodedEntity>,
    parts: SourceParts,
    /// Whether drops beneath this source are recorded: decided once per
    /// source by [`GeometryRouter::claim_unsupported_source`].
    policy: bool,
    /// A bound cut this source's merge short (a dropped or truncated nested
    /// item), so it must not be published model-wide.
    truncated: bool,
    sink: Sink,
}

/// A reached item: the walk's borrowed root, or one owned by its source
/// (or by the product walk that reached it).
pub(super) enum Reached<'a> {
    Root(&'a DecodedEntity),
    Nested(DecodedEntity),
}

impl Reached<'_> {
    fn item(&self) -> &DecodedEntity {
        match self {
            Self::Root(item) => item,
            Self::Nested(item) => item,
        }
    }
}

/// A styled source admitted and claimed, waiting for its items.
struct Pending {
    item_id: u32,
    source_id: u32,
    representation: DecodedEntity,
    transform: Option<Matrix4<f64>>,
    policy: bool,
    template: Option<Template>,
}

enum ChildControl {
    /// The selected processor alone (merged and type-map sources), and its
    /// failure count before a boolean (`mapped_boolean_mark`).
    Item(ItemControl, Option<usize>),
    /// Wrapped by the content-dedup and hash caches (styled sources).
    Cache(CacheControl),
}

impl ChildControl {
    /// How the mesh of `item`, meshed by this control, merges. A plain item's
    /// boolean failures are reported first.
    fn merging(self, item: &DecodedEntity, mesh: Mesh, router: &GeometryRouter) -> Merging {
        match self {
            Self::Item(_, mark) => {
                router.finish_mapped_boolean(item, mark);
                Merging::Item(mesh)
            }
            Self::Cache(_) => {
                let authored = crate::source_origin::plain_item_authored(&item.ifc_type, router);
                Merging::Styled { id: item.id, mesh, boolean: is_boolean(item), authored }
            }
        }
    }

    /// The `error` that ended `item`, once the boolean failures of a plain item
    /// are reported. The cache controller reports its own.
    fn failed(self, item: &DecodedEntity, error: crate::Error, router: &GeometryRouter) -> crate::Error {
        if let Self::Item(_, mark) = self {
            router.finish_failed_item(item, mark, &error);
        }
        error
    }
}

enum Merging {
    /// A plain item's mesh, still in the model RTC frame if it was rebased
    /// by it; one rebased by its own anchor carries it in its origin.
    Item(Mesh),
    /// A nested source's placed frame parts.
    Nested(Vec<Mesh>),
    /// A textured face set with its UVs (#961, #1781).
    Textured(u32, Mesh, Vec<f32>),
    /// A styled plain item's mesh, kept under its own id, whether it is a
    /// boolean (#14833), and whether it is an authored surface (`crate::source_origin`).
    Styled { id: u32, mesh: Mesh, boolean: bool, authored: bool },
}

enum Placing {
    #[cfg_attr(not(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime")), allow(dead_code))]
    Retained(Box<(Vec<super::retained::LogicalRetainedValue>, super::retained::RetainedSelection,
        Option<super::retained::RetainedPresentation>)>),
    Cached(Arc<Mesh>),
    Walked(Vec<Mesh>),
}

pub(super) struct Place {
    parts: Placing,
    item_id: u32,
    source_id: u32,
    transform: Option<Matrix4<f64>>,
    truncated: bool,
}

enum Action<'a> {
    /// Resolve a merged mapped item's source, transform and cache entry.
    Enter(Reached<'a>),
    /// Resolve a styled mapped item's source, transform and eligibility.
    EnterStyled(Reached<'a>),
    /// Resolve the type map's representation and items.
    EnterTypeMap,
    /// Resolve a shared registry source's items.
    SharedItems(Reached<'a>, u32, Option<Placeholder>),
    /// Resolve a claimed styled source's items.
    StyledItems(Pending),
    /// Build a textured face set with its UVs.
    Texture(Reached<'a>),
    /// One plain source item through the common item or cache controller.
    Child(Reached<'a>, ChildControl),
    /// Merge into the innermost source's accumulator, in item order.
    Merge(Merging),
    /// Close the innermost source's accumulator, or bake a styled source.
    Finish,
    /// Resolve the type map's MappingOrigin, after its last item.
    Origin,
    /// Bake the MappingOrigin into the type map's parts.
    TypeFinish(Option<Matrix4<f64>>),
    /// Place an occurrence's source-coords parts by its mapping.
    Place(Place),
    /// Push a don't-bake occurrence's placeholder.
    Placeholder(Placeholder),
    Complete(Result<MappingOutput>),
    /// Moved out by an executing or accepting step.
    Taken,
}

/// A completed walk's output.
pub(super) enum MappingOutput {
    Retained(Vec<super::retained::LogicalRetainedValue>),
    Parts(Vec<Mesh>),
    Styled(StyledParts),
    Type(TypeParts),
}

pub(super) enum Merged {
    Parts(SourceParts),
    Textured(Result<Vec<TexturedPart>>),
    Styled(StyledParts),
}

pub(super) enum MappingValue {
    RetainedTypeFinished(Result<Vec<super::retained::LogicalRetainedValue>>),
    RetainedCached(Place, super::mapping_budget::LogicalBudget),
    RetainedFinished(Result<Vec<super::retained::LogicalRetainedValue>>),
    RetainedPlaced { item_id: u32, value: Result<Vec<super::retained::LogicalRetainedValue>> },
    Entered { item_id: u32, value: Result<(u32, MappedOccurrence)>, budget: super::mapping_budget::LogicalBudget },
    SharedItems(Result<Vec<DecodedEntity>>, super::mapping_budget::LogicalBudget),
    Refused {
        item_id: u32,
        refusal: super::mapping_budget::LogicalRefusal,
        budget: super::mapping_budget::LogicalBudget,
    },
    Child(ItemStep),
    Merged(Merged),
    Finished(Result<Vec<Mesh>>),
    Placed { item_id: u32, truncated: bool, value: Result<Vec<Mesh>> },
    CacheChild(CacheReply),
    StyledEntered { item_id: u32, value: Result<StyledSource>, budget: super::mapping_budget::LogicalBudget },
    StyledItems(Result<Vec<DecodedEntity>>, super::mapping_budget::LogicalBudget),
    Textured(Option<(Mesh, Vec<f32>)>),
    TypeMapEntered(Result<(DecodedEntity, Vec<DecodedEntity>)>, super::mapping_budget::LogicalBudget),
    Origin(Result<Option<Matrix4<f64>>>),
    TypeFinished(Result<TypeParts>),
    StyledFinished(StyledParts),
    Placeholder(StyledParts),
}

impl MappingValue {
    pub(super) fn tag(&self) -> u8 {
        match self {
            Self::RetainedTypeFinished(_) => 18,
            Self::RetainedCached(..) => 15,
            Self::RetainedFinished(_) => 16,
            Self::RetainedPlaced { .. } => 17,
            Self::Entered { .. } => 0,
            Self::SharedItems(..) => 1,
            Self::Child(_) => 2,
            Self::Merged(_) => 3,
            Self::Finished(_) => 4,
            Self::Placed { .. } => 5,
            Self::CacheChild(_) => 6,
            Self::StyledEntered { .. } => 7,
            Self::StyledItems(..) => 8,
            Self::Textured(_) => 9,
            Self::TypeMapEntered(..) => 10,
            Self::Origin(_) => 11,
            Self::TypeFinished(_) => 12,
            Self::StyledFinished(_) => 13,
            Self::Placeholder(_) => 14,
            Self::Refused { .. } => 19,
        }
    }
}

/// What the accept-side reduction does next. A loop over these, not mutual
/// recursion, so a long run of dropped items costs no stack.
enum Event {
    /// Pick the innermost source's next item.
    Advance,
    /// Hand a finished (or failed) level's result to its parent, or complete.
    Deliver { item_id: u32, truncated: bool, value: Result<Vec<Mesh>> },
}

pub(super) struct MappingControl<'a> {
    retained: super::retained::RetainedSlot<retained_impl::State>,
    walk: Walk,
    textures: Textures<'a>,
    /// The type map's `IfcRepresentationMap`.
    rep_map: Option<TypeMapRoot<'a>>,
    /// Styled only: whether the top-level occurrence may don't-bake.
    allow_instancing: bool,
    /// The styled walk's sub-meshes, and the type map's textured parts.
    meshes: StyledParts,
    textured: Vec<TexturedPart>,
    levels: Vec<Level>,
    action: Action<'a>,
    budget: super::mapping_budget::LogicalBudget,
    logical_stopped: bool,
    probe: bool,
    /// The structural member the walk meshes for, whose items take the
    /// member rule (#9668). See [`Self::shares_sources`].
    member: Option<&'a ifc_lite_core::DecodedEntity>,
    folding: Folding,
}

/// Whether the walk folds the straight edges of mapped booleans for the
/// watertight cleanup (#14833). It does so in the source's own frame, where the
/// points of an edge are still on one line; a mapping rounds them off it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Folding {
    Off,
    /// Each boolean of a styled source, on its own.
    Items,
    /// A merged occurrence whose source holds nothing but booleans: its items
    /// are one mesh, so they are folded together or not at all.
    Source,
}

impl<'a> MappingControl<'a> {
    pub(super) fn stage(&self) -> std::result::Result<Option<ProgramStage>, ProgramError> {
        Ok(match &self.action {
            Action::Enter(_) | Action::EnterStyled(_) | Action::EnterTypeMap | Action::SharedItems(..)
            | Action::StyledItems(_) | Action::Texture(_) | Action::Origin => Some(ProgramStage::Source),
            Action::Child(_, ChildControl::Item(control, _)) => return control.stage(),
            Action::Child(_, ChildControl::Cache(control)) => return control.stage(),
            Action::Merge(_) | Action::Finish | Action::TypeFinish(_) | Action::Place(_) | Action::Placeholder(_) => {
                Some(ProgramStage::Numerical)
            }
            Action::Complete(_) => None,
            Action::Taken => return Err(ProgramError::Outstanding),
        })
    }

    pub(super) fn take_result(&mut self) -> Option<Result<MappingOutput>> {
        match std::mem::replace(&mut self.action, Action::Taken) {
            Action::Complete(result) => Some(result),
            other => {
                self.action = other;
                None
            }
        }
    }
}

#[path = "mapping_accept.rs"]
mod accept;
#[path = "mapping_reduce.rs"]
mod reduce;

#[path = "mapping_entries.rs"]
mod entries;
#[path = "mapping_retained.rs"]
mod retained_impl;
#[path = "mapping_stop.rs"]
mod stop;

#[path = "mapping_execute.rs"]
mod execute;
#[path = "mapping_place.rs"]
mod place;
#[path = "mapping_affine.rs"]
mod affine;

#[path = "mapping_drop.rs"]
mod drop;
