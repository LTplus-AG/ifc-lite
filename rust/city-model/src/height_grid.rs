// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded, source-coordinate terrain topology. Raster decoding, pixel-center
//! placement, CRS/vertical operations, resampling and border halos belong to the
//! caller; this primitive never invents a height or fills a no-data sample.
use crate::limits::{check, Budget};
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, CityModel, Diagnostic, Limits};
use nalgebra::Vector3;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Error, Write};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeightGrid {
    pub width: usize,
    pub height: usize,
    /// Row-major source XYZ in projected metres, including finite masked slots.
    pub positions: Vec<[f64; 3]>,
    /// One bit of source validity per position; false never enters a triangle.
    pub valid: Vec<bool>,
    /// Original source/CRS/height provenance, retained verbatim in CityModel.
    pub metadata: Value,
}

fn invalid(message: &str) -> CityError {
    CityError::Invalid(message.into())
}
fn product(a: usize, b: usize) -> Result<usize, CityError> {
    a.checked_mul(b)
        .ok_or_else(|| CityError::Limit("height-grid dimension/byte overflow".into()))
}
fn add(a: usize, b: usize) -> Result<usize, CityError> {
    a.checked_add(b)
        .ok_or_else(|| CityError::Limit("height-grid byte overflow".into()))
}

struct MetadataCounter {
    bytes: usize,
    max: usize,
}
impl Write for MetadataCounter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > self.max.saturating_sub(self.bytes) {
            return Err(Error::other("height-grid metadata byte limit"));
        }
        self.bytes += bytes.len();
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
fn metadata_bytes(value: &Value, limits: &Limits) -> Result<usize, CityError> {
    let mut stack = vec![(value, 0usize)];
    let mut values = 0usize;
    while let Some((value, depth)) = stack.pop() {
        values = add(values, 1)?;
        check(values, limits.max_values, "height-grid metadata values")?;
        check(
            depth,
            limits.max_nesting.min(100),
            "height-grid metadata nesting",
        )?;
        match value {
            Value::Array(a) => {
                check(
                    add(add(values, stack.len())?, a.len())?,
                    limits.max_values,
                    "height-grid metadata values",
                )?;
                stack.extend(a.iter().map(|v| (v, depth + 1)));
            }
            Value::Object(o) => {
                check(
                    add(add(values, stack.len())?, o.len())?,
                    limits.max_values,
                    "height-grid metadata values",
                )?;
                stack.extend(o.values().map(|v| (v, depth + 1)));
            }
            _ => {}
        }
    }
    let mut counter = MetadataCounter {
        bytes: 0,
        max: limits.max_output_metadata_bytes.min(limits.max_bytes),
    };
    serde_json::to_writer(&mut counter, value)
        .map_err(|_| CityError::Limit("height-grid metadata bytes".into()))?;
    Ok(counter.bytes)
}

/// Retain the usual b--c diagonal when it can emit a triangle. If exactly
/// one b--c endpoint is missing, the opposite diagonal can still emit the
/// triangle formed by the other three original samples. Winding is resolved
/// from source coordinates independently of the chosen diagonal.
fn triangles(grid: &HeightGrid) -> impl Iterator<Item = [usize; 3]> + '_ {
    (0..grid.height - 1).flat_map(move |row| {
        (0..grid.width - 1).flat_map(move |col| {
            let a = row * grid.width + col;
            let b = a + 1;
            let c = a + grid.width;
            let d = c + 1;
            if grid.valid[a] && grid.valid[d] && grid.valid[b] != grid.valid[c] {
                [[a, b, d], [a, d, c]]
            } else {
                [[a, b, c], [b, d, c]]
            }
        })
    })
}
fn oriented(
    grid: &HeightGrid,
    mut triangle: [usize; 3],
) -> Result<([usize; 3], Vector3<f64>), CityError> {
    let [a, b, c] = triangle.map(|i| Vector3::from(grid.positions[i]));
    let mut normal = (b - a).cross(&(c - a));
    if normal.iter().any(|v| !v.is_finite()) || normal.z == 0.0 {
        return Err(invalid(
            "height-grid triangle has nonfinite/zero projected area",
        ));
    }
    if normal.z < 0.0 {
        triangle.swap(1, 2);
        normal = -normal;
    }
    Ok((triangle, normal))
}

fn validate(grid: &HeightGrid, limits: &Limits) -> Result<(usize, usize), CityError> {
    if grid.width < 2 || grid.height < 2 {
        return Err(invalid(
            "height grid requires at least two rows and columns",
        ));
    }
    let count = product(grid.width, grid.height)?;
    check(count, limits.max_vertices, "height-grid source vertices")?;
    check(count, u32::MAX as usize, "height-grid u32 vertices")?;
    if grid.positions.len() != count || grid.valid.len() != count {
        return Err(invalid(
            "height-grid dimensions do not match positions/validity",
        ));
    }
    let attempts = product(product(grid.width - 1, grid.height - 1)?, 2)?;
    check(attempts, limits.max_references, "height-grid triangle work")?;
    if grid.positions.iter().flatten().any(|v| !v.is_finite()) {
        return Err(invalid(
            "height-grid coordinates must be finite, including masked positions",
        ));
    }
    let source_bytes = add(
        product(grid.positions.capacity(), std::mem::size_of::<[f64; 3]>())?,
        grid.valid.capacity(),
    )?;
    let metadata = metadata_bytes(&grid.metadata, limits)?;
    check(
        add(source_bytes, metadata)?,
        limits.max_bytes,
        "height-grid source bytes",
    )?;
    check(1, limits.max_objects, "height-grid objects")?;
    Ok((count, add(source_bytes, metadata)?))
}

