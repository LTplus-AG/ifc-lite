/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use super::IfcAPI;
use std::io::Write;
use wasm_bindgen::prelude::*;

// Bound serialization while writing, before a hostile document expands its output.
struct BoundedJson(Vec<u8>);
impl Write for BoundedJson {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > (128 * 1024 * 1024usize).saturating_sub(self.0.len()) {
            return Err(std::io::Error::other("CityJSON serialized output exceeds 128 MiB"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

#[wasm_bindgen]
impl IfcAPI {
    /// Build bounded terrain geometry in the shared Rust context mesh representation.
    #[wasm_bindgen(js_name = buildHeightGridBytes)]
    pub fn build_height_grid_bytes(&self, bytes: &[u8]) -> Result<String, JsValue> {
        let document = ifc_lite_city_model::parse_height_grid(bytes, &Default::default())
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serialize_city_model(&document)
    }

    /// Build a qualified same-lattice border seam strip between two adjacent height grids.
    #[wasm_bindgen(js_name = buildHeightGridSeamBytes)]
    pub fn build_height_grid_seam_bytes(&self, bytes: &[u8]) -> Result<Option<String>, JsValue> {
        let document = ifc_lite_city_model::parse_height_grid_seam(bytes, &Default::default())
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        match document {
            Some(model) => serialize_city_model(&model).map(Some),
            None => Ok(None),
        }
    }

    /// Decode provider-attested CityGML for display, with source precision provenance.
    #[wasm_bindgen(js_name = parseCityGmlDisplayBytes)]
    pub fn parse_city_gml_display_bytes(
        &self,
        bytes: &[u8],
        source: &str,
        lod: Option<String>,
    ) -> Result<String, JsValue> {
        use ifc_lite_city_model::CityGmlDisplaySource;
        let source = match source {
            "berlin-lod2" => CityGmlDisplaySource::BerlinLod2,
            "vienna-lod21" => CityGmlDisplaySource::ViennaLod21,
            _ => return Err(JsValue::from_str("unknown CityGML display source")),
        };
        let options = ifc_lite_city_model::ParseOptions {
            preferred_lod: lod,
            ..Default::default()
        };
        let document = ifc_lite_city_model::parse_citygml_display(bytes, &options, source)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serialize_city_model(&document)
    }

    /// CityGML uses the same mesh/metadata records and tessellator as CityJSON.
    #[wasm_bindgen(js_name = parseCityGmlBytes)]
    pub fn parse_city_gml_bytes(&self, bytes: &[u8], lod: Option<String>) -> Result<String, JsValue> {
        let options = ifc_lite_city_model::ParseOptions { preferred_lod: lod, ..Default::default() };
        let document = ifc_lite_city_model::parse_citygml(bytes, &options)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serialize_city_model(&document)
    }

    /// The same owned Rust parser used by native tools. No geometry is decoded in JS.
    #[wasm_bindgen(js_name = parseCityJsonBytes)]
    pub fn parse_city_json_bytes(&self, bytes: &[u8], lod: Option<String>) -> Result<String, JsValue> {
        let options = ifc_lite_city_model::ParseOptions {
            preferred_lod: lod,
            ..Default::default()
        };
        let document = ifc_lite_city_model::parse_cityjson(bytes, &options)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serialize_city_model(&document)
    }

    /// Decode one normalized 3DBAG CityJSON page for display using its declared source grid.
    #[wasm_bindgen(js_name = parseThreeDBagCityJsonBytes)]
    pub fn parse_three_d_bag_city_json_bytes(&self, bytes: &[u8]) -> Result<String, JsValue> {
        let document = ifc_lite_city_model::parse_3dbag_cityjson(bytes, &Default::default())
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        serialize_city_model(&document)
    }
}

fn serialize_city_model(document: &ifc_lite_city_model::CityModel) -> Result<String, JsValue> {
    let mut output = BoundedJson(Vec::new());
    serde_json::to_writer(&mut output, document)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    String::from_utf8(output.0).map_err(|error| JsValue::from_str(&error.to_string()))
}
