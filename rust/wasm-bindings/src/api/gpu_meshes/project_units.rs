// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A file whose projects differ in their units, in the browser batches (#14634).
//!
//! The pre-pass sends the table once (`project-units`, before the first `jobs`)
//! and every worker installs it. A batch then keeps one decoder and router for
//! each unit group its elements have beside its own and meshes each element in
//! its group's. No event,
//! no table and no second decoder in any other file.

use super::batch_prepare::BatchSetup;
use crate::api::IfcAPI;
use ifc_lite_core::{EntityDecoder, ProjectUnitMap};
use ifc_lite_geometry::{GeometryRouter, ItemDedupCache};
use ifc_lite_processing::execution::RouterCaches;
use rustc_hash::FxHashMap;
use std::sync::{Arc, PoisonError};
use wasm_bindgen::prelude::*;

/// The installed table, cleared with the rest of the content caches.
pub(crate) struct ProjectUnitTable {
    /// Element to its place in `groups`.
    members: FxHashMap<u32, u32>,
    groups: Vec<UnitGroup>,
}

pub(super) struct UnitGroup {
    /// NaN when geometry refuses the unit, as on the batch wire.
    pub(super) unit_scale: f64,
    pub(super) plane_angle_to_radians: f64,
    /// Kept across batches like the first project's. The other two caches live
    /// for one batch: engine switches drop those of the first project only.
    items: ItemDedupCache,
}

impl UnitGroup {
    pub(super) fn router_caches(&self) -> RouterCaches {
        RouterCaches {
            items: self.items.clone(),
            brep_signatures: GeometryRouter::new_brep_signature_cache(),
            mapped_items: GeometryRouter::new_mapped_item_cache(),
        }
    }
}

/// The table on its way to the workers.
pub(super) struct ProjectUnitColumns {
    pub(super) ids: Vec<u32>,
    pub(super) groups: Vec<u32>,
    pub(super) unit_scales: Vec<f64>,
    pub(super) plane_angles: Vec<f64>,
}

impl ProjectUnitColumns {
    pub(super) fn new(units: &ProjectUnitMap) -> Self {
        let mut members: Vec<(u32, usize)> = units.members().collect();
        members.sort_unstable();
        Self {
            ids: members.iter().map(|&(id, _)| id).collect(),
            groups: members.iter().map(|&(_, group)| group as u32).collect(),
            unit_scales: units
                .groups()
                .iter()
                .map(|scales| if scales.length_unit_refused.is_some() { f64::NAN } else { scales.length_unit_scale })
                .collect(),
            plane_angles: units.groups().iter().map(|scales| scales.plane_angle_to_radians).collect(),
        }
    }

    pub(super) fn to_js(&self) -> js_sys::Object {
        let table = js_sys::Object::new();
        crate::api::set_js_prop(&table, "ids", &js_sys::Uint32Array::from(self.ids.as_slice()));
        crate::api::set_js_prop(&table, "groups", &js_sys::Uint32Array::from(self.groups.as_slice()));
        crate::api::set_js_prop(&table, "unitScales", &js_sys::Float64Array::from(self.unit_scales.as_slice()));
        crate::api::set_js_prop(&table, "planeAngles", &js_sys::Float64Array::from(self.plane_angles.as_slice()));
        table
    }
}

#[wasm_bindgen]
impl IfcAPI {
    /// Install the elements written in other units than the file's first
    /// project (the pre-pass `project-units` event, or `projectUnits` of
    /// `buildPrePassOnce`, which installs it on its own instance itself).
    /// `ids[i]` is meshed at `unitScales[groups[i]]` metres and
    /// `planeAngles[groups[i]]` radians per unit; every other element at the
    /// scales the batch call names. A NaN scale refuses the group's elements.
    /// Call it after `setEntityIndex`, which clears it. Throws when the columns
    /// do not fit together.
    #[wasm_bindgen(js_name = setProjectUnits)]
    pub fn set_project_units(
        &self,
        ids: Vec<u32>,
        groups: Vec<u32>,
        unit_scales: Vec<f64>,
        plane_angles: Vec<f64>,
    ) -> Result<(), JsValue> {
        let columns = ProjectUnitColumns { ids, groups, unit_scales, plane_angles };
        self.install_project_units(columns).map_err(JsValue::from_str)
    }
}

impl IfcAPI {
    pub(super) fn install_project_units(&self, columns: ProjectUnitColumns) -> Result<(), &'static str> {
        let ProjectUnitColumns { ids, groups, unit_scales, plane_angles } = columns;
        let known = unit_scales.len();
        if ids.len() != groups.len() || plane_angles.len() != known || groups.iter().any(|&group| group as usize >= known) {
            return Err("setProjectUnits: the columns do not fit together");
        }
        let table = ProjectUnitTable {
            members: ids.into_iter().zip(groups).collect(),
            groups: unit_scales
                .into_iter()
                .zip(plane_angles)
                .map(|(unit_scale, plane_angle_to_radians)| UnitGroup {
                    unit_scale,
                    plane_angle_to_radians,
                    items: GeometryRouter::new_dedup_cache(),
                })
                .collect(),
        };
        *self.content.cached_project_units.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(table));
        Ok(())
    }

    pub(super) fn project_units(&self) -> Option<Arc<ProjectUnitTable>> {
        self.content.cached_project_units.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

/// A batch's decoder and router per unit group, beside those of its setup.
pub(super) struct BatchUnits<'a> {
    table: Arc<ProjectUnitTable>,
    /// The groups of the batch's elements, ascending: a file may hold many more.
    present: Vec<u32>,
    /// Parallel to `present`.
    pub(super) lanes: Vec<(EntityDecoder<'a>, GeometryRouter)>,
}

impl<'a> BatchUnits<'a> {
    pub(super) fn new(
        table: Arc<ProjectUnitTable>,
        jobs_flat: &[u32],
        lane: impl FnMut(&UnitGroup) -> (EntityDecoder<'a>, GeometryRouter),
    ) -> Self {
        let groups = jobs_flat.chunks_exact(3).filter_map(|job| table.members.get(&job[0]).copied());
        let mut present: Vec<u32> = groups.collect();
        present.sort_unstable();
        present.dedup();
        let lanes = present.iter().map(|&group| &table.groups[group as usize]).map(lane).collect();
        Self { table, present, lanes }
    }

    fn lane_of(&mut self, group: usize) -> Option<&mut (EntityDecoder<'a>, GeometryRouter)> {
        let place = self.present.binary_search(&(group as u32)).ok()?;
        self.lanes.get_mut(place)
    }
}

impl BatchSetup<'_> {
    pub(super) fn unit_group(&self, id: u32) -> Option<usize> {
        self.units.as_ref()?.table.members.get(&id).map(|&group| group as usize)
    }

    /// Exchange the setup's decoder and router with those of `group`: once
    /// before an element of the group, once after it.
    pub(super) fn exchange_units(&mut self, group: Option<usize>) {
        let lane = self.units.as_mut().zip(group).and_then(|(units, group)| units.lane_of(group));
        if let Some((decoder, router)) = lane {
            std::mem::swap(&mut self.decoder, decoder);
            std::mem::swap(&mut self.router, router);
        }
    }
}

/// Say once, in the console, what the file leaves open or refuses.
pub(in crate::api) fn warn_notes(units: &ProjectUnitMap, elements: &[u32], decoder: &mut EntityDecoder) {
    for note in ifc_lite_processing::project_units::notes(units, elements, decoder) {
        super::batch_host::warn(&format!("[IFC-LITE] {note}"));
    }
}
