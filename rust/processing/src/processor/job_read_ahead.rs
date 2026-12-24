// SPDX-License-Identifier: MPL-2.0
//! Reading a product's own records once, on all threads.
//!
//! The metadata step and the worker that meshes a product need the same few
//! records: the product, its shape, the representations and their items. They
//! are read here in parallel and kept with the job. The appearance walk borrows
//! them, which leaves it no parsing to do. It stays serial, because the first
//! styled item wins, a representation's layer is remembered for the next
//! element, and refused records are counted on one decoder. The worker takes
//! them after it, and they are dropped with its job.
//!
//! A record this step skips or cannot read is read by the walk and the worker
//! as before, and they report it. One it reads for nothing changes no result.

use super::{AppearanceResolver, EntityJob};
use crate::style::GeometryStyleInfo;
use ifc_lite_core::{decoder::ReadAhead, slot, DecodedEntity, EntityDecoder, IfcType};
use ifc_lite_geometry::representation::pds_representation_ids;
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::sync::{Arc, PoisonError};

/// Jobs one thread reads ahead at a time.
const JOBS_PER_TASK: usize = 64;
/// Shared sources one thread reads ahead at a time. Their items can be long.
const MAPS_PER_TASK: usize = 4;
/// Records kept for one job. A decoder searches them one by one.
const MAX_RECORDS: usize = 32;

type Styles = FxHashMap<u32, GeometryStyleInfo>;

/// What the metadata step read of one product.
#[derive(Default)]
pub(in crate::processor) struct JobRecords {
    /// The record at the job's own span, also when a later one has its id.
    product: Option<DecodedEntity>,
    /// Its shape, representations and items.
    own: Option<Arc<Vec<ReadAhead>>>,
}

impl EntityJob {
    /// Let the appearance walk's `decoder` use this job's records instead of
    /// parsing them, and none of another job.
    pub(in crate::processor) fn lend_records(&mut self, decoder: &mut EntityDecoder) {
        decoder.lend_records(self.records_mut().own.clone());
    }

    /// Give the records to the decoder of the worker that meshes this job. They
    /// go with it. Returns the product record, if it was kept.
    pub(in crate::processor) fn hand_over_records(&self, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
        let records = std::mem::take(&mut *self.records.lock().unwrap_or_else(PoisonError::into_inner));
        decoder.lend_records(records.own);
        records.product
    }

    fn records_mut(&mut self) -> &mut JobRecords {
        self.records.get_mut().unwrap_or_else(PoisonError::into_inner)
    }

    /// The identity step. It reads with a lenient decoder. A worker's strict one
    /// reads an object definition the same way, so only such a record is kept.
    fn identify(&mut self, decoder: &EntityDecoder) {
        if !self.needs_identity() {
            return;
        }
        if let Ok(product) = decoder.decode_at_uncached(self.start, self.end) {
            self.set_identity(&product);
            self.records_mut().product =
                product.ifc_type.is_subtype_of(IfcType::IfcObjectDefinition).then_some(product);
        }
    }
}

struct Reader<'d, 'c> {
    decoder: &'d EntityDecoder<'c>,
    styles: &'d Styles,
    room: usize,
    read: Vec<ReadAhead>,
    /// The `IfcRepresentationMap`s the read items map.
    maps: Vec<u32>,
}

impl<'d, 'c> Reader<'d, 'c> {
    fn new(decoder: &'d EntityDecoder<'c>, styles: &'d Styles, room: usize) -> Self {
        Self { decoder, styles, room, read: Vec::new(), maps: Vec::new() }
    }

    fn record<T>(&mut self, id: u32, then: impl FnOnce(&DecodedEntity) -> T) -> Option<T> {
        if let Some(entity) = self.decoder.get_cached(id) {
            return Some(then(&entity));
        }
        if self.read.len() == self.room {
            return None;
        }
        let entity = self.decoder.read_ahead(id)?;
        let value = then(&entity);
        self.read.push(entity);
        Some(value)
    }

    /// The items of one representation, up to the first styled one. Returns
    /// whether there was one: the colour walk goes no further.
    fn items(&mut self, representation: u32) -> bool {
        let items = self.record(representation, |rep| rep.get_refs(slot::IfcShapeRepresentation::ITEMS.index()));
        for item in items.flatten().unwrap_or_default() {
            if self.styles.contains_key(&item) {
                return true;
            }
            let map = self.record(item, |item| {
                (item.ifc_type == IfcType::IfcMappedItem)
                    .then(|| item.get_ref(slot::IfcMappedItem::MAPPING_SOURCE.index()))
            });
            self.maps.extend(map.flatten().flatten());
        }
        false
    }

    /// The shape of one product. Returns its records.
    fn shape(&mut self, id: u32) -> Option<Arc<Vec<ReadAhead>>> {
        let representations: Option<Vec<u32>> = self.record(id, |shape| pds_representation_ids(shape).collect());
        for representation in representations.unwrap_or_default() {
            if self.items(representation) {
                break;
            }
        }
        let read = std::mem::take(&mut self.read);
        (!read.is_empty()).then(|| Arc::new(read))
    }

    fn map(&mut self, id: u32) {
        let mapped = self.record(id, |map| map.get_ref(slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index()));
        if let Some(representation) = mapped.flatten() {
            self.items(representation);
        }
    }
}

impl AppearanceResolver {
    /// Identify `jobs` and read what [`Self::resolve`] and the workers will
    /// read of them. Records of shared sources go into `decoder`, the
    /// appearance walk's own. `identity` makes the decoder the products are
    /// read with, so that a refusal there is not counted here.
    pub(in crate::processor) fn read_ahead<'c>(
        &self,
        jobs: &mut [EntityJob],
        styles: &Styles,
        identity: impl Fn() -> EntityDecoder<'c> + Sync,
        decoder: &mut EntityDecoder,
    ) {
        let shared = &*decoder;
        let maps: Vec<Vec<u32>> = jobs
            .par_chunks_mut(JOBS_PER_TASK)
            .map(|jobs| {
                let identity = identity();
                let mut reader = Reader::new(shared, styles, MAX_RECORDS);
                for job in jobs {
                    job.identify(&identity);
                    let Some(shape) = job.product_definition_shape_id else { continue };
                    let known = reader.maps.len();
                    job.records_mut().own = reader.shape(shape);
                    if self.color_by_shape.contains_key(&shape) {
                        reader.maps.truncate(known); // the walk looks this shape up
                    }
                }
                reader.maps
            })
            .collect();
        // Each source once, however many items map it.
        let mut maps = maps.concat();
        maps.sort_unstable();
        maps.dedup();
        let read: Vec<Vec<ReadAhead>> = maps
            .par_chunks(MAPS_PER_TASK)
            .map(|maps| {
                let mut reader = Reader::new(shared, styles, usize::MAX);
                maps.iter().for_each(|&map| reader.map(map));
                reader.read
            })
            .collect();
        decoder.keep_read_ahead(read.into_iter().flatten());
    }
}

#[cfg(test)]
#[path = "job_read_ahead_tests.rs"]
mod tests;
