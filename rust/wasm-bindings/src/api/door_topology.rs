// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::IfcAPI;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl IfcAPI {
    /// Analyze hosted door topology in a STEP model, or find a route between two spaces.
    ///
    /// Pass no endpoints for the graph or two positive, 32-bit integer space
    /// EXPRESS IDs for a route. Other endpoint combinations throw.
    /// With `spatial`, the graph adds occupancy, shared walls, stairs and ramps.
    /// A found spatial route lists the traversed doors, stairs and ramps in
    /// `connectors`. A found door-only route lists its doors in `doors`.
    #[wasm_bindgen(js_name = doorTopology)]
    pub fn door_topology_js(
        &self,
        content: &[u8],
        from: Option<f64>,
        to: Option<f64>,
        spatial: Option<bool>,
    ) -> Result<String, JsValue> {
        let integer_id = |id: f64| {
            (id >= 1.0 && id <= f64::from(u32::MAX) && id.fract() == 0.0)
                .then_some(id as u32)
                .ok_or_else(|| JsValue::from_str("Provide two positive space EXPRESS IDs"))
        };
        self.door_topology_with_spatial(
            content,
            from.map(integer_id).transpose()?,
            to.map(integer_id).transpose()?,
            spatial,
        )
    }
}

impl IfcAPI {
    /// The Rust entry point for door and spatial topology.
    pub fn door_topology_with_spatial(
        &self,
        content: &[u8],
        from: Option<u32>,
        to: Option<u32>,
        spatial: Option<bool>,
    ) -> Result<String, JsValue> {
        let endpoints = match (from, to) {
            (None, None) => None,
            (Some(from), Some(to)) if from != 0 && to != 0 => Some((from, to)),
            _ => return Err(JsValue::from_str("Provide two positive space EXPRESS IDs")),
        };
        let json = if spatial == Some(true) {
            let graph = ifc_lite_processing::spatial_topology::analyze_spatial_topology(
                content, 50_000_000,
            );
            match endpoints {
                Some((from, to)) => serde_json::to_string(&graph.route(from, to)),
                None => serde_json::to_string(&graph),
            }
        } else {
            let graph =
                ifc_lite_processing::door_topology::analyze_door_topology(content, 50_000_000);
            match endpoints {
                Some((from, to)) => serde_json::to_string(&graph.route(from, to)),
                None => serde_json::to_string(&graph),
            }
        };
        json.map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// [`IfcAPI::door_topology_with_spatial`] without the spatial choice, at
    /// the signature ifc-lite-wasm 32.0.0 published.
    pub fn door_topology(
        &self,
        content: &[u8],
        from: Option<u32>,
        to: Option<u32>,
    ) -> Result<String, JsValue> {
        self.door_topology_with_spatial(content, from, to, None)
    }
}
