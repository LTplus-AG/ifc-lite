// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::display::{check_boundary_edges, SourcePrecision};
use crate::limits::{check, Budget};
use crate::{CityError, CityMesh, DisplayTessellation};
use ifc_lite_geometry::Profile2D;
use nalgebra::Point2;
use serde_json::Value;

type Point = [f64; 3];

fn ring(
    value: &Value,
    vertices: &[Point],
    budget: &mut Budget<'_>,
) -> Result<Vec<Point>, CityError> {
    let values = value
        .as_array()
        .ok_or_else(|| CityError::Invalid("ring must be an array".into()))?;
    budget.references(values.len())?;
    let mut points = Vec::with_capacity(values.len());
    for index in values {
        let i = index
            .as_u64()
            .and_then(|i| usize::try_from(i).ok())
            .ok_or_else(|| {
                CityError::Invalid("vertex index must be a nonnegative integer".into())
            })?;
        points.push(
            *vertices
                .get(i)
                .ok_or_else(|| CityError::Invalid(format!("vertex index {i} out of range")))?,
        );
    }
    if points.len() > 1 && points.first() == points.last() {
        points.pop();
    }
    if points.len() < 3 {
        return Err(CityError::Invalid(
            "ring has fewer than three vertices".into(),
        ));
    }
    Ok(points)
}

fn normal(points: &[Point]) -> Result<Point, CityError> {
    let mut n = [0.0; 3];
    // Newell normal with translated inputs avoids large-coordinate cancellation.
    let origin = points[0];
    for i in 0..points.len() {
        let a = std::array::from_fn::<_, 3, _>(|k| points[i][k] - origin[k]);
        let b = std::array::from_fn::<_, 3, _>(|k| points[(i + 1) % points.len()][k] - origin[k]);
        n[0] += a[1] * b[2] - a[2] * b[1];
        n[1] += a[2] * b[0] - a[0] * b[2];
        n[2] += a[0] * b[1] - a[1] * b[0];
    }
    let length = n.iter().map(|x| x * x).sum::<f64>().sqrt();
    if !length.is_finite() || length <= 1e-15 {
        return Err(CityError::Invalid(
            "surface has no finite plane normal".into(),
        ));
    }
    Ok(n.map(|x| x / length))
}

fn surface_rings(
    surface: &Value,
    vertices: &[Point],
    budget: &mut Budget<'_>,
) -> Result<Vec<Vec<Point>>, CityError> {
    let values = surface
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or_else(|| CityError::Invalid("surface requires an exterior ring".into()))?;
    let count = values.iter().try_fold(0usize, |n, r| {
        let len = r
            .as_array()
            .ok_or_else(|| CityError::Invalid("invalid ring".into()))?
            .len();
        Ok::<_, CityError>(n.saturating_add(len))
    })?;
    check(
        count,
        budget.limits.max_polygon_vertices,
        "polygon vertices",
    )?;
    values
        .iter()
        .map(|r| ring(r, vertices, budget))
        .collect::<Result<Vec<_>, _>>()
}

