// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The vertices of a seam between two height grids, placed so that every strip
//! draws a common vertex at exactly the same position.

use crate::quantize::{check_upward, localize, upward};
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, Limits};
use ifc_lite_geometry::math::v3::{add, dot, V3};
use serde_json::{json, Value};

/// The positions that a seam can take: multiples of powers of two. f32 holds the
/// distance between any two of them that lie close enough together exactly, so
/// strips around different origins draw their common vertices at the same place.
pub(crate) struct Lattice([f64; 3]);

impl Lattice {
    /// Half of this share of the shortest border step is the most that a vertex
    /// moves sideways: 0.06 mm for a 30 m grid. A strip still holds 16 to 64 steps.
    const SHARE: f64 = 1.0 / 262_144.0;
    /// Heights are metres: an eighth of a millimetre, and 2 km within one strip.
    const LIFT: f64 = 1.0 / 8192.0;

    pub(crate) fn new(shortest_step: f64) -> Self {
        let plan = (shortest_step * Self::SHARE).log2().floor().exp2();
        Self([plan, plan, Self::LIFT])
    }

    pub(crate) fn place(&self, p: V3) -> V3 {
        std::array::from_fn(|k| (p[k] / self.0[k]).round() * self.0[k])
    }
}

/// The corners of one open cell: on the first border, then on the second.
pub(crate) type Cell = [V3; 4];

/// A run of seam cells around one origin. A long border needs several, because
/// f32 cannot hold every vertex exactly far away from its origin.
pub(crate) struct Strip {
    origin: V3,
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
}

impl Strip {
    fn at(origin: V3) -> Self {
        Self { origin, positions: Vec::new(), normals: Vec::new(), indices: Vec::new() }
    }

    /// Whether all of `corners` are drawn exactly where they are.
    fn holds(&self, corners: &Cell) -> Result<bool, CityError> {
        for &p in corners {
            if add(self.origin, localize(p, self.origin)?.0.map(f64::from)) != p {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Draw the triangle `to`, which stands for `from` between the two grids.
    fn push(&mut self, from: [V3; 3], to: [V3; 3]) -> Result<(), CityError> {
        let (order, normal, _) = upward(from, "seam triangle")?;
        check_upward(order.map(|k| from[k]), order.map(|k| to[k]), normal, "seam triangle")?;
        let length = dot(normal, normal).sqrt();
        let unit = normal.map(|v| (v / length) as f32);
        for k in order {
            self.indices.push((self.positions.len() / 3) as u32);
            self.positions.extend_from_slice(&localize(to[k], self.origin)?.0);
            self.normals.extend_from_slice(&unit);
        }
        Ok(())
    }

    pub(crate) fn feature(self, number: usize, attributes: Value) -> CityFeature {
        CityFeature {
            id: if number == 0 { "height-grid-seam".into() } else { format!("height-grid-seam-{}", number + 1) },
            object_type: "TINRelief".into(),
            parents: Vec::new(),
            children: Vec::new(),
            attributes,
            origin: self.origin,
            mesh: CityMesh {
                parts: vec![CityMeshPart {
                    name: "seam".into(),
                    first_index: 0,
                    index_count: self.indices.len(),
                    geometry_index: 0,
                    surface_index: 0,
                    boundary_path: Vec::new(),
                    lod: None,
                    semantic: Some(json!({"type": "GroundSurface", "seam": true})),
                }],
                positions: self.positions,
                normals: self.normals,
                uvs: Vec::new(),
                indices: self.indices,
            },
        }
    }
}

pub(crate) fn draw(cells: &[Cell], lattice: &Lattice, limits: &Limits) -> Result<Vec<Strip>, CityError> {
    let mut strips = Vec::<Strip>::new();
    for cell in cells {
        let to = cell.map(|p| lattice.place(p));
        if !matches!(strips.last(), Some(strip) if strip.holds(&to)?) {
            crate::limits::check(strips.len() + 1, limits.max_objects, "height-grid seam objects")?;
            let strip = Strip::at(to[0]);
            if !strip.holds(&to)? {
                return Err(CityError::Invalid("f32 coordinate quantization distorted seam triangle".into()));
            }
            strips.push(strip);
        }
        if let Some(strip) = strips.last_mut() {
            for [i, j, k] in [[0, 2, 1], [2, 3, 1]] {
                strip.push([cell[i], cell[j], cell[k]], [to[i], to[j], to[k]])?;
            }
        }
    }
    Ok(strips)
}
