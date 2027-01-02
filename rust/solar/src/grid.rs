/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use crate::types::{Face, Source};
use crate::vec3::{cross, dot, sub, Vec3};
use std::collections::{HashMap, HashSet};

#[path = "union.rs"]
pub(crate) mod union;

#[path = "grid_edges.rs"]
mod grid_edges;

use grid_edges::PatchIndex;
use union::ConvexUnion;

type Uv = [f64; 2];

const WELD: f64 = 0.0001;
// Exposure rays start this far above a receiver cell. Grouped triangles
// stay within half of it, so a receiver never shadows its own cells.
pub(crate) const RAY_ORIGIN_OFFSET: f64 = 1e-5;
const PLANE_TOLERANCE: f64 = RAY_ORIGIN_OFFSET / 2.0;
const MAX_CELLS: usize = 1_000_000;
const MAX_TRIANGLES: usize = 500_000;
const MAX_WORK: usize = 10_000_000;
const CELLS_ERROR: &str = "Solar grid has too many cells. Increase grid spacing.";

// The flat membership table and its sentinel must fit Vec's byte limit on
// both native and wasm32 targets. Receiver indices and offsets fit u32.
const _: () = {
    let index_capacity = isize::MAX as usize / std::mem::size_of::<u32>();
    assert!(MAX_CELLS < index_capacity);
    assert!(MAX_WORK <= index_capacity && MAX_WORK <= u32::MAX as usize);
    assert!(MAX_TRIANGLES <= u32::MAX as usize);
};

struct Triangle {
    points: [Vec3; 3],
    normal: Vec3,
    edges: [Option<usize>; 3],
}

fn length(v: Vec3) -> f64 {
    dot(v, v).sqrt()
}

fn spend(work: &mut usize, count: usize) -> Result<(), String> {
    *work += count;
    if *work > MAX_WORK {
        return Err("Solar grid has too many triangle and cell intersections.".into());
    }
    Ok(())
}

fn welded_key(point: Vec3) -> String {
    let [x, y, z] = point.map(|value| {
        let scaled = value / WELD;
        let lower = scaled.floor();
        // JavaScript rounds ties toward positive infinity.
        let rounded = lower + f64::from(scaled - lower >= 0.5);
        if rounded == 0.0 {
            0.0
        } else {
            rounded
        }
    });
    format!("{x},{y},{z}")
}

fn triangle_graph(fragments: &[&Source]) -> (Vec<Triangle>, Vec<Vec<usize>>) {
    let mut triangles = Vec::new();
    let mut vertex_ids = HashMap::new();
    let mut edge_ids = HashMap::new();
    let mut members: Vec<Vec<usize>> = Vec::new();
    let mut unique = HashSet::new();

    for coordinates in fragments.iter().flat_map(|s| s.triangles.chunks_exact(9)) {
        let points = std::array::from_fn(|i| {
            std::array::from_fn(|axis| f64::from(coordinates[3 * i + axis]))
        });
        let [a, b, c] = points;
        let n = cross(sub(b, a), sub(c, a));
        let len = length(n);
        if !len.is_finite() || len == 0.0 || n[1] / len <= 1e-6 {
            continue;
        }

        let mut exact = points.map(|point| point.map(|v| if v == 0.0 { 0 } else { v.to_bits() }));
        exact.sort_unstable();
        if !unique.insert(exact) {
            continue;
        }

        // Preserve the viewer's lexical edge order for breadth-first traversal.
        // Weld buckets order the walk, but only identical endpoints prove
        // adjacency. The patch index handles approximate parallel seams.
        let mut keys = points.map(|p| (welded_key(p), p.map(|v| if v == 0. { 0 } else { v.to_bits() })));
        keys.sort_unstable();
        let vertices = keys.map(|key| {
            let next = vertex_ids.len();
            *vertex_ids.entry(key).or_insert(next)
        });
        let [a, b, c] = vertices;
        let edges = [(a, b), (a, c), (b, c)].map(|pair| {
            // Welding a short side to a point cannot establish adjacency.
            if pair.0 == pair.1 {
                return None;
            }
            let edge = *edge_ids.entry(pair).or_insert_with(|| {
                members.push(Vec::new());
                members.len() - 1
            });
            members[edge].push(triangles.len());
            Some(edge)
        });
        triangles.push(Triangle {
            points,
            normal: n.map(|value| value / len),
            edges,
        });
    }
    (triangles, members)
}