#[allow(clippy::too_many_arguments)]
fn quantize_and_validate_triangles(
    points: &[Point],
    triangle_indices: &[usize],
    frame: Point,
    n: Point,
    axes: [usize; 2],
    axis: usize,
    expected_area: f64,
    base: u32,
    display_grid: Option<SourcePrecision>,
) -> Result<(Vec<f32>, Vec<u32>), CityError> {
    let mut local = Vec::with_capacity(points.len() * 3);
    for p in points {
        for k in 0..3 {
            let x = (p[k] - frame[k]) as f32;
            if !x.is_finite() {
                return Err(CityError::Invalid(
                    "feature span exceeds f32 coordinates".into(),
                ));
            }
            local.push(x);
        }
    }
    let dot = |v: Point| (0..3).map(|k| v[k] * n[k]).sum::<f64>();
    let f32_pt = |idx: usize| -> [f64; 3] {
        let o = idx * 3;
        [f64::from(local[o]), f64::from(local[o + 1]), f64::from(local[o + 2])]
    };
    let mut indices = Vec::with_capacity(triangle_indices.len());
    let mut actual_f32 = 0.0f64;
    for t in triangle_indices.chunks_exact(3) {
        let source = [points[t[0]], points[t[1]], points[t[2]]];
        let cross = triangle_cross(source);
        let facing = dot(cross);
        if let Some(grid) = display_grid {
            let emitted = [f32_pt(t[0]), f32_pt(t[1]), f32_pt(t[2])];
            let emitted_cross = triangle_cross(emitted);
            // Tessellation is in the dominant projection. A triangle flipping
            // relative to that projection would break the mesh winding.
            let winding = grid.projected_winding(source, axes).unwrap_or(0) as f64;
            if facing * winding * n[axis] <= 0.0
                || winding * cross[axis] <= 0.0
                || facing * dot(emitted_cross) <= 0.0
                || winding * emitted_cross[axis] <= 0.0
            {
                return Err(CityError::Invalid(format!(
                    "{} tessellation has a degenerate or flipped triangle",
                    grid.label
                )));
            }
        }
        let ordered = if facing >= 0.0 {
            [t[0], t[1], t[2]]
        } else {
            [t[0], t[2], t[1]]
        };
        let (pa, pb, pc) = (f32_pt(ordered[0]), f32_pt(ordered[1]), f32_pt(ordered[2]));
        let fcross = triangle_cross([pa, pb, pc]);
        let fdot = dot(fcross);
        if !fdot.is_finite() || fdot <= 0.0 {
            return Err(CityError::Invalid(
                "f32 coordinate quantization collapsed or inverted tessellated triangle".into(),
            ));
        }
        actual_f32 += ((pb[axes[0]] - pa[axes[0]]) * (pc[axes[1]] - pa[axes[1]])
            - (pb[axes[1]] - pa[axes[1]]) * (pc[axes[0]] - pa[axes[0]]))
            .abs()
            * 0.5;
        for i in ordered {
            indices.push(
                base.checked_add(
                    u32::try_from(i).map_err(|_| CityError::Limit("u32 mesh indices".into()))?,
                )
                .ok_or_else(|| CityError::Limit("u32 mesh indices".into()))?,
            );
        }
    }
    if !actual_f32.is_finite() || (actual_f32 - expected_area).abs() > expected_area * 1e-4 {
        return Err(CityError::Invalid(
            "f32 coordinate quantization distorted tessellated surface area".into(),
        ));
    }
    Ok((local, indices))
}

pub(crate) struct SurfaceOutput {
    pub index_count: usize,
    pub accepted_band: Option<DisplayTessellation>,
}

