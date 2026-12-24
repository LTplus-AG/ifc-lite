// SPDX-License-Identifier: MPL-2.0
//! Representation-item cache ownership around the same selected item control.
//!
//! Admission (content-dedup lookup and failure-log mark), the item's own work,
//! router-local hash dedup, the source-free rep-identity hash and publication
//! are separate steps. Publication capability stays here until validated
//! acceptance; the hash step owns derived geometry only.
use super::inner::{ProgramError, ProgramStage};
use super::item::{ItemControl, ItemStep};
use crate::router::item_cache_program::{direct_rep_identity, CacheAdmission, CacheContext};
use crate::processors::StructuralMemberItem;
use crate::{GeometryRouter, Mesh, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

enum State {
    Begin,
    Child(CacheContext, ItemControl),
    Hash(CacheContext, Mesh),
    Publishing(CacheContext),
    Complete(Result<Mesh>),
    /// Moved out by an executing or accepting step.
    Taken,
}

pub(super) enum CacheReply {
    Begin(Result<CacheAdmission>),
    Item { step: ItemStep, discard_mapped: bool },
    Hash(Mesh, Option<u128>),
}

impl CacheReply {
    pub(super) fn tag(&self) -> u8 {
        match self {
            Self::Begin(_) => 0,
            Self::Item { .. } => 1,
            Self::Hash(..) => 2,
        }
    }
}

/// The cache controller owns only its state; like [`ItemControl`], its item
/// is lent by its owner on every step, so an owning walk can drive it.
pub(super) struct CacheControl {
    offset: (f64, f64, f64),
    /// Passed on to the item: see `ItemControl::in_mapped_source`.
    mapped_source: bool,
    share_leaf: bool,
    /// Passed on to the item: see `ItemControl::member`.
    member: Option<StructuralMemberItem>,
    state: State,
}

impl CacheControl {
    pub(super) fn new(offset: (f64, f64, f64)) -> Self {
        Self { offset, mapped_source: false, share_leaf: false, member: None, state: State::Begin }
    }

    /// See `ItemControl::in_mapped_source`.
    pub(super) fn in_mapped_source(mut self, share_leaf: bool) -> Self {
        self.share_leaf = share_leaf;
        self.mapped_source = true;
        self
    }

    /// See `ItemControl::member` (#9668).
    pub(super) fn member(mut self, member: Option<StructuralMemberItem>) -> Self {
        self.member = member;
        self
    }

    pub(super) fn stage(&self) -> std::result::Result<Option<ProgramStage>, ProgramError> {
        match &self.state {
            State::Begin => Ok(Some(ProgramStage::Source)),
            State::Child(_, item) => item.stage(),
            State::Hash(..) => Ok(Some(ProgramStage::Numerical)),
            State::Complete(_) => Ok(None),
            State::Publishing(_) | State::Taken => Err(ProgramError::Outstanding),
        }
    }

    /// Before the first step of a mapped `leaf` known by id and type alone: its
    /// cached mesh, or `None` once its record is read for the ordinary steps.
    pub(super) fn read_leaf(&self, leaf: &mut DecodedEntity, router: &GeometryRouter,
        decoder: &mut EntityDecoder) -> Option<CacheReply> {
        if !matches!(self.state, State::Begin) {
            return None;
        }
        let hit = if self.share_leaf { router.admit_unread_leaf(leaf, decoder, self.offset) } else { None };
        let failure = match hit {
            Some(hit) => return Some(CacheReply::Begin(Ok(hit))),
            None => match decoder.decode_by_id(leaf.id) {
                Ok(read) => {
                    *leaf = read;
                    return None;
                }
                Err(error) => error,
            },
        };
        Some(CacheReply::Begin(Err(failure.into())))
    }

    pub(super) fn execute(&mut self, item: &DecodedEntity, router: &GeometryRouter,
        decoder: &mut EntityDecoder) -> std::result::Result<CacheReply, ProgramError> {
        match &mut self.state {
            State::Begin => {
                return Ok(CacheReply::Begin(router.admit_item_cache(item, decoder, self.offset, self.share_leaf)));
            }
            State::Child(context, control) => {
                let step = control.execute(item, router, decoder)?;
                let discard_mapped = matches!(context, CacheContext::Mapped { .. })
                    && !step.clean_mapped_step(decoder);
                return Ok(CacheReply::Item { step, discard_mapped });
            }
            _ => {}
        }
        match std::mem::replace(&mut self.state, State::Taken) {
            State::Hash(context, mesh) => {
                self.state = State::Publishing(context);
                let rep = direct_rep_identity(&mesh);
                Ok(CacheReply::Hash(mesh, rep))
            }
            other => {
                self.state = other;
                Err(ProgramError::StaleRequest)
            }
        }
    }

    pub(super) fn accept(&mut self, item: &DecodedEntity, reply: CacheReply, router: &GeometryRouter) {
        self.state = match (std::mem::replace(&mut self.state, State::Taken), reply) {
            (State::Begin, CacheReply::Begin(Ok(CacheAdmission::Hit(mesh, reports)))) => {
                router.report_item(item.id, reports);
                State::Complete(Ok(mesh))
            }
            (State::Begin, CacheReply::Begin(Err(error))) => State::Complete(Err(error)),
            (State::Begin, CacheReply::Begin(Ok(CacheAdmission::Miss(context)))) => {
                let control = ItemControl::new(self.offset).member(self.member);
                State::Child(context, if self.mapped_source { control.in_mapped_source() } else { control })
            }
            (State::Child(mut context, mut control), CacheReply::Item { step, discard_mapped }) => {
                if discard_mapped {
                    context = CacheContext::Uncached;
                }
                control.accept(step, router);
                match control.take_result() {
                    None => State::Child(context, control),
                    Some(Ok(mesh)) => match router.accept_local_item_cache(mesh, &mut context) {
                        Ok(mesh) => State::Hash(context, mesh),
                        Err(error) => State::Complete(Err(error)),
                    },
                    Some(Err(error)) => {
                        if let CacheContext::Structural { failure_mark, .. } = context {
                            router.finish_failed_item(item, failure_mark, &error);
                        }
                        State::Complete(Err(error))
                    }
                }
            }
            (State::Publishing(context), CacheReply::Hash(mesh, rep)) => {
                State::Complete(Ok(router.publish_item_cache(item, context, mesh, rep)))
            }
            // Payload validation precedes acceptance; a mismatch cannot reach here.
            (state, _) => state,
        };
    }

    pub(super) fn take_result(&mut self) -> Option<Result<Mesh>> {
        match std::mem::replace(&mut self.state, State::Taken) {
            State::Complete(result) => Some(result),
            other => {
                self.state = other;
                None
            }
        }
    }
}

#[cfg(test)]
#[path = "inner_cache_tests.rs"]
mod tests;