fn connected_group(
    seed_index: usize,
    triangles: &[Triangle],
    members: &[Vec<usize>],
    patch_index: &PatchIndex,
    used: &mut [bool],
    work: &mut usize,
) -> Result<Vec<usize>, String> {
    let seed = &triangles[seed_index];
    let mut group = vec![seed_index];
    used[seed_index] = true;
    let mut visited_edges = HashSet::new();
    let mut cursor = 0;
    let mut candidates = Vec::new();
    while cursor < group.len() {
        let triangle = &triangles[group[cursor]];
        for edge in triangle.edges.into_iter().flatten() {
            if visited_edges.insert(edge) {
                spend(work, members[edge].len())?;
                candidates.extend(&members[edge]);
            }
        }
        patch_index.query(triangle.points, used, work, &mut candidates)?;
        for index in candidates.drain(..) {
            if used[index] {
                continue;
            }
            let candidate = &triangles[index];
            if dot(candidate.normal, seed.normal) < 1.0 - 1e-6
                || candidate.points.iter().any(|&point| {
                    dot(sub(point, seed.points[0]), seed.normal).abs() > PLANE_TOLERANCE
                })
            {
                continue;
            }
            used[index] = true;
            group.push(index);
        }
        cursor += 1;
    }
    Ok(group)
}

fn bounds(poly: &[Uv]) -> (Uv, Uv) {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for point in poly {
        for axis in 0..2 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
    }
    (min, max)
}

fn cell_span(poly: &[Uv; 3], face: &Face) -> [(usize, usize); 2] {
    let step = face.cell_size;
    let (min, max) = bounds(poly);
    std::array::from_fn(|axis| {
        let count = [face.nx, face.ny][axis];
        let start = (min[axis] / step).floor() as usize;
        let end = count.min((max[axis] / step).ceil() as usize);
        (start, end)
    })
}

fn grid_face(face: &mut Face, polygons: &[[Uv; 3]], work: &mut usize) -> Result<(), String> {
    let step = face.cell_size;
    let mut offsets = vec![0_u32; face.areas.len() + 1];
    for poly in polygons {
        face.triangles.extend(poly.iter().flatten().copied());
        let [(x0, x1), (y0, y1)] = cell_span(poly, face);
        spend(work, (x1 - x0) * (y1 - y0))?;
        for y in y0..y1 {
            for x in x0..x1 {
                offsets[y * face.nx + x] += 1;
            }
        }
    }

    // Every membership was charged before counting. Inclusive prefix sums
    // give bucket ends and leave the total as a sentinel in the last slot.
    let mut total = 0;
    for count in &mut offsets {
        total += *count;
        *count = total;
    }
    let mut members = vec![0_u32; total as usize];
    // Reverse fill moves each end offset to its start and preserves the
    // original triangle order within each cell.
    for (index, poly) in polygons.iter().enumerate().rev() {
        let [(x0, x1), (y0, y1)] = cell_span(poly, face);
        for y in y0..y1 {
            for x in x0..x1 {
                let offset = &mut offsets[y * face.nx + x];
                *offset -= 1;
                members[*offset as usize] = index as u32;
            }
        }
    }

    let mut union = ConvexUnion::default();
    for (index, pair) in offsets.windows(2).enumerate() {
        let start = pair[0] as usize;
        let end = pair[1] as usize;
        let x = index % face.nx;
        let y = index / face.nx;
        let min = [x as f64 * step, y as f64 * step];
        let max = [(x + 1) as f64 * step, (y + 1) as f64 * step];
        union.clear();
        for &triangle in &members[start..end] {
            union.add_rect(&polygons[triangle as usize], min, max, |cost| spend(work, cost))?;
        }
        face.areas[index] = union.area();
    }
    Ok(())
}

fn cell_count(span: f64, step: f64) -> Result<usize, String> {
    let count = (span / step).ceil();
    if !count.is_finite() || count > MAX_CELLS as f64 {
        return Err(CELLS_ERROR.into());
    }
    Ok(count as usize)
}

