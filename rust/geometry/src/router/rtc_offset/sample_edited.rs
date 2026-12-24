// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The canonical RTC sampling window of a model with edited entities: the one
//! a file that says the same would give.

use super::sample_window::MAX_SAMPLES;
use super::GeometryRouter;
use ifc_lite_core::{geometry_flags_by_name, is_geometry_job, slot, DecodedEntity, EntityDecoder, EntityScanner};

/// [`is_geometry_job`] for an edited entity, which has no record to ask.
pub(super) fn is_edited_geometry_job(entity: &DecodedEntity) -> bool {
    let (geometry, spatial) = geometry_flags_by_name(entity.ifc_type.name());
    geometry || spatial && entity.attr(slot::IfcProduct::REPRESENTATION).is_some_and(|value| !value.is_null())
}

impl GeometryRouter {
    pub(super) fn sample_edited_model(&self, content: &[u8], decoder: &mut EntityDecoder) -> Vec<(f64, f64, f64)> {
        let mut translations = Vec::new();
        let mut scanner = EntityScanner::new(content);
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            let sample = match decoder.edited_record(id, start, end) {
                Some(edited) => is_edited_geometry_job(&edited).then(|| self.sample_element_translation(&edited, decoder)),
                None => is_geometry_job(type_name, &content[start..end])
                    .then(|| decoder.decode_at_uncached(start, end).ok())
                    .flatten()
                    .map(|entity| self.sample_element_translation(&entity, decoder)),
            };
            translations.extend(sample.flatten());
            if translations.len() == MAX_SAMPLES {
                return translations;
            }
        }
        let added = decoder.added_entities();
        let jobs = added.iter().filter(|(_, entity)| is_edited_geometry_job(entity));
        // `take` pulls no product past the window, like the scan above.
        let open = MAX_SAMPLES - translations.len();
        translations.extend(jobs.filter_map(|(_, entity)| self.sample_element_translation(entity, decoder)).take(open));
        translations
    }
}
