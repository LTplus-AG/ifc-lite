// SPDX-License-Identifier: MPL-2.0
use super::{fold_item_signatures, GeometryRouter};
use crate::representation::structural::{
    pds_representation_ids, pds_representation_ids_raw, product_shape_id, product_shape_id_raw,
    rep_item_ids, rep_item_ids_raw_into,
};
use crate::router::content_hash::item_signature;
use ifc_lite_core::{execution_owner::ExecutionIdentity, DecodedEntity, EntityDecoder, Error};
use rustc_hash::FxHashMap;
use std::cell::RefMut;

#[derive(Default)]
pub(crate) struct SignatureCache {
    owner: Option<ExecutionIdentity>,
    items: FxHashMap<u32, u128>,
    shapes: Option<Box<ShapeKeys>>,
}

#[derive(Default)]
struct ShapeKeys {
    // A second visit earns a map entry. A collision only admits a key early:
    // the answer always uses the full id. At most 128 KiB for this filter.
    seen: Vec<u64>,
    keys: FxHashMap<u32, Option<u128>>,
    // A representation can be shared even between distinct product shapes.
    failures: FxHashMap<u32, Option<u32>>,
    // A diagnostic drain must not turn a later refusal into a silent miss.
    refusals: FxHashMap<u32, Vec<u32>>,
    #[cfg(test)]
    work: Work,
}

impl GeometryRouter {
    fn signatures(&self, decoder: &EntityDecoder) -> RefMut<'_, SignatureCache> {
        let mut cache = self.content_sig_memo.borrow_mut();
        let owner = decoder.execution_identity();
        // Sparse lookups have observable misses even on an unchanged arena.
        // Neither failed projections nor recursive signatures survive a call.
        if decoder.is_sparse() || cache.owner != Some(owner) {
            *cache = SignatureCache {
                owner: Some(owner),
                ..Default::default()
            };
        }
        cache
    }

    pub(in crate::router) fn signature_memo(
        &self,
        decoder: &EntityDecoder,
    ) -> RefMut<'_, FxHashMap<u32, u128>> {
        RefMut::map(self.signatures(decoder), |cache| &mut cache.items)
    }

    /// Sorted multiset of geometry item signatures, ignoring wrapper identity.
    /// Returns None without items. Only the shape is reusable across products.
    pub fn geometry_item_key(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<u128> {
        self.shape_key(product_shape_id(element)?, None, decoder)?
    }

    /// Validate each product before consulting the shape cache. The raw
    /// projection budget includes the product and every wrapper (#13295).
    pub fn geometry_item_key_from_bytes(
        &self,
        id: u32,
        decoder: &mut EntityDecoder,
    ) -> Option<u128> {
        let raw = decoder.get_raw_bytes(id)?;
        if let Some(remaining) = 1024usize.checked_sub(raw.len()) {
            if let Some(shape) = product_shape_id_raw(raw) {
                if let Some(key) = self.shape_key(shape?, Some(remaining), decoder) {
                    return key;
                }
            }
        }
        let product = decoder.decode_by_id(id).ok()?;
        self.geometry_item_key(&product, decoder)
    }

    // Outer None means projection was inconclusive. Decode the entire
    // occurrence before attempting the decoded path, as for #13295.
    fn shape_key(
        &self,
        id: u32,
        budget: Option<usize>,
        decoder: &mut EntityDecoder,
    ) -> Option<Option<u128>> {
        let mut cache = self.signatures(decoder);
        let SignatureCache { items, shapes, .. } = &mut *cache;
        let shapes = shapes.get_or_insert_with(Default::default);
        if let Some(key) = shapes.keys.get(&id) {
            for &record in shapes.refusals.get(&id).into_iter().flatten() {
                decoder.refuse_record(record);
            }
            return Some(*key);
        }

        let mut refusals = Vec::new();
        let ids = match budget {
            Some(remaining) => project(id, remaining, decoder)?,
            None => shapes.decode_items(id, decoder, &mut refusals),
        };
        #[cfg(test)]
        {
            shapes.work.folded += ids.len();
        }
        let mut oversized = self.content_hash_oversized_ref_drops.borrow_mut();
        let key = fold_item_signatures(
            ids.into_iter()
                .map(|item| item_signature(decoder, item, items, &mut oversized))
                .collect(),
        );
        if !decoder.is_sparse() && shapes.seen_before(id) {
            shapes.keys.insert(id, key);
            if !refusals.is_empty() {
                refusals.sort_unstable();
                refusals.dedup();
                shapes.refusals.insert(id, refusals);
            }
        }
        Some(key)
    }
}

impl ShapeKeys {
    fn seen_before(&mut self, id: u32) -> bool {
        let word = (id as usize >> 6) & 0x3fff;
        if self.seen.len() <= word {
            self.seen.resize((word + 1).next_power_of_two(), 0);
        }
        let bit = 1 << (id % 64);
        let seen = self.seen[word] & bit != 0;
        self.seen[word] |= bit;
        seen
    }

    fn wrapper(
        &mut self,
        id: u32,
        decoder: &mut EntityDecoder,
        refusals: &mut Vec<u32>,
    ) -> Option<DecodedEntity> {
        if let Some(&failure) = self.failures.get(&id) {
            if let Some(record) = failure {
                decoder.refuse_record(record);
                refusals.push(record);
            }
            return None;
        }
        #[cfg(test)]
        {
            self.work.decodes += 1;
        }
        match decoder.decode_by_id(id) {
            Ok(entity) => Some(entity),
            Err(error) => {
                let refusal = if let Error::UnrepresentableReal(record) = error {
                    refusals.push(record);
                    Some(record)
                } else {
                    None
                };
                if !decoder.is_sparse() {
                    self.failures.insert(id, refusal);
                }
                None
            }
        }
    }

    fn decode_items(
        &mut self,
        id: u32,
        decoder: &mut EntityDecoder,
        refusals: &mut Vec<u32>,
    ) -> Vec<u32> {
        let mut items = Vec::new();
        if let Some(shape) = self.wrapper(id, decoder, refusals) {
            for rep in pds_representation_ids(&shape) {
                if let Some(record) = self.wrapper(rep, decoder, refusals) {
                    items.extend(rep_item_ids(&record));
                }
            }
        }
        items
    }
}

fn project(id: u32, mut remaining: usize, decoder: &mut EntityDecoder) -> Option<Vec<u32>> {
    let mut wrapper = |id| {
        let bytes = decoder.get_raw_bytes(id)?;
        remaining = remaining.checked_sub(bytes.len())?;
        Some(bytes)
    };
    let (mut reps, mut items) = (Vec::new(), Vec::new());
    pds_representation_ids_raw(wrapper(id)?, &mut reps)?;
    for rep in reps {
        rep_item_ids_raw_into(wrapper(rep)?, &mut items)?;
    }
    Some(items)
}

#[cfg(test)]
#[derive(Default)]
struct Work {
    decodes: usize,
    folded: usize,
}

#[cfg(test)]
#[path = "shape_keys_tests.rs"]
mod tests;