fn project_face(
    source: &Source,
    index: usize,
    triangles: &[Triangle],
    group: &[usize],
    step: f64,
    remaining_cells: &mut usize,
    work: &mut usize,
) -> Result<Face, String> {
    let seed = &triangles[group[0]];
    let normal = seed.normal;
    let anchor = seed.points[0];
    let contour = cross([0.0, 1.0, 0.0], normal);
    let len = length(contour);
    let u = if len > 1e-10 {
        contour.map(|value| value / len)
    } else {
        [1.0, 0.0, 0.0]
    };
    let v = cross(normal, u);
    let mut polygons: Vec<_> = group
        .iter()
        .map(|&i| {
            triangles[i].points.map(|point| {
                let relative = sub(point, anchor);
                [dot(relative, u), dot(relative, v)]
            })
        })
        .collect();
    let (mut min, mut max) = bounds(&polygons[0]);
    for poly in &polygons[1..] {
        let (poly_min, poly_max) = bounds(poly);
        for axis in 0..2 {
            min[axis] = min[axis].min(poly_min[axis]);
            max[axis] = max[axis].max(poly_max[axis]);
        }
    }
    let width = max[0] - min[0];
    let height = max[1] - min[1];
    let nx = cell_count(width, step)?;
    let ny = cell_count(height, step)?;
    let count = nx
        .checked_mul(ny)
        .filter(|&count| count <= *remaining_cells)
        .ok_or_else(|| CELLS_ERROR.to_owned())?;
    *remaining_cells -= count;
    for point in polygons.iter_mut().flatten() {
        point[0] -= min[0];
        point[1] -= min[1];
    }

    let mut face = Face {
        key: serde_json::to_string(&(&source.model, source.id, index))
            .map_err(|e| e.to_string())?,
        id: source.id,
        model: source.model.clone(),
        guid: source.guid.clone(),
        name: source.name.clone(),
        origin: std::array::from_fn(|i| anchor[i] + u[i] * min[0] + v[i] * min[1]),
        u,
        v,
        normal,
        width,
        height,
        nx,
        ny,
        cell_size: step,
        areas: vec![0.0; count],
        triangles: Vec::with_capacity(group.len() * 6),
    };
    grid_face(&mut face, &polygons, work)?;
    Ok(face)
}

/// Grid each edge-connected upward plane in its own metre-based UV frame.
pub fn grid(sources: &[Source], step: f64) -> Result<Vec<Face>, String> {
    if !step.is_finite() || step <= 0.0 {
        return Err("Solar grid spacing must be finite and positive.".into());
    }
    let mut remaining_coords = MAX_TRIANGLES * 9;
    let mut remaining_cells = MAX_CELLS;
    let mut work = 0;
    let mut faces = Vec::new();
    // Preserve first-seen receiver order while welding across mesh fragments.
    let mut indices = HashMap::new();
    let mut receivers: Vec<Vec<&Source>> = Vec::new();
    for source in sources.iter().filter(|source| source.receiver) {
        remaining_coords = remaining_coords
            .checked_sub(source.triangles.len())
            .ok_or_else(|| "Solar grid has too many receiver triangles.".to_owned())?;
        if !source.triangles.len().is_multiple_of(9) {
            return Err("Incomplete solar receiver triangle.".into());
        }
        if source.triangles.iter().any(|v| !v.is_finite()) {
            return Err("Non-finite solar receiver coordinate.".into());
        }
        if source.triangles.is_empty() {
            continue;
        }
        let slot = indices.entry((&source.model, source.id)).or_insert_with(|| {
            receivers.push(Vec::new());
            receivers.len() - 1
        });
        receivers[*slot].push(source);
    }
    for fragments in receivers {
        let source = fragments[0];
        let (triangles, members) = triangle_graph(&fragments);
        let patch_index = PatchIndex::new(&triangles);
        let mut used = vec![false; triangles.len()];
        let mut index = 0;
        for seed in 0..triangles.len() {
            if used[seed] {
                continue;
            }
            let group = connected_group(
                seed,
                &triangles,
                &members,
                &patch_index,
                &mut used,
                &mut work,
            )?;
            faces.push(project_face(
                source,
                index,
                &triangles,
                &group,
                step,
                &mut remaining_cells,
                &mut work,
            )?);
            index += 1;
        }
    }
    Ok(faces)
}

#[cfg(test)]
#[path = "grid_tests.rs"]
mod tests;
