// SPDX-License-Identifier: MPL-2.0
//! Placing an occurrence: its source, folded for the watertight cleanup if the
//! walk asked for that, then moved by its mapping.
use super::*;

impl MappingControl<'_> {
    /// Place an occurrence's source-coords parts by its mapping.
    pub(super) fn place(&self, place: Place, router: &GeometryRouter) -> MappingValue {
        let Place { parts, item_id, source_id, transform, truncated } = place;
        let value = match parts {
            Placing::Retained(values) => return Self::place_retained_mapping(item_id, source_id, transform, *values),
            Placing::Cached(mesh) => router.clone_cached_mesh(&mesh).map(|mesh| vec![mesh]),
            Placing::Walked(parts) => Ok(parts),
        };
        // Only the root's: a nested source goes into the parent's cache entry,
        // which hosts about to be cut share and which must stay unfolded.
        let fold = self.folding == Folding::Source && self.levels.is_empty();
        let value = value.map(|mut parts| {
            if fold {
                parts.iter_mut().for_each(fold_straight_points);
            }
            router.place_mapped_parts(source_id, &mut parts, transform.as_ref());
            parts
        });
        MappingValue::Placed {
            item_id,
            truncated,
            value,
        }
    }
}
