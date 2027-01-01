// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The copies of a shape whose template had corners joined (#14824). What joining changed
//! counts for a whole element at its own size. So the template is shared by copies that are
//! the only mesh of their element and of the same size; any other copy is made from the shape
//! as it was cut.

use super::{cut_shape, occurrence_mesh};
use crate::element::{close_recovered, StyleSource, Unjoined};
use crate::types::mesh::{MeshData, RawInstanceOccurrence};
use ifc_lite_geometry::{bake_source_with_origin, bake_template_at_world, joined_identity, SharedMappedItemCache};
use rustc_hash::FxHashMap;

/// Shared between the native finalize and the browser batch, so that they cannot drift.
pub struct JoinedShapes<'a> {
    /// By the identity that the copies carry, where no template was left as it was cut.
    shapes: FxHashMap<u128, &'a Unjoined>,
    /// How many meshes and copies each element has.
    parts: FxHashMap<u32, usize>,
}

impl<'a> JoinedShapes<'a> {
    /// `has_template`: whether one of `meshes` is the template of that identity.
    pub fn new<'m>(
        unjoined: &'a [Unjoined],
        has_template: impl Fn(u128) -> bool,
        meshes: impl Iterator<Item = &'m MeshData>,
        occurrences: impl Iterator<Item = &'m RawInstanceOccurrence>,
    ) -> Self {
        let mut shapes = FxHashMap::<u128, &Unjoined>::default();
        // They come in any order: the first element with one to share decides.
        let order = |u: &Unjoined| (!u.shared.is_some_and(&has_template), u.cut.express_id, u.cut.geometry_item_id);
        for u in unjoined.iter().filter(|u| !has_template(u.rep)) {
            let first = shapes.entry(u.rep).or_insert(u);
            if order(u) < order(first) {
                *first = u;
            }
        }
        let mut parts = FxHashMap::default();
        for id in meshes.map(|m| m.express_id).chain(occurrences.map(|occ| occ.express_id)) {
            *parts.entry(id).or_default() += 1;
        }
        Self { shapes, parts }
    }

    /// The identity of the template that copies of `rep` share.
    pub fn template_of(&self, rep: u128) -> u128 {
        self.shapes.get(&rep).and_then(|u| u.shared).unwrap_or(rep)
    }

    /// Every shape whose template has another identity than its copies carry: theirs first.
    pub fn renamed(&self) -> impl Iterator<Item = (u128, u128)> + '_ {
        self.shapes.iter().filter_map(|(&rep, u)| Some((rep, u.shared?)))
    }

    /// `copies` without those that may not share a joined template. These become meshes of
    /// their own in `made`: from the shape as it was cut, or from the template as it was
    /// before joining where the cache has no such shape.
    pub fn take_own(
        &self,
        copies: Vec<(RawInstanceOccurrence, StyleSource)>,
        cache: &SharedMappedItemCache,
        rtc: [f64; 3],
        made: &mut Vec<(MeshData, StyleSource)>,
    ) -> Vec<(RawInstanceOccurrence, StyleSource)> {
        let mut sharing = copies;
        sharing.retain(|(occ, style)| {
            let Some(shape) = self.shapes.get(&occ.rep_identity) else { return true };
            let world = &occ.world_transform;
            let alone = self.parts.get(&occ.express_id) == Some(&1);
            if alone && shape.shared.is_some() && joined_identity(shape.rep, world) == shape.shared {
                return true;
            }
            let source = cut_shape(cache, shape.rep).and_then(|source| bake_source_with_origin(&source, world, rtc));
            match source.or_else(|| bake_template_at_world(&super::as_ref(&shape.cut), world, rtc, f64::INFINITY)) {
                Some((baked, origin, _)) => made.push((occurrence_mesh(occ, baked).with_origin(origin), *style)),
                None => tracing::warn!(express_id = occ.express_id, "instancing: failed to bake a copy of a joined shape"),
            }
            false
        });
        sharing
    }

    /// Close the gaps of the elements that consist of nothing but `made`, each as a whole.
    /// Of another element some parts were closed already or are drawn from a template.
    pub fn close(&self, made: &mut [(MeshData, StyleSource)]) {
        let mut made: Vec<&mut MeshData> = made.iter_mut().map(|(mesh, _)| mesh).collect();
        made.sort_by_key(|mesh| mesh.express_id);
        for element in made.chunk_by_mut(|a, b| a.express_id == b.express_id) {
            if self.parts.get(&element[0].express_id) == Some(&element.len()) {
                close_recovered(element);
            }
        }
    }
}