/// Tessellate in the dominant plane, retaining the original 3D vertices.
pub(crate) fn append_surface(
    surface: &Value,
    vertices: &[Point],
    origin: &mut Option<Point>,
    mesh: &mut CityMesh,
    budget: &mut Budget<'_>,
    precision: Option<SourcePrecision>,
) -> Result<SurfaceOutput, CityError> {
    let rings = surface_rings(surface, vertices, budget)?;
    let n = normal(&rings[0])?;
    let axis = (0..3)
        .max_by(|&a, &b| ifc_lite_geometry::cmp_f64_nan_last(n[a].abs(), n[b].abs()))
        .unwrap_or(2);
    let axes = match axis {
        0 => [1, 2],
        1 => [2, 0],
        _ => [0, 1],
    };
    let anchor = rings[0][0];
    let points: Vec<_> = rings.iter().flatten().copied().collect();
    let span = points
        .iter()
        .flat_map(|p| (0..3).map(move |k| (p[k] - anchor[k]).abs()))
        .fold(1.0f64, f64::max);
    let (min, max) = points.iter().fold((0.0f64, 0.0f64), |(min, max), p| {
        let distance = (0..3).map(|k| (p[k] - anchor[k]) * n[k]).sum::<f64>();
        (min.min(distance), max.max(distance))
    });
    let exceeds_strict = min.abs().max(max) > span * 1e-6;
    let accepted_band = match precision {
        Some(grid) => {
            let band = grid.plane_band(n, min, max)?;
            exceeds_strict.then_some(band)
        }
        None if exceeds_strict => {
            return Err(CityError::Invalid(
                "non-planar surface exceeds relative tolerance 1e-6".into(),
            ));
        }
        None => None,
    };
    let project = |r: &[Point]| {
        r.iter()
            .map(|p| Point2::new(p[axes[0]] - anchor[axes[0]], p[axes[1]] - anchor[axes[1]]))
            .collect()
    };
    let mut profile = Profile2D::new(project(&rings[0]));
    for hole in &rings[1..] {
        profile.add_hole(project(hole));
    }
    let triangles = profile
        .triangulate()
        .map_err(|e| CityError::Invalid(format!("tessellation failed: {e}")))?;
    if triangles.indices.is_empty() {
        return Err(CityError::Invalid(
            "tessellation produced no triangles".into(),
        ));
    }
    // Independent area coverage check catches tessellator refusal/sanitisation
    // that would otherwise look like a successful but incomplete polygon.
    let area = |r: &[Point]| {
        (0..r.len())
            .map(|i| {
                let a = r[i];
                let b = r[(i + 1) % r.len()];
                (a[axes[0]] - anchor[axes[0]]) * (b[axes[1]] - anchor[axes[1]])
                    - (b[axes[0]] - anchor[axes[0]]) * (a[axes[1]] - anchor[axes[1]])
            })
            .sum::<f64>()
            .abs()
            * 0.5
    };
    let expected = area(&rings[0]) - rings[1..].iter().map(|r| area(r)).sum::<f64>();
    let actual = triangles
        .indices
        .chunks_exact(3)
        .map(|t| {
            let a = points[t[0]];
            let b = points[t[1]];
            let c = points[t[2]];
            ((b[axes[0]] - a[axes[0]]) * (c[axes[1]] - a[axes[1]])
                - (b[axes[1]] - a[axes[1]]) * (c[axes[0]] - a[axes[0]]))
                .abs()
                * 0.5
        })
        .sum::<f64>();
    if expected <= 0.0 || !actual.is_finite() || (actual - expected).abs() > expected * 1e-7 {
        return Err(CityError::Invalid(
            "tessellation does not cover polygon area".into(),
        ));
    }
    let display_grid = precision.filter(|_| accepted_band.is_some());
    if let Some(grid) = display_grid {
        check_boundary_edges(rings.iter().map(Vec::len), &triangles.indices, grid.label)?;
    }
    budget.output(points.len(), triangles.indices.len())?;
    let frame = origin.unwrap_or(anchor);
    let base = u32::try_from(mesh.positions.len() / 3)
        .map_err(|_| CityError::Limit("u32 mesh indices".into()))?;
    let (local, indices) = quantize_and_validate_triangles(
        &points,
        &triangles.indices,
        frame,
        n,
        axes,
        axis,
        expected,
        base,
        display_grid,
    )?;
    *origin = Some(frame);
    mesh.positions.extend(local);
    for _ in &points {
        mesh.normals.extend(n.map(|v| v as f32));
    }
    let index_count = indices.len();
    mesh.indices.extend(indices);
    Ok(SurfaceOutput {
        index_count,
        accepted_band,
    })
}

fn triangle_cross([a, b, c]: [Point; 3]) -> Point {
    let ab = std::array::from_fn::<_, 3, _>(|k| b[k] - a[k]);
    let ac = std::array::from_fn::<_, 3, _>(|k| c[k] - a[k]);
    [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ]
}
