// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Source {
    pub id: u32,
    pub model: String,
    pub guid: String,
    pub name: String,
    pub triangles: Vec<f32>,
    pub receiver: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Face {
    pub key: String,
    pub id: u32,
    pub model: String,
    pub guid: String,
    pub name: String,
    pub origin: [f64; 3],
    pub u: [f64; 3],
    pub v: [f64; 3],
    pub normal: [f64; 3],
    pub width: f64,
    pub height: f64,
    pub cell_size: f64,
    pub nx: usize,
    pub ny: usize,
    pub areas: Vec<f64>,
    pub triangles: Vec<f64>,
}
