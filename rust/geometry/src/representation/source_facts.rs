// SPDX-License-Identifier: MPL-2.0
//! What every occurrence of a shared source reads again: its
//! `IfcRepresentationMap`, the mapped representation, the members of its
//! `Items` and its `MappingOrigin`.
//!
//! Native jobs decode on a fresh decoder each, so without this a source mapped
//! by N products has all its records parsed N times. The facts depend on the
//! file alone: no unit scale, tessellation quality, style or frame is in them.
//! They hold the records a reader found, never a refusal, so a broken source
//! is read, counted and reported by every occurrence as before.

use super::mapped_transform::mapping_origin;
use crate::Result;
use ifc_lite_core::{AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix4;
use rustc_hash::FxHashMap;
use std::sync::{Arc, OnceLock, PoisonError, RwLock};

/// A member with more values than this is kept as its id and type only.
const MAX_VALUES: usize = 64;
/// A source with more members than this is not kept. Together the two limits
/// bound one source's facts whatever its record sizes.
const MAX_ITEMS: usize = 256;
const SHARDS: usize = 32;

/// The records of one shared source, as the first readers decoded them.
pub(crate) struct SourceFacts {
    pub(crate) map: DecodedEntity,
    pub(crate) representation: DecodedEntity,
    /// The resolved `Items` in list order. See [`is_unread`].
    items: Vec<DecodedEntity>,
    nested_maps: bool,
    /// Resolved by the first occurrence that succeeds. An error is not kept.
    origin: OnceLock<Option<Matrix4<f64>>>,
}

/// Whether [`SourceFacts`] left out the attributes of `item`, usually a face
/// set whose index lists are most of the file. A mesh cache can serve it by id
/// and type; every other reader decodes it first.
pub(crate) fn is_unread(item: &DecodedEntity) -> bool {
    item.attributes.is_empty()
}

impl SourceFacts {
    fn new(map: &DecodedEntity, representation: &DecodedEntity, items: &[DecodedEntity]) -> Self {
        let kept = |item: &DecodedEntity| {
            if is_map(item) || within(&item.attributes, &mut { MAX_VALUES }) {
                item.clone()
            } else {
                DecodedEntity::new(item.id, item.ifc_type.clone(), Vec::new())
            }
        };
        Self {
            map: map.clone(),
            representation: representation.clone(),
            items: items.iter().map(kept).collect(),
            nested_maps: items.iter().any(is_map),
            origin: OnceLock::new(),
        }
    }

    /// The source's members, some possibly unread ([`is_unread`]).
    pub(crate) fn items(&self) -> Vec<DecodedEntity> {
        self.items.clone()
    }

    /// The source's member when it has exactly one: enough for its id and type.
    pub(crate) fn only_item(&self) -> Option<&DecodedEntity> {
        match self.items.as_slice() {
            [only] => Some(only),
            _ => None,
        }
    }

    /// What an admission walk descends into: nothing, unless a member is
    /// itself mapped.
    pub(crate) fn walked_items(&self) -> Vec<DecodedEntity> {
        if self.nested_maps { self.items() } else { Vec::new() }
    }

    /// The unscaled `MappingOrigin`, as [`mapping_origin`] reads it.
    pub(crate) fn origin(&self, decoder: &mut EntityDecoder) -> Result<Option<Matrix4<f64>>> {
        if let Some(origin) = self.origin.get() {
            return Ok(*origin);
        }
        let origin = mapping_origin(&self.map, decoder)?;
        Ok(*self.origin.get_or_init(|| origin))
    }
}

fn is_map(item: &DecodedEntity) -> bool {
    item.ifc_type == IfcType::IfcMappedItem
}

/// Whether `values` hold at most `left` values, lists counted by their members.
fn within(values: &[AttributeValue], left: &mut usize) -> bool {
    values.iter().all(|value| {
        if *left == 0 {
            return false;
        }
        *left -= 1;
        value.as_list().is_none_or(|members| within(members, left))
    })
}

/// What the store knows of a source.
pub(crate) enum Known {
    /// Not met before.
    New,
    /// Met once: worth keeping when it is met again.
    Once,
    Facts(Arc<SourceFacts>),
}

/// The facts of one model's shared sources, by `IfcRepresentationMap` id. A
/// source is kept from its second occurrence on, so a model whose maps are each
/// used once pays one small entry per map and keeps no record.
///
/// Same lifetime contract as the mapped leaf meshes: one unchanged source file.
#[derive(Default)]
pub struct SourceFactsStore([RwLock<Shard>; SHARDS]);

/// `None` marks a source met once.
type Shard = FxHashMap<u32, Option<Arc<SourceFacts>>>;

impl SourceFactsStore {
    fn shard(&self, map: u32) -> &RwLock<Shard> {
        &self.0[(map.wrapping_mul(0x9e37_79b9) >> (u32::BITS - SHARDS.ilog2())) as usize]
    }

    pub(crate) fn known(&self, map: u32) -> Known {
        match self.shard(map).read().unwrap_or_else(PoisonError::into_inner).get(&map) {
            None => Known::New,
            Some(None) => Known::Once,
            Some(Some(facts)) => Known::Facts(Arc::clone(facts)),
        }
    }

    pub(crate) fn facts(&self, map: u32) -> Option<Arc<SourceFacts>> {
        match self.known(map) {
            Known::Facts(facts) => Some(facts),
            Known::New | Known::Once => None,
        }
    }

    /// An occurrence read the whole source. `known` is what the store answered
    /// before it did. Two racing readers keep equal facts, so either may win.
    pub(crate) fn read(&self, known: &Known, map: &DecodedEntity, representation: &DecodedEntity,
        items: &[DecodedEntity]) {
        let facts = match known {
            Known::Facts(_) => return,
            Known::Once if items.len() > MAX_ITEMS => return,
            Known::Once => Some(Arc::new(SourceFacts::new(map, representation, items))),
            Known::New => None,
        };
        let mut shard = self.shard(map.id).write().unwrap_or_else(PoisonError::into_inner);
        let entry = shard.entry(map.id).or_default();
        if entry.is_none() {
            *entry = facts;
        }
    }
}

#[cfg(test)]
#[path = "source_facts_tests.rs"]
mod tests;
