// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::bag::{check_boundary_edges, PlaneBand, SourcePrecision};
use crate::decimals::plane_band;
use crate::limits::{check, Budget};
use crate::quantize::{check_surface, localize, widest_view, Movement};
use crate::{CityError, CityMesh};
use ifc_lite_geometry::math::v2::signed_area_by;
use ifc_lite_geometry::math::v3::{dot, tri_normal};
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
    rings: &[Vec<Point>],
    points: &[Point],
    triangle_indices: &[usize],
    frame: Point,
    (n, axes): (Point, [usize; 2]),
    base: u32,
    max_bytes: usize,
    display_winding: bool,
) -> Result<(Vec<f32>, Vec<u32>), CityError> {
    let mut local = Vec::with_capacity(points.len());
    let mut moved = Movement::default();
    for &p in points {
        let (point, shift) = localize(p, frame)?;
        local.push(point);
        moved.include(shift);
    }
    let rounded: Vec<Point> = local.iter().map(|p| p.map(f64::from)).collect();
    let mut kept = Vec::with_capacity(triangle_indices.len() / 3);
    for t in triangle_indices.chunks_exact(3) {
        let cross = tri_normal(points[t[0]], points[t[1]], points[t[2]]);
        let facing = dot(cross, n);
        if display_winding {
            let axis = 3 - axes[0] - axes[1];
            let emitted = tri_normal(rounded[t[0]], rounded[t[1]], rounded[t[2]]);
            // Tessellation is in the dominant projection. A triangle flipping
            // relative to that projection would break the mesh winding.
            if facing * cross[axis] * n[axis] <= 0.0
                || facing * dot(emitted, n) <= 0.0
                || cross[axis] * emitted[axis] <= 0.0
            {
                return Err(CityError::Invalid(
                    "3DBAG tessellation has a degenerate or flipped triangle".into(),
                ));
            }
        }
        let ordered = if facing >= 0.0 {
            [t[0], t[1], t[2]]
        } else {
            [t[0], t[2], t[1]]
        };
        let [a, b, c] = ordered.map(|i| rounded[i]);
        // A nearly straight corner may round to nothing. `check_surface` refuses
        // the surface if anything wider than the rounding itself went with it.
        if dot(tri_normal(a, b, c), n) > 0.0 {
            kept.push(ordered);
        }
    }
    check_surface(rings, &rounded, &kept, n, frame, moved, max_bytes)?;
    let mut indices = Vec::with_capacity(kept.len() * 3);
    for i in kept.into_iter().flatten() {
        indices.push(
            u32::try_from(i)
                .ok()
                .and_then(|i| base.checked_add(i))
                .ok_or_else(|| CityError::Limit("u32 mesh indices".into()))?,
        );
    }
    Ok((local.into_flattened(), indices))
}

/// What the source says about the rounding of its vertices.
#[derive(Clone, Copy)]
pub(crate) enum Rounding {
    /// Nothing. Only the strict tolerance applies.
    Unknown,
    /// The grid that a 3DBAG page declares. It applies to every surface.
    Page(SourcePrecision),
    /// Coordinates are multiples of this, by their decimals. Only surfaces
    /// outside the strict tolerance need it.
    Step(f64),
}

pub(crate) struct SurfaceOutput {
    pub index_count: usize,
    pub accepted_band: Option<PlaneBand>,
}

/// Tessellate in the dominant plane, retaining the original 3D vertices.
pub(crate) fn append_surface(
    surface: &Value,
    vertices: &[Point],
    origin: &mut Option<Point>,
    mesh: &mut CityMesh,
    budget: &mut Budget<'_>,
    rounding: Rounding,
) -> Result<SurfaceOutput, CityError> {
    let rings = surface_rings(surface, vertices, budget)?;
    let n = normal(&rings[0])?;
    let axes = widest_view(n);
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
    let accepted_band = match rounding {
        Rounding::Page(grid) => {
            let band = grid.plane_band(n, min, max)?;
            exceeds_strict.then_some(band)
        }
        _ if !exceeds_strict => None,
        Rounding::Step(step) => Some(plane_band(&points, n, step)?),
        Rounding::Unknown => {
            return Err(CityError::Invalid(
                "non-planar surface exceeds relative tolerance 1e-6".into(),
            ));
        }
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
    let flat = |p: Point| [p[axes[0]] - anchor[axes[0]], p[axes[1]] - anchor[axes[1]]];
    let area = |r: &[Point]| signed_area_by(r.len(), |i| flat(r[i])).abs();
    let expected = area(&rings[0]) - rings[1..].iter().map(|r| area(r)).sum::<f64>();
    let actual = triangles
        .indices
        .chunks_exact(3)
        .map(|t| signed_area_by(3, |i| flat(points[t[i]])).abs())
        .sum::<f64>();
    if expected <= 0.0 || !actual.is_finite() || (actual - expected).abs() > expected * 1e-7 {
        return Err(CityError::Invalid(
            "tessellation does not cover polygon area".into(),
        ));
    }
    if accepted_band.is_some() {
        check_boundary_edges(rings.iter().map(Vec::len), &triangles.indices)?;
    }
    let frame = origin.unwrap_or(anchor);
    let base = u32::try_from(mesh.positions.len() / 3)
        .map_err(|_| CityError::Limit("u32 mesh indices".into()))?;
    let (local, indices) = quantize_and_validate_triangles(
        &rings,
        &points,
        &triangles.indices,
        frame,
        (n, axes),
        base,
        budget.limits.max_bytes,
        // Not for decimals: published roofs have vertices along straight edges.
        // A triangle between them can face away, but is no wider than twice the
        // band, and one such sliver is no reason to leave out the whole roof.
        matches!(rounding, Rounding::Page(_)) && accepted_band.is_some(),
    )?;
    // Charged only now: a refused surface adds nothing to the output.
    budget.output(points.len(), indices.len())?;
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
