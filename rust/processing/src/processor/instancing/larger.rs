// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The copies that are larger than their template, where joining corners changed it (#14824).
//! In such a copy the change would be larger than one mesh may have, so it is made from the
//! shape before that and joined at its own size.

use super::{cut_shape, occurrence_mesh};
use crate::element::{close_copy, Unjoined};
use crate::types::mesh::{MeshData, RawInstanceOccurrence};
use ifc_lite_geometry::{bake_source_with_origin, bake_template_at_world, SharedMappedItemCache, TemplateScale};

/// Shared between the native finalize and the browser batch, so that they cannot drift.
pub struct LargerCopies {
    template: MeshData,
    scale: TemplateScale,
}

impl LargerCopies {
    /// `None` if joining left `template` as it was: then all its copies may share it.
    pub fn of(template: &MeshData, unjoined: &[Unjoined]) -> Option<Self> {
        let template = unjoined.iter().find_map(|u| u.of(template))?;
        let world = ifc_lite_geometry::compose_instance_world_row_major(template.instance.as_ref()?);
        Some(Self { template, scale: TemplateScale::new(&world) })
    }

    pub fn include(&self, occ: &RawInstanceOccurrence) -> bool {
        self.scale.is_smaller_than(&occ.world_transform)
    }

    /// `occ` as a mesh of its own: from the shape as it was cut, or from the template as it
    /// was before joining where the cache has no such shape. `None` if `f32` cannot hold it.
    pub fn bake(&self, occ: &RawInstanceOccurrence, cache: &SharedMappedItemCache, rtc: [f64; 3]) -> Option<MeshData> {
        let world = &occ.world_transform;
        let source = cut_shape(cache, occ.rep_identity).and_then(|source| bake_source_with_origin(&source, world, rtc));
        let (baked, origin, _) = source.or_else(|| bake_template_at_world(&super::as_ref(&self.template), world, rtc, f64::INFINITY))?;
        Some(close_copy(occurrence_mesh(occ, baked).with_origin(origin)).0)
    }
}
