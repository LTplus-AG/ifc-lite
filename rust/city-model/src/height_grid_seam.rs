// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Qualified same-lattice seam bridge between two adjacent height grids.
//! Bridges ONLY exact border edges where both grids share the same CRS,
//! vertical datum, source kind, sampling convention and compatible spacing,
//! and where every corner sample is valid. Nodata holes and incompatible
//! datums or resolutions are NEVER bridged or interpolated.

use crate::height_grid::HeightGrid;
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, CityModel, Limits};
use nalgebra::Vector3;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GridLatticeKey {
    pub crs: String,
    pub vertical_crs: String,
    pub source_kind: String,
    pub sampling: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SeamSide {
    /// Grid A is west of Grid B: A's eastmost column connects to B's westmost column.
    EastWest,
    /// Grid A is north of Grid B: A's southmost row connects to B's northmost row.
    NorthSouth,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SeamBridgeInput {
    pub side: SeamSide,
    pub key_a: GridLatticeKey,
    pub key_b: GridLatticeKey,
    /// Maximum allowed planar gap between paired pixel centres (in metres).
    pub max_spacing_m: f64,
    pub grid_a: HeightGrid,
    pub grid_b: HeightGrid,
}

fn orient(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Result<([usize; 3], Vector3<f64>), CityError> {
    let va = Vector3::from(a);
    let vb = Vector3::from(b);
    let vc = Vector3::from(c);
    let n = (vb - va).cross(&(vc - va));
    if n.iter().any(|v| !v.is_finite()) || n.z == 0.0 {
        return Err(CityError::Invalid("seam triangle has nonfinite/zero projected area".into()));
    }
    if n.z < 0.0 { Ok(([0, 2, 1], -n)) } else { Ok(([0, 1, 2], n)) }
}

fn validate_quantized_seam_triangle(
    tri_pts: [[f64; 3]; 3],
    order: [usize; 3],
    orig: [f64; 3],
    f64_normal: Vector3<f64>,
) -> Result<[[f32; 3]; 3], CityError> {
    let mut quantized = [[0.0f32; 3]; 3];
    for (slot, &k) in order.iter().enumerate() {
        let p = tri_pts[k];
        let local = [
            (p[0] - orig[0]) as f32,
            (p[1] - orig[1]) as f32,
            (p[2] - orig[2]) as f32,
        ];
        if local.iter().any(|v| !v.is_finite()) {
            return Err(CityError::Invalid("seam coordinates exceed f32 range".into()));
        }
        quantized[slot] = local;
    }
    let qa = Vector3::from(quantized[0].map(f64::from));
    let qb = Vector3::from(quantized[1].map(f64::from));
    let qc = Vector3::from(quantized[2].map(f64::from));
    let q_normal = (qb - qa).cross(&(qc - qa));
    if !q_normal.iter().all(|v| v.is_finite())
        || q_normal.z <= 0.0
        || q_normal.dot(&f64_normal) <= 0.0
    {
        return Err(CityError::Invalid(
            "f32 coordinate quantization collapsed or inverted seam triangle".into(),
        ));
    }
    let expected_xy = f64_normal.z.abs();
    let actual_xy = q_normal.z.abs();
    if expected_xy <= 0.0
        || !actual_xy.is_finite()
        || (actual_xy - expected_xy).abs() > expected_xy * 1e-4
    {
        return Err(CityError::Invalid(
            "f32 coordinate quantization distorted seam triangle area".into(),
        ));
    }
    Ok(quantized)
}

fn validate_seam_grid(grid: &HeightGrid, limits: &Limits) -> Result<(), CityError> {
    let count = grid
        .width
        .checked_mul(grid.height)
        .ok_or_else(|| CityError::Limit("height-grid seam dimension overflow".into()))?;
    crate::limits::check(count, limits.max_vertices, "height-grid seam source vertices")?;
    crate::limits::check(count, u32::MAX as usize, "height-grid seam u32 vertices")?;
    if grid.positions.len() != count || grid.valid.len() != count {
        return Err(CityError::Invalid(
            "height-grid seam dimensions do not match positions/validity".into(),
        ));
    }
    if grid.positions.iter().flatten().any(|v| !v.is_finite()) {
        return Err(CityError::Invalid(
            "height-grid seam coordinates must be finite".into(),
        ));
    }
    Ok(())
}

/// Build a thin TINRelief strip bridging ONLY compatible, valid shared border edges.
/// Returns `Ok(None)` when the two lattices are incompatible (caller retains open gap).
pub fn build_height_grid_seam(input: &SeamBridgeInput, limits: &Limits) -> Result<Option<CityModel>, CityError> {
    if !input.max_spacing_m.is_finite() || input.max_spacing_m <= 0.0 || input.max_spacing_m > 10_000.0 {
        return Err(CityError::Invalid("invalid seam max_spacing_m".into()));
    }
    validate_seam_grid(&input.grid_a, limits)?;
    validate_seam_grid(&input.grid_b, limits)?;
    if input.key_a != input.key_b {
        return Ok(None);
    }
    let (a, b) = (&input.grid_a, &input.grid_b);
    type SeamEdge = Vec<(bool, [f64; 3])>;
    let (edge_a, edge_b): (SeamEdge, SeamEdge) = match input.side {
        SeamSide::EastWest => {
            if a.height != b.height || a.height < 2 || a.width < 2 || b.width < 2 {
                return Ok(None);
            }
            let ea = (0..a.height).map(|r| { let i = r * a.width + (a.width - 1); (a.valid[i], a.positions[i]) }).collect();
            let eb = (0..b.height).map(|r| { let i = r * b.width; (b.valid[i], b.positions[i]) }).collect();
            (ea, eb)
        }
        SeamSide::NorthSouth => {
            if a.width != b.width || a.width < 2 || a.height < 2 || b.height < 2 {
                return Ok(None);
            }
            let ea = (0..a.width).map(|c| { let i = (a.height - 1) * a.width + c; (a.valid[i], a.positions[i]) }).collect();
            let eb = (0..b.width).map(|c| { (b.valid[c], b.positions[c]) }).collect();
            (ea, eb)
        }
    };
    let n = edge_a.len();
    let mut origin: Option<[f64; 3]> = None;
    let mut positions = Vec::<f32>::new();
    let mut normals = Vec::<f32>::new();
    let mut indices = Vec::<u32>::new();
    let mut skipped_nodata = 0usize;

    for i in 0..(n - 1) {
        let (va0, pa0) = edge_a[i];
        let (va1, pa1) = edge_a[i + 1];
        let (vb0, pb0) = edge_b[i];
        let (vb1, pb1) = edge_b[i + 1];
        if !(va0 && va1 && vb0 && vb1) {
            skipped_nodata += 1;
            continue;
        }
        let d0 = (pa0[0] - pb0[0]).hypot(pa0[1] - pb0[1]);
        let d1 = (pa1[0] - pb1[0]).hypot(pa1[1] - pb1[1]);
        if d0 > input.max_spacing_m || d1 > input.max_spacing_m || d0 < 1e-6 || d1 < 1e-6 {
            return Ok(None);
        }
        let orig = *origin.get_or_insert(pa0);
        for tri_pts in [[pa0, pb0, pa1], [pb0, pb1, pa1]] {
            let (order, normal) = orient(tri_pts[0], tri_pts[1], tri_pts[2])?;
            let unit = normal / normal.norm();
            let quantized = validate_quantized_seam_triangle(tri_pts, order, orig, normal)?;
            let next_verts = positions.len() / 3 + 3;
            crate::limits::check(next_verts, limits.max_vertices, "seam bridge vertices")?;
            crate::limits::check(next_verts, limits.max_output_vertices, "seam bridge output vertices")?;
            crate::limits::check(next_verts, u32::MAX as usize, "seam bridge u32 vertices")?;
            crate::limits::check(indices.len() + 3, limits.max_output_indices, "seam bridge output indices")?;
            crate::limits::check(indices.len() / 3 + 1, limits.max_surfaces, "seam bridge triangles")?;
            let base = (positions.len() / 3) as u32;
            for local in quantized {
                positions.extend_from_slice(&local);
                normals.extend_from_slice(&[unit.x as f32, unit.y as f32, unit.z as f32]);
            }
            indices.extend_from_slice(&[base, base + 1, base + 2]);
        }
    }
    if indices.is_empty() {
        return Ok(None);
    }
    let mesh = CityMesh {
        positions,
        normals,
        uvs: Vec::new(),
        indices: indices.clone(),
        parts: vec![CityMeshPart {
            name: "seam".into(),
            first_index: 0,
            index_count: indices.len(),
            geometry_index: 0,
            surface_index: 0,
            boundary_path: Vec::new(),
            lod: None,
            semantic: Some(json!({"type": "GroundSurface", "seam": true})),
            display_tessellation: None,
        }],
    };
    Ok(Some(CityModel {
        version: "1.0".into(),
        metadata: Value::Object(serde_json::Map::from_iter([
            ("format".into(), json!("HeightGridSeam")),
            ("referenceSystem".into(), json!(input.key_a.crs)),
            ("seamPolicy".into(), json!("qualified-same-lattice-border-bridge")),
            ("skippedNodataCells".into(), json!(skipped_nodata)),
        ])),
        complete: skipped_nodata == 0,
        diagnostics: Vec::new(),
        features: vec![CityFeature {
            id: "height-grid-seam".into(),
            object_type: "TINRelief".into(),
            parents: Vec::new(),
            children: Vec::new(),
            attributes: json!({
                "seamSide": input.side,
                "skippedNodataCells": skipped_nodata,
                "heightOperation": "none; original compatible border samples"
            }),
            origin: origin.unwrap_or([0.0; 3]),
            mesh,
        }],
    }))
}

pub fn parse_height_grid_seam(bytes: &[u8], limits: &Limits) -> Result<Option<CityModel>, CityError> {
    crate::limits::preflight(bytes, limits)?;
    let input: SeamBridgeInput =
        serde_json::from_slice(bytes).map_err(|error| CityError::Invalid(error.to_string()))?;
    build_height_grid_seam(&input, limits)
}
