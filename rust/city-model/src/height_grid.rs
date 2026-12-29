// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded, source-coordinate terrain topology. Raster decoding, pixel-center
//! placement, CRS/vertical operations, resampling and border halos belong to the
//! caller; this primitive never invents a height or fills a no-data sample.
use crate::limits::{check, Budget};
use crate::plan_check::{first_overlap, steps_forward, P2};
use crate::quantize::{localize, localize_upward, too_large, upward};
use crate::{CityError, CityFeature, CityMesh, CityMeshPart, CityModel, Diagnostic, Limits};
use ifc_lite_geometry::math::v3::{dot, sub, V3};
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

/// The corners `a, b, c, d` of every lattice cell, row by row.
fn cells([width, height]: [usize; 2]) -> impl Iterator<Item = [usize; 4]> {
    (0..height - 1).flat_map(move |row| {
        (0..width - 1).map(move |col| {
            let a = row * width + col;
            [a, a + 1, a + width, a + width + 1]
        })
    })
}

/// Whether exactly one end of the usual b--c diagonal is missing, so that only
/// the a--d diagonal can draw the other three original samples.
fn crossed([a, b, c, d]: [usize; 4], valid: &impl Fn(usize) -> bool) -> bool {
    valid(a) && valid(d) && valid(b) != valid(c)
}

/// The triangles that have three valid samples. Winding is resolved from source
/// coordinates independently of the chosen diagonal. All normals face source +Z.
fn triangles(size: [usize; 2], valid: impl Fn(usize) -> bool) -> impl Iterator<Item = [usize; 3]> {
    cells(size).flat_map(move |cell| {
        let [a, b, c, d] = cell;
        let pair = if crossed(cell, &valid) { [[a, b, d], [a, d, c]] } else { [[a, b, c], [b, d, c]] };
        pair.map(|t| t.iter().all(|&i| valid(i)).then_some(t))
    })
    .flatten()
}

/// Whether a triangle on either diagonal stays inside its own cell.
fn is_convex([a, b, c, d]: [P2; 4]) -> bool {
    let turns = [[a, b, c], [b, d, c], [a, b, d], [a, d, c]]
        .map(|[p, q, r]| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    turns.iter().all(|&t| t > 0.0) || turns.iter().all(|&t| t < 0.0)
}

/// The feature origin: the first sample that any complete triangle uses. None
/// when there is no such triangle, so nothing is emitted.
pub(crate) fn feature_origin(grid: &HeightGrid) -> Option<V3> {
    triangles([grid.width, grid.height], |i| grid.valid[i])
        .next()
        .and_then(|t| t.into_iter().min())
        .map(|i| grid.positions[i])
}
fn oriented(grid: &HeightGrid, triangle: [usize; 3]) -> Result<([usize; 3], V3, bool), CityError> {
    let (order, normal, already_up) = upward(
        triangle.map(|i| grid.positions[i]),
        "height-grid triangle",
    )?;
    Ok((order.map(|k| triangle[k]), normal, already_up))
}

/// Whether a lattice covers no ground twice, read from the vertices it draws.
/// `at` and `valid` address it row by row.
pub(crate) fn covers_once(
    size: [usize; 2],
    at: impl Fn(usize) -> V3,
    valid: impl Fn(usize) -> bool,
    max_bytes: usize,
) -> Result<bool, CityError> {
    let plan = |i: usize| [at(i)[0], at(i)[1]];
    // `steps_forward` speaks for the b--c diagonal. A crossed cell is as good
    // where its triangle cannot leave the cell.
    if steps_forward(size[0], size[1], plan)
        && cells(size).all(|cell| !crossed(cell, &valid) || is_convex(cell.map(plan)))
    {
        return Ok(true);
    }
    let visible = || triangles(size, &valid);
    let count = visible().count();
    let spare = max_bytes
        .checked_sub(product(count, size_of::<[usize; 3]>())?)
        .ok_or_else(|| CityError::Limit("height-grid triangle scratch bytes".into()))?;
    let mut drawn = Vec::with_capacity(count);
    drawn.extend(visible());
    let overlap = first_overlap(drawn.len(), |t| drawn[t].map(plan), 0.0, spare).map_err(too_large)?;
    Ok(overlap.is_none())
}

/// #14197: refuse during sizing, before allocating or filling the triangle list.
#[test]
fn skew_grid_reserves_triangle_scratch_before_collection() {
    let points = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [100., 1., 0.]];
    let visits = std::cell::Cell::new(0);
    let valid = |_| {
        visits.set(visits.get() + 1);
        true
    };
    let result = covers_once([2, 2], |i| points[i], valid, 0);
    assert!(matches!(result, Err(CityError::Limit(reason)) if reason.contains("triangle scratch")));
    assert_eq!(visits.get(), 10);
    assert!(covers_once([2, 2], |i| points[i], |_| true, 1024).unwrap());
}

