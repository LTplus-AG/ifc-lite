// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Qualified same-lattice seam bridge between two adjacent height grids.
//! Bridges ONLY exact border edges where both grids share the same CRS,
//! vertical datum, source kind, sampling convention and compatible spacing,
//! and where every corner sample is valid. Nodata holes and incompatible
//! datums or resolutions are NEVER bridged or interpolated.

use crate::height_grid::{feature_origin, HeightGrid};
use crate::limits::Budget;
use crate::quantize::{emitted, localize_upward, upward};
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, CityModel, Limits};
use ifc_lite_geometry::math::v3::{dot, V3};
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

/// One border sample with the nearest valid sample behind it in its own grid.
#[derive(Clone, Copy)]
struct BorderSample {
    valid: bool,
    at: V3,
    inner: Option<V3>,
}

/// `line(i)` walks the grid inward from border sample `i`.
fn border<L: Iterator<Item = usize>>(grid: &HeightGrid, count: usize, line: impl Fn(usize) -> L) -> Vec<BorderSample> {
    (0..count)
        .filter_map(|i| {
            let mut inward = line(i);
            let edge = inward.next()?;
            Some(BorderSample {
                valid: grid.valid[edge],
                at: grid.positions[edge],
                inner: inward.find(|&k| grid.valid[k]).map(|k| grid.positions[k]),
            })
        })
        .collect()
}

/// The winding sign of each triangle that a continuous lattice would have along
/// one border cell. If all agree, the two seam triangles do not overlap each
/// other, and neither grid already lies on the side of its border that the
/// seam fills. Reversed or overlapping borders disagree.
fn continues_lattice(a: [BorderSample; 2], b: [BorderSample; 2], up: bool) -> bool {
    let agrees = |v: f64| if up { v > 0.0 } else { v < 0.0 };
    agrees(turn(a[0].at, b[0].at, a[1].at))
        && agrees(turn(b[0].at, b[1].at, a[1].at))
        && a.iter().filter_map(|s| s.inner).all(|inner| agrees(turn(inner, a[0].at, a[1].at)))
        && b.iter().filter_map(|s| s.inner).all(|inner| agrees(turn(inner, b[1].at, b[0].at)))
}

/// Planar cross product of `pq` and `pr`: positive when `p, q, r` turn left.
fn turn(p: V3, q: V3, r: V3) -> f64 {
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
}

/// Both borders step along the seam by the same vector, within 1 %. Grids of
/// different resolution do not, even where their ends happen to be close.
fn same_step(a: [BorderSample; 2], b: [BorderSample; 2]) -> bool {
    let step = |[from, to]: [BorderSample; 2]| [to.at[0] - from.at[0], to.at[1] - from.at[1]];
    let (a, b) = (step(a), step(b));
    let longest = a[0].hypot(a[1]).max(b[0].hypot(b[1]));
    (a[0] - b[0]).hypot(a[1] - b[1]) <= longest * 1e-2
}

fn validate_seam_grid(grid: &HeightGrid, limits: &Limits) -> Result<usize, CityError> {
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
    Ok(count)
}

