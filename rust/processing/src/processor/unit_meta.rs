// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Extra `ModelMetadata` unit fields (#15311): declared area/volume/time/mass
//! scales and one row per `IfcProject`. Never invents an SI default.

use crate::types::response::{ModelMetadata, ProjectUnitsMeta};
use ifc_lite_core::{project_unit_declaration, EntityDecoder, EntityScanner, IfcType, UnitWire};
use rustc_hash::FxHashSet;

pub(super) fn fill_declared_units(
    metadata: &mut ModelMetadata,
    decoder: &mut EntityDecoder<'_>,
    georef_candidates: &[(u32, IfcType)],
    cancelled: bool,
) {
    let project_ids = live_project_ids(decoder, georef_candidates, cancelled);
    if project_ids.is_empty() {
        return;
    }
    let first = project_ids[0];
    fill_kind(decoder, first, "AREAUNIT", &mut metadata.area_unit_scale, &mut metadata.area_unit_status);
    fill_kind(decoder, first, "VOLUMEUNIT", &mut metadata.volume_unit_scale, &mut metadata.volume_unit_status);
    fill_kind(decoder, first, "TIMEUNIT", &mut metadata.time_unit_scale, &mut metadata.time_unit_status);
    fill_kind(decoder, first, "MASSUNIT", &mut metadata.mass_unit_scale, &mut metadata.mass_unit_status);

    let mut projects = Vec::with_capacity(project_ids.len());
    for project_id in project_ids {
        let mut row = ProjectUnitsMeta { project_id, ..Default::default() };
        fill_kind(decoder, project_id, "LENGTHUNIT", &mut row.length_unit_scale, &mut row.length_unit_status);
        fill_kind(decoder, project_id, "AREAUNIT", &mut row.area_unit_scale, &mut row.area_unit_status);
        fill_kind(decoder, project_id, "VOLUMEUNIT", &mut row.volume_unit_scale, &mut row.volume_unit_status);
        projects.push(row);
    }
    metadata.projects = Some(projects);
}

fn fill_kind(
    decoder: &mut EntityDecoder,
    project_id: u32,
    unit_type: &str,
    scale: &mut Option<f64>,
    status: &mut Option<String>,
) {
    match project_unit_declaration(decoder, project_id, unit_type) {
        None => *status = Some("undeclared".into()),
        Some(UnitWire::Declared { scale: s, .. }) => {
            *scale = Some(s);
            *status = Some("declared".into());
        }
        Some(UnitWire::NotConvertible { .. }) => *status = Some("not_convertible".into()),
        Some(UnitWire::Unreadable { .. }) => *status = Some("unreadable".into()),
    }
}

/// Resolve live `IfcProject` express IDs in source order from the scan's
/// `georef_candidates` instead of re-scanning the entire file via
/// `decoder.project_ids()`. Falls back to `decoder.project_ids()` if the pass
/// was cancelled (candidates were cleared) or if duplicate `IfcProject` IDs
/// exist (where the live last-wins order can differ from first-occurrence
/// scan order).
fn live_project_ids(
    decoder: &mut EntityDecoder<'_>,
    georef_candidates: &[(u32, IfcType)],
    cancelled: bool,
) -> Vec<u32> {
    if cancelled {
        return decoder.project_ids();
    }
    let mut ids = Vec::new();
    let mut seen = FxHashSet::default();
    for (id, ifc_type) in georef_candidates {
        if *ifc_type != IfcType::IfcProject {
            continue;
        }
        let id = *id;
        if !seen.insert(id) {
            return decoder.project_ids();
        }
        ids.push(id);
    }
    if ids.is_empty() {
        return ids;
    }
    // Confirm each scanned id still resolves to an `IFCPROJECT` in the active
    // entity index (e.g. a malformed file that overwrote `#1=IFCPROJECT` with
    // a later `#1=IFCWALL` leaves no live project for `#1`).
    ids.retain(|&id| {
        decoder
            .get_raw_bytes(id)
            .and_then(|raw| EntityScanner::new(raw).next_entity())
            .is_some_and(|(_, kind, _, _)| ifc_lite_core::keyword_eq(kind, "IFCPROJECT"))
    });
    ids
}
