// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `ModelMetadata` half of the META section, including the #15311 unit fields.

use super::super::wire::{Reader, Writer};
use super::super::CodecError;
use super::{decode_georef, encode_georef};
use crate::types::response::{CoordinateInfo, ModelMetadata, ProjectUnitsMeta};

pub(super) fn encode_metadata(w: &mut Writer, m: &ModelMetadata) {
    let ModelMetadata {
        schema_version,
        entity_count,
        geometry_entity_count,
        coordinate_info,
        length_unit_scale,
        length_unit_refused,
        georeferencing,
        georeferencing_length_unit_scale,
        georeferencing_units_refused,
        area_unit_scale,
        area_unit_status,
        volume_unit_scale,
        volume_unit_status,
        time_unit_scale,
        time_unit_status,
        mass_unit_scale,
        mass_unit_status,
        projects,
    } = m;
    w.str(schema_version);
    w.len(*entity_count);
    w.len(*geometry_entity_count);
    let CoordinateInfo { origin_shift, is_geo_referenced } = coordinate_info;
    w.f64_fixed(origin_shift);
    w.bool(*is_geo_referenced);
    w.opt(*length_unit_scale, Writer::f64);
    w.opt_u32(*length_unit_refused);
    w.opt(georeferencing.as_ref(), encode_georef);
    w.opt(*georeferencing_length_unit_scale, Writer::f64);
    w.opt_u32(*georeferencing_units_refused);
    w.opt(*area_unit_scale, Writer::f64);
    w.opt_str(area_unit_status);
    w.opt(*volume_unit_scale, Writer::f64);
    w.opt_str(volume_unit_status);
    w.opt(*time_unit_scale, Writer::f64);
    w.opt_str(time_unit_status);
    w.opt(*mass_unit_scale, Writer::f64);
    w.opt_str(mass_unit_status);
    w.opt(projects.as_ref(), |w, rows| {
        w.len(rows.len());
        for row in rows {
            encode_project(w, row);
        }
    });
}

pub(super) fn decode_metadata(r: &mut Reader<'_>) -> Result<ModelMetadata, CodecError> {
    Ok(ModelMetadata {
        schema_version: r.str()?,
        entity_count: r.usize()?,
        geometry_entity_count: r.usize()?,
        coordinate_info: CoordinateInfo { origin_shift: r.f64_fixed()?, is_geo_referenced: r.bool()? },
        length_unit_scale: r.opt(Reader::f64)?,
        length_unit_refused: r.opt_u32()?,
        georeferencing: r.opt(decode_georef)?,
        georeferencing_length_unit_scale: r.opt(Reader::f64)?,
        georeferencing_units_refused: r.opt_u32()?,
        area_unit_scale: r.opt(Reader::f64)?,
        area_unit_status: r.opt_str()?,
        volume_unit_scale: r.opt(Reader::f64)?,
        volume_unit_status: r.opt_str()?,
        time_unit_scale: r.opt(Reader::f64)?,
        time_unit_status: r.opt_str()?,
        mass_unit_scale: r.opt(Reader::f64)?,
        mass_unit_status: r.opt_str()?,
        projects: r.opt(|r| {
            let n = r.count(4)?;
            (0..n).map(|_| decode_project(r)).collect()
        })?,
    })
}

fn encode_project(w: &mut Writer, row: &ProjectUnitsMeta) {
    let ProjectUnitsMeta {
        project_id,
        length_unit_scale,
        length_unit_status,
        area_unit_scale,
        area_unit_status,
        volume_unit_scale,
        volume_unit_status,
    } = row;
    w.u32(*project_id);
    w.opt(*length_unit_scale, Writer::f64);
    w.opt_str(length_unit_status);
    w.opt(*area_unit_scale, Writer::f64);
    w.opt_str(area_unit_status);
    w.opt(*volume_unit_scale, Writer::f64);
    w.opt_str(volume_unit_status);
}

fn decode_project(r: &mut Reader<'_>) -> Result<ProjectUnitsMeta, CodecError> {
    Ok(ProjectUnitsMeta {
        project_id: r.u32()?,
        length_unit_scale: r.opt(Reader::f64)?,
        length_unit_status: r.opt_str()?,
        area_unit_scale: r.opt(Reader::f64)?,
        area_unit_status: r.opt_str()?,
        volume_unit_scale: r.opt(Reader::f64)?,
        volume_unit_status: r.opt_str()?,
    })
}