/// Bounded JSON admission for native/wasm callers, before owned serde allocation.
pub fn parse_height_grid(bytes: &[u8], limits: &Limits) -> Result<CityModel, CityError> {
    crate::limits::preflight(bytes, limits)?;
    let grid: HeightGrid =
        serde_json::from_slice(bytes).map_err(|error| CityError::Invalid(error.to_string()))?;
    build_height_grid(&grid, limits)
}

/// Builds one polygonal TINRelief from already positioned height samples.
/// `max_bytes` bounds known source, output and scratch buffers together (plus
/// serialized metadata), not the caller's entire runtime/allocator heap.
pub fn build_height_grid(grid: &HeightGrid, limits: &Limits) -> Result<CityModel, CityError> {
    let (count, source_bytes) = validate(grid, limits)?;
    check(
        add(source_bytes, product(count, 4)?)?,
        limits.max_bytes,
        "height-grid index-map bytes",
    )?;
    let mut mapping = vec![u32::MAX; count];
    let mut triangle_count = 0usize;
    for triangle in triangles(grid) {
        if !triangle.iter().all(|&i| grid.valid[i]) {
            continue;
        }
        let (triangle, _) = oriented(grid, triangle)?;
        triangle_count = add(triangle_count, 1)?;
        check(triangle_count, limits.max_surfaces, "height-grid triangles")?;
        check(
            product(triangle_count, 3)?,
            limits.max_output_indices,
            "height-grid output indices",
        )?;
        for i in triangle {
            mapping[i] = 0;
        }
    }
    let vertices = mapping.iter().filter(|&&i| i != u32::MAX).count();
    let mut budget = Budget::new(limits);
    budget.output(vertices, product(triangle_count, 3)?)?;
    // index map + f32 position/normal/uv + f64 area-weighted normal accumulation.
    let buffers = add(
        product(count, 4)?,
        add(product(vertices, 56)?, product(triangle_count, 12)?)?,
    )?;
    check(
        add(source_bytes, buffers)?,
        limits.max_bytes,
        "height-grid aggregate buffer bytes",
    )?;
    let origin = mapping
        .iter()
        .position(|&i| i != u32::MAX)
        .map(|i| grid.positions[i])
        .unwrap_or([0.0; 3]);
    let mut mesh = CityMesh {
        positions: Vec::with_capacity(vertices * 3),
        normals: Vec::with_capacity(vertices * 3),
        uvs: Vec::with_capacity(vertices * 2),
        indices: Vec::with_capacity(triangle_count * 3),
        parts: Vec::new(),
    };
    let u_denom = (grid.width - 1) as f64;
    let v_denom = (grid.height - 1) as f64;
    for (i, target) in mapping.iter_mut().enumerate() {
        if *target == u32::MAX {
            continue;
        }
        *target = (mesh.positions.len() / 3) as u32;
        for (coordinate, offset) in grid.positions[i].iter().zip(origin) {
            let local = (*coordinate - offset) as f32;
            if !local.is_finite() {
                return Err(invalid("height-grid local coordinate span exceeds f32"));
            }
            mesh.positions.push(local);
        }
        let col = i % grid.width;
        let row = i / grid.width;
        mesh.uvs.push((col as f64 / u_denom) as f32);
        mesh.uvs.push((row as f64 / v_denom) as f32);
    }
    let mut normals = vec![Vector3::<f64>::zeros(); vertices];
    for triangle in triangles(grid) {
        if !triangle.iter().all(|&i| grid.valid[i]) {
            continue;
        }
        let (triangle, normal) = oriented(grid, triangle)?;
        for i in triangle {
            let index = mapping[i];
            mesh.indices.push(index);
            normals[index as usize] += normal;
        }
    }
    for normal in normals {
        let length = normal.norm();
        if !length.is_finite() || length == 0.0 {
            return Err(invalid("height-grid normal accumulation overflow"));
        }
        mesh.normals
            .extend((normal / length).iter().map(|v| *v as f32));
    }
    if !mesh.indices.is_empty() {
        mesh.parts.push(CityMeshPart {
            name: "ground".into(),
            first_index: 0,
            index_count: mesh.indices.len(),
            geometry_index: 0,
            surface_index: 0,
            boundary_path: Vec::new(),
            lod: None,
            semantic: Some(json!({"type":"GroundSurface"})),
            display_tessellation: None,
        });
    }
    let missing = grid.valid.iter().filter(|&&v| !v).count();
    let diagnostics = if missing > 0 {
        vec![Diagnostic{code:"no_data".into(),object_id:Some("height-grid".into()),message:format!("{missing} source samples are no-data; triangles touching them were omitted without filling")}]
    } else {
        Vec::new()
    };
    Ok(CityModel {
        version: "1.0".into(),
        metadata: grid.metadata.clone(),
        complete: missing == 0,
        diagnostics,
        features: vec![CityFeature {
            id: "height-grid".into(),
            object_type: "TINRelief".into(),
            parents: Vec::new(),
            children: Vec::new(),
            attributes: json!({"width":grid.width,"height":grid.height,"noDataSamples":missing,"heightOperation":"none; original source heights"}),
            origin,
            mesh,
        }],
    })
}
