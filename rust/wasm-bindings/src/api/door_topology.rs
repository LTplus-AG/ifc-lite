// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::IfcAPI;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl IfcAPI {
    /// Analyze hosted door topology in a STEP model. With both endpoints,
    /// return a minimum-door route in the known graph instead of the graph.
    ///
    /// Pass either no endpoints or two positive space EXPRESS IDs. One
    /// endpoint alone, or a zero ID, throws. With `spatial`, the graph adds
    /// occupancy, shared walls, stairs and ramps. Routes cross doors, stairs
    /// and ramps, never shared walls.
    #[wasm_bindgen(js_name = doorTopology)]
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
}

impl IfcAPI {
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
