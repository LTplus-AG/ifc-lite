// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Keep the full IFC triangle soup in the worker's WASM instance. Only the
//! selected results and review data cross the boundary as JSON.
use crate::types::{Face, Source};
use serde_json::Value;
use wasm_bindgen::prelude::*;

// Progress has no return value, so a caught JS exception cannot leak a
// reference through a discarded wasm-bindgen result slot.
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "(fraction: number) => void")]
    pub type Reporter;
    #[wasm_bindgen(method, structural, catch, js_name = call)]
    fn report(this: &Reporter, receiver: &JsValue, fraction: f64) -> Result<(), JsValue>;
}

fn parse(input: &str) -> Result<Value, String> {
    serde_json::from_str(input).map_err(|e| e.to_string())
}

#[wasm_bindgen(js_name = solarInput)]
pub fn solar_input(action: &str, input: &str) -> Result<String, String> {
    let value = parse(input)?;
    let result = match action {
        "buildings" => crate::buildings::buildings(&value),
        "surroundings" => crate::buildings::check(&value),
        "terrain" => crate::terrain::terrain(&value),
        "weather" => crate::weather::weather(&value),
        "layout" => crate::panels::layout(&value),
        _ => return Err("Unknown solar operation".into()),
    }?;
    Ok(result.to_string())
}

#[wasm_bindgen]
#[derive(Default)]
pub struct SolarScene {
    sources: Vec<Source>,
    faces: Vec<Face>,
}

#[wasm_bindgen]
impl SolarScene {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, meta: &str, triangles: Vec<f32>) -> Result<(), String> {
        let mut source: Source = serde_json::from_str(meta).map_err(|e| e.to_string())?;
        if !triangles.len().is_multiple_of(9) || !triangles.iter().all(|n| n.is_finite()) {
            return Err("Invalid solar geometry".into());
        }
        source.triangles = triangles;
        self.sources.push(source);
        Ok(())
    }

    pub fn review(&mut self, step: f64) -> Result<String, String> {
        self.faces = crate::grid::grid(&self.sources, step)?;
        serde_json::to_string(&self.faces).map_err(|e| e.to_string())
    }

    pub fn calculate(
        &mut self,
        keys: &str,
        options: &str,
        progress: &Reporter,
    ) -> Result<String, String> {
        let keys: std::collections::HashSet<String> =
            serde_json::from_str(keys).map_err(|e| e.to_string())?;
        let selected: Vec<_> = self
            .faces
            .iter()
            .filter(|face| keys.contains(&face.key))
            .cloned()
            .collect();
        if selected.len() != keys.len() || keys.is_empty() {
            return Err("Invalid surface selection".into());
        }
        let options = parse(options)?;
        if !options["horizon"].is_null() || !options["profiles"].is_null() {
            return Err("Terrain mesh required instead of a shared horizon".into());
        }
        let schedule = crate::schedule::schedule(&options)?;
        let result =
            crate::exposure::try_calculate(&self.sources, &selected, &schedule, &mut |v| {
                progress
                    .report(&JsValue::NULL, v)
                    .map_err(|_| "Solar progress callback failed".to_owned())
            })?;
        Ok(result.to_string())
    }
}
