// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Extra `ModelMetadata` unit fields (#15311): declared area/volume/time/mass
//! scales and one row per `IfcProject`. Never invents an SI default.

use crate::types::response::{ModelMetadata, ProjectUnitsMeta};
use ifc_lite_core::{
    build_entity_index, find_project_ids, project_unit_declaration, EntityDecoder, UnitWire,
};

pub(super) fn fill_declared_units(metadata: &mut ModelMetadata, content: &[u8]) {
    let index = std::sync::Arc::new(build_entity_index(content));
    let mut decoder = EntityDecoder::with_arc_index(content, index);
    let project_ids = find_project_ids(content);
    if project_ids.is_empty() {
        return;
    }
    let first = project_ids[0];
    fill_kind(&mut decoder, first, "AREAUNIT", &mut metadata.area_unit_scale, &mut metadata.area_unit_status);
    fill_kind(&mut decoder, first, "VOLUMEUNIT", &mut metadata.volume_unit_scale, &mut metadata.volume_unit_status);
    fill_kind(&mut decoder, first, "TIMEUNIT", &mut metadata.time_unit_scale, &mut metadata.time_unit_status);
    fill_kind(&mut decoder, first, "MASSUNIT", &mut metadata.mass_unit_scale, &mut metadata.mass_unit_status);

    let mut projects = Vec::with_capacity(project_ids.len());
    for project_id in project_ids {
        let mut row = ProjectUnitsMeta { project_id, ..Default::default() };
        fill_kind(&mut decoder, project_id, "LENGTHUNIT", &mut row.length_unit_scale, &mut row.length_unit_status);
        fill_kind(&mut decoder, project_id, "AREAUNIT", &mut row.area_unit_scale, &mut row.area_unit_status);
        fill_kind(&mut decoder, project_id, "VOLUMEUNIT", &mut row.volume_unit_scale, &mut row.volume_unit_status);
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
