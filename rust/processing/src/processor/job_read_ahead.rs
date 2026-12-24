// SPDX-License-Identifier: MPL-2.0
//! The appearance step on all threads. Its walk stays serial: the first styled
//! item wins, a representation's layer is remembered for the next element, and
//! refused records are counted on one decoder. Almost all of its time is
//! parsing the records it walks, so those are parsed here first, in parallel,
//! into that decoder's cache. A record this step misses, skips or cannot read
//! is read by the walk as before; one it reads for nothing changes no result.

use super::{AppearanceResolver, EntityJob};
use crate::style::GeometryStyleInfo;
use ifc_lite_core::{decoder::ReadAhead, slot, DecodedEntity, EntityDecoder, IfcType};
use ifc_lite_geometry::representation::pds_representation_ids;
use rayon::prelude::*;
use rustc_hash::FxHashMap;

/// Jobs one thread reads ahead at a time.
const JOBS_PER_TASK: usize = 64;
/// Shared sources one thread reads ahead at a time. Their items can be long.
const MAPS_PER_TASK: usize = 4;

type Styles = FxHashMap<u32, GeometryStyleInfo>;

struct Reader<'d, 'c> {
    decoder: &'d EntityDecoder<'c>,
    styles: &'d Styles,
    read: Vec<ReadAhead>,
    /// The `IfcRepresentationMap`s the read items map.
    maps: Vec<u32>,
}

impl Reader<'_, '_> {
    fn record<T>(&mut self, id: u32, then: impl FnOnce(&DecodedEntity) -> T) -> Option<T> {
        if let Some(entity) = self.decoder.get_cached(id) {
            return Some(then(&entity));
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

    fn shape(&mut self, id: u32) {
        let representations: Option<Vec<u32>> = self.record(id, |shape| pds_representation_ids(shape).collect());
        for representation in representations.unwrap_or_default() {
            if self.items(representation) {
                return;
            }
        }
    }

    fn map(&mut self, id: u32) {
        let mapped = self.record(id, |map| map.get_ref(slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index()));
        if let Some(representation) = mapped.flatten() {
            self.items(representation);
        }
    }
}

impl AppearanceResolver {
    /// Read ahead what [`Self::resolve`] will read for `jobs`.
    pub(in crate::processor) fn read_ahead(&self, jobs: &[EntityJob], styles: &Styles, decoder: &mut EntityDecoder) {
        let shared = &*decoder;
        let reader = || Reader { decoder: shared, styles, read: Vec::new(), maps: Vec::new() };
        let mut tasks: Vec<_> = jobs
            .par_chunks(JOBS_PER_TASK)
            .map(|jobs| {
                let mut reader = reader();
                jobs.iter()
                    .filter_map(|job| job.product_definition_shape_id)
                    .filter(|shape| !self.color_by_shape.contains_key(shape))
                    .for_each(|shape| reader.shape(shape));
                (reader.read, reader.maps)
            })
            .collect();
        // Each source once, however many items map it.
        let mut maps: Vec<u32> = tasks.iter_mut().flat_map(|(_, maps)| maps.drain(..)).collect();
        maps.sort_unstable();
        maps.dedup();
        tasks.par_extend(maps.par_chunks(MAPS_PER_TASK).map(|maps| {
            let mut reader = reader();
            maps.iter().for_each(|&map| reader.map(map));
            (reader.read, Vec::new())
        }));
        decoder.keep_read_ahead(tasks.into_iter().flat_map(|(read, _)| read));
    }
}

#[cfg(test)]
#[path = "job_read_ahead_tests.rs"]
mod tests;