/// Beside a missing sample the other diagonal draws the cell. Where the cell is bent inwards that
/// triangle lies on its neighbours, although the lattice steps forward. `build_height_grid` already
/// refuses this grid for its winding, so only this test shows that `covers_once` sees it too.
#[test]
fn other_diagonal_of_a_bent_cell_covers_its_neighbours() {
    let at = |i: usize| if i == 4 { [0.4, 1.6, 0.0] } else { [(i % 3) as f64, (i / 3) as f64, 0.0] };
    assert!(covers_once([3, 3], at, |_| true, 1 << 20).unwrap());
    assert!(!covers_once([3, 3], at, |i| i != 6, 1 << 20).unwrap());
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
    let size = [grid.width, grid.height];
    check(
        add(source_bytes, product(count, 4)?)?,
        limits.max_bytes,
        "height-grid index-map bytes",
    )?;
    let mut mapping = vec![u32::MAX; count];
    let mut triangle_count = 0usize;
    let mut winding = None;
    for triangle in triangles(size, |i| grid.valid[i]) {
        let (triangle, _, turn) = oriented(grid, triangle)?;
        // One lattice turns one way. Where it does not, rows or columns run back
        // over themselves and cells would lie on top of each other.
        if *winding.get_or_insert(turn) != turn {
            return Err(invalid("height grid folds back over itself"));
        }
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
    let origin = feature_origin(grid).unwrap_or([0.0; 3]);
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
        mesh.positions.extend(localize(grid.positions[i], origin)?.0);
        let col = i % grid.width;
        let row = i / grid.width;
        mesh.uvs.push((col as f64 / u_denom) as f32);
        mesh.uvs.push((row as f64 / v_denom) as f32);
    }
    let mut normals = vec![[0.0f64; 3]; vertices];
    for triangle in triangles(size, |i| grid.valid[i]) {
        let (triangle, normal, _) = oriented(grid, triangle)?;
        let points = triangle.map(|i| grid.positions[i]);
        localize_upward(points, origin, normal, "height-grid triangle")?;
        for index in triangle.map(|i| mapping[i]) {
            mesh.indices.push(index);
            for (sum, v) in normals[index as usize].iter_mut().zip(normal) {
                *sum += v;
            }
        }
    }
    let drawn = |i: usize| match mapping[i] {
        u32::MAX => sub(grid.positions[i], origin),
        k => std::array::from_fn(|axis| f64::from(mesh.positions[k as usize * 3 + axis])),
    };
    let spare = limits.max_bytes - source_bytes - buffers;
    if !covers_once(size, drawn, |i| grid.valid[i], spare)? {
        return Err(invalid("height grid folds back over itself"));
    }
    for normal in normals {
        let length = dot(normal, normal).sqrt();
        if !length.is_finite() || length == 0.0 {
            return Err(invalid("height-grid normal accumulation overflow"));
        }
        mesh.normals.extend(normal.map(|v| (v / length) as f32));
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
        });
    }
    let missing = grid.valid.iter().filter(|&&v| !v).count();
    let diagnostics = if missing > 0 {
        vec![Diagnostic{code:"no_data".into(),object_id:Some("height-grid".into()),message:format!("{missing} source samples are no-data; triangles touching them were omitted without filling")}]
    } else {
        Vec::new()
    };
    let id = "height-grid";
    let attributes = json!({"width":grid.width,"height":grid.height,"noDataSamples":missing,"heightOperation":"none; original source heights"});
    budget.metadata(&grid.metadata)?;
    budget.text(diagnostics.iter().map(|d| d.code.len() + id.len() + d.message.len()).sum::<usize>())?;
    let feature = CityFeature {
        id: id.into(),
        object_type: "TINRelief".into(),
        parents: Vec::new(),
        children: Vec::new(),
        attributes,
        origin,
        mesh,
    };
    budget.feature(&feature)?;
    Ok(CityModel {
        version: "1.0".into(),
        metadata: grid.metadata.clone(),
        complete: missing == 0,
        diagnostics,
        features: vec![feature],
    })
}
