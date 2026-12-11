// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::{EntityDecoder, EntityScanner};
use ifc_lite_processing::prepass::resolve_geometry_optics;
use ifc_lite_processing::style::ColourOrFactor;
use wasm_bindgen::prelude::*;

fn select_wire(value: Option<ColourOrFactor>) -> [f64; 3] {
    match value {
        Some(ColourOrFactor::Factor(factor)) => [f64::from(factor), f64::NAN, f64::NAN],
        Some(ColourOrFactor::Colour(rgb)) => rgb.map(f64::from),
        None => [f64::NAN; 3],
    }
}

/// Authored Render optics keyed by model-local styled representation item,
/// as thirteen doubles per entry: id, surface RGB, transmission SELECT,
/// reflection SELECT, diffuse transmission SELECT. SELECTs use RGB, factor + NaN + NaN, or all NaN.
#[wasm_bindgen(js_name = readSurfaceOptics)]
pub fn read_surface_optics(content: &[u8]) -> Vec<f64> {
    let mut scanner = EntityScanner::new(content);
    let mut styled = Vec::new();
    while let Some((id, name, start, end)) = scanner.next_entity() {
        if name.eq_ignore_ascii_case("IFCSTYLEDITEM") {
            styled.push((id, start, end));
        }
    }
    let mut decoder = EntityDecoder::new(content);
    let mut wire = Vec::new();
    for (id, (surface, optics)) in resolve_geometry_optics(&styled, &mut decoder) {
        if !surface.into_iter().all(f32::is_finite) {
            continue;
        }
        wire.push(f64::from(id));
        wire.extend(surface.map(f64::from));
        wire.extend(select_wire(optics.transmission_colour));
        wire.extend(select_wire(optics.reflection_colour));
        wire.extend(select_wire(optics.diffuse_transmission_colour));
    }
    wire
}