/// Build a thin TINRelief strip bridging ONLY compatible, valid shared border edges.
/// Returns `Ok(None)` when the two lattices are incompatible, which includes borders
/// that differ in spacing, run in opposite directions or overlap (caller retains open gap).
pub fn build_height_grid_seam(input: &SeamBridgeInput, limits: &Limits) -> Result<Option<CityModel>, CityError> {
    if !input.max_spacing_m.is_finite() || input.max_spacing_m <= 0.0 || input.max_spacing_m > 10_000.0 {
        return Err(CityError::Invalid("invalid seam max_spacing_m".into()));
    }
    let samples = validate_seam_grid(&input.grid_a, limits)?
        .saturating_add(validate_seam_grid(&input.grid_b, limits)?);
    let source_bytes = samples.saturating_mul(size_of::<V3>() + size_of::<bool>());
    crate::limits::check(source_bytes, limits.max_bytes, "height-grid seam source bytes")?;
    crate::limits::check(1, limits.max_objects, "height-grid seam objects")?;
    // Each border line may be walked to its far end to find a valid neighbour.
    let mut budget = Budget::new(limits);
    budget.references(samples)?;
    if input.key_a != input.key_b {
        return Ok(None);
    }
    let (a, b) = (&input.grid_a, &input.grid_b);
    let (edge_a, edge_b) = match input.side {
        SeamSide::EastWest => {
            if a.height != b.height || a.height < 2 || a.width < 2 || b.width < 2 {
                return Ok(None);
            }
            (
                border(a, a.height, |r| (r * a.width..(r + 1) * a.width).rev()),
                border(b, b.height, |r| r * b.width..(r + 1) * b.width),
            )
        }
        SeamSide::NorthSouth => {
            if a.width != b.width || a.width < 2 || a.height < 2 || b.height < 2 {
                return Ok(None);
            }
            (
                border(a, a.width, |c| (0..a.height).rev().map(move |r| r * a.width + c)),
                border(b, b.width, |c| (0..b.height).map(move |r| r * b.width + c)),
            )
        }
    };
    let n = edge_a.len();
    // The two grids round to f32 around their own origins. The strip has to meet
    // the vertices they draw, not the source samples behind them.
    let drawn = |sample: V3, origin: Option<V3>| origin.map_or(Ok(sample), |frame| emitted(sample, frame));
    let (origin_a, origin_b) = (feature_origin(a), feature_origin(b));
    let mut origin: Option<[f64; 3]> = None;
    // Every cell must wind the same way, or the strip folds back on itself.
    let mut winding: Option<bool> = None;
    let mut positions = Vec::<f32>::new();
    let mut normals = Vec::<f32>::new();
    let mut indices = Vec::<u32>::new();
    let mut skipped_nodata = 0usize;

    for i in 0..(n - 1) {
        let cell_a = [edge_a[i], edge_a[i + 1]];
        let cell_b = [edge_b[i], edge_b[i + 1]];
        let ([pa0, pa1], [pb0, pb1]) = (cell_a.map(|s| s.at), cell_b.map(|s| s.at));
        if !cell_a.iter().chain(&cell_b).all(|s| s.valid) {
            skipped_nodata += 1;
            continue;
        }
        let d0 = (pa0[0] - pb0[0]).hypot(pa0[1] - pb0[1]);
        let d1 = (pa1[0] - pb1[0]).hypot(pa1[1] - pb1[1]);
        if d0 > input.max_spacing_m || d1 > input.max_spacing_m || d0 < 1e-6 || d1 < 1e-6 {
            return Ok(None);
        }
        // Borders that share a line leave no cell to fill: a zero turn never agrees.
        let up = *winding.get_or_insert(turn(pa0, pb0, pa1) > 0.0);
        if !same_step(cell_a, cell_b) || !continues_lattice(cell_a, cell_b, up) {
            return Ok(None);
        }
        let (pa0, pa1) = (drawn(pa0, origin_a)?, drawn(pa1, origin_a)?);
        let (pb0, pb1) = (drawn(pb0, origin_b)?, drawn(pb1, origin_b)?);
        let orig = *origin.get_or_insert(pa0);
        for tri_pts in [[pa0, pb0, pa1], [pb0, pb1, pa1]] {
            let (order, normal, _) = upward(tri_pts, "seam triangle")?;
            let length = dot(normal, normal).sqrt();
            let unit = normal.map(|v| (v / length) as f32);
            let quantized = localize_upward(order.map(|k| tri_pts[k]), orig, normal, "seam triangle")?;
            let next_verts = positions.len() / 3 + 3;
            crate::limits::check(next_verts, limits.max_vertices, "seam bridge vertices")?;
            crate::limits::check(next_verts, limits.max_output_vertices, "seam bridge output vertices")?;
            crate::limits::check(next_verts, u32::MAX as usize, "seam bridge u32 vertices")?;
            crate::limits::check(indices.len() + 3, limits.max_output_indices, "seam bridge output indices")?;
            crate::limits::check(indices.len() / 3 + 1, limits.max_surfaces, "seam bridge triangles")?;
            let base = (positions.len() / 3) as u32;
            for local in quantized {
                positions.extend_from_slice(&local);
                normals.extend_from_slice(&unit);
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
        }],
    };
    let metadata = Value::Object(serde_json::Map::from_iter([
            ("format".into(), json!("HeightGridSeam")),
            ("referenceSystem".into(), json!(input.key_a.crs)),
            ("seamPolicy".into(), json!("qualified-same-lattice-border-bridge")),
            ("skippedNodataCells".into(), json!(skipped_nodata)),
        ]));
    budget.metadata(&metadata)?;
    Ok(Some(CityModel {
        version: "1.0".into(),
        metadata,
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
                "heightOperation": "none; border samples as the two grids draw them"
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
