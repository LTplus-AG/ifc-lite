// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::exposure_bvh::Vec3;
use crate::grid::RAY_ORIGIN_OFFSET;
use crate::types::Face;

type Point = [f64; 2];

// Rounding slack when incident angles at a subdivision vertex sum to a full turn.
const FULL_TURN_SLACK: f64 = 1e-10;

fn clip(polygon: &[Point], axis: usize, bound: f64, sign: f64) -> Vec<Point> {
    let mut result = Vec::new();
    let Some(&previous) = polygon.last() else {
        return result;
    };
    let mut previous = previous;
    let mut distance = sign * (previous[axis] - bound);
    for &point in polygon {
        let next_distance = sign * (point[axis] - bound);
        if (distance >= 0.0) != (next_distance >= 0.0) {
            let other = 1 - axis;
            let t = distance / (distance - next_distance);
            let mut intersection = [bound; 2];
            intersection[other] = previous[other] + t * (point[other] - previous[other]);
            result.push(intersection);
        }
        if next_distance >= 0.0 {
            result.push(point);
        }
        previous = point;
        distance = next_distance;
    }
    result
}

// Midpoint of the longest connected interval. Sorted traversal chooses
// the lower coordinate on ties, regardless of source triangle order.
fn middle(mut spans: Vec<Point>, join_touching: bool) -> Option<f64> {
    spans.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]));
    let mut current = *spans.first()?;
    let mut best = current;
    for next in spans {
        if next[0] < current[1] || (join_touching && next[0] == current[1]) {
            current[1] = current[1].max(next[1]);
        } else {
            current = next;
        }
        if current[1] - current[0] > best[1] - best[0] {
            best = current;
        }
    }
    Some((best[0] + best[1]) / 2.)
}

fn sample(polygons: Vec<Vec<Point>>) -> Option<Point> {
    let ranges: Vec<Point> = polygons
        .iter()
        .map(|p| {
            p.iter()
                .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], v| {
                    [lo.min(v[1]), hi.max(v[1])]
                })
        })
        .collect();
    // Try the full projection first. A point contact or disjoint patches
    // may have no interior at that height, so retry within a single band.
    let y = middle(ranges.clone(), true)?;
    section(&polygons, y).or_else(|| section(&polygons, middle(ranges, false)?))
}

fn section(polygons: &[Vec<Point>], y: f64) -> Option<Point> {
    let mut spans = Vec::new();
    let mut upper = Vec::new();
    let mut lower = Vec::new();
    for polygon in polygons {
        let above = polygon.iter().any(|p| p[1] > y);
        let below = polygon.iter().any(|p| p[1] < y);
        if !above || !below {
            let mut edge = [f64::INFINITY, f64::NEG_INFINITY];
            for p in polygon.iter().filter(|p| p[1] == y) {
                edge = [edge[0].min(p[0]), edge[1].max(p[0])];
            }
            if edge[0] < edge[1] {
                if above {
                    upper.push(edge);
                } else {
                    lower.push(edge);
                }
            }
            continue;
        }
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for (a, b) in polygon.iter().zip(polygon.iter().cycle().skip(1)) {
            if (a[1] > y) != (b[1] > y) {
                let x = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]);
                lo = lo.min(x);
                hi = hi.max(x);
            }
        }
        if hi > lo {
            spans.push([lo, hi]);
        }
    }
    // Horizontal edges are interior only along positive-length overlaps
    // with a polygon on the other side. Walk the sorted edge lists once.
    upper.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]));
    lower.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]));
    let (mut i, mut j) = (0, 0);
    while let (Some(a), Some(b)) = (upper.get(i), lower.get(j)) {
        let overlap = [a[0].max(b[0]), a[1].min(b[1])];
        if overlap[0] < overlap[1] {
            spans.push(overlap);
        }
        if a[1] < b[1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    let x = middle(spans.clone(), true)?;
    // A shared tip has no interior neighbourhood. Preserve the midpoint
    // across ordinary triangulation seams, but split at a touching vertex.
    let vertex = polygons.iter().flatten().any(|p| *p == [x, y]) && !surrounded(polygons, [x, y]);
    Some([if vertex { middle(spans, false)? } else { x }, y])
}

// Convex pieces tile the cell without overlapping interiors. At an internal
// subdivision vertex their incident angles sum to a full turn. Include a
// straight angle when a T-junction lands in the middle of an edge.
fn surrounded(polygons: &[Vec<Point>], [x, y]: Point) -> bool {
    let mut angle = 0.;
    for polygon in polygons {
        if let Some(i) = polygon.iter().position(|p| *p == [x, y]) {
            let mut others = polygon
                .iter()
                .cycle()
                .skip(i + 1)
                .take(polygon.len() - 1)
                .filter(|p| **p != [x, y]);
            if let Some(a) = others.next() {
                let b = others.last().unwrap_or(a);
                angle += ((a[0] - x) * (b[1] - y) - (a[1] - y) * (b[0] - x))
                    .abs()
                    .atan2((a[0] - x) * (b[0] - x) + (a[1] - y) * (b[1] - y));
            }
        } else if polygon
            .iter()
            .zip(polygon.iter().cycle().skip(1))
            .any(|(a, b)| {
                (a[0] - x) * (b[1] - y) == (a[1] - y) * (b[0] - x)
                    && (a[0] - x) * (b[0] - x) + (a[1] - y) * (b[1] - y) < 0.
            })
        {
            angle += std::f64::consts::PI;
        }
    }
    angle >= std::f64::consts::TAU - FULL_TURN_SLACK
}

pub(super) fn cell_points(face: &Face) -> Result<Vec<Option<Point>>, String> {
    let step = face.cell_size;
    if !step.is_finite()
        || step <= 0.0
        || face.nx == 0
        || face.ny == 0
        || !face.width.is_finite()
        || !face.height.is_finite()
        || [face.origin, face.u, face.v, face.normal]
            .into_iter()
            .flatten()
            .any(|n| !n.is_finite())
        || face.triangles.iter().any(|n| !n.is_finite())
        || face.nx.checked_mul(face.ny) != Some(face.areas.len())
        || !face.triangles.len().is_multiple_of(6)
    {
        return Err(format!("Invalid grid for solar face {}", face.id));
    }
    let mut points = vec![None; face.areas.len()];
    let mut partial = std::collections::HashMap::<usize, Vec<Vec<Point>>>::new();
    if points.is_empty() {
        return Ok(points);
    }

    for (i, &area) in face.areas.iter().enumerate() {
        if !area.is_finite() || area < 0.0 {
            return Err(format!("Invalid cell area for solar face {}", face.id));
        }
        let x = (i % face.nx) as f64 * step;
        let y = (i / face.nx) as f64 * step;
        let w = step.min(face.width - x);
        let h = step.min(face.height - y);
        if area > 0.0 && area >= w * h {
            points[i] = Some([x + w / 2.0, y + h / 2.0]);
        }
    }

    for coords in face.triangles.chunks_exact(6) {
        let triangle = [
            [coords[0], coords[1]],
            [coords[2], coords[3]],
            [coords[4], coords[5]],
        ];
        let first = |axis| {
            (triangle
                .iter()
                .map(|p: &Point| p[axis])
                .fold(f64::INFINITY, f64::min)
                / step)
                .floor() as usize
        };
        let last = |axis, count: usize| {
            ((triangle
                .iter()
                .map(|p: &Point| p[axis])
                .fold(f64::NEG_INFINITY, f64::max)
                / step)
                .floor() as usize)
                .min(count - 1)
        };
        for row in first(1)..=last(1, face.ny) {
            for col in first(0)..=last(0, face.nx) {
                let i = row * face.nx + col;
                if face.areas[i] <= 0.0 || points[i].is_some() {
                    continue;
                }
                let polygon = clip(&triangle, 0, col as f64 * step, 1.0);
                let polygon = clip(&polygon, 0, face.width.min((col + 1) as f64 * step), -1.0);
                let polygon = clip(&polygon, 1, row as f64 * step, 1.0);
                let polygon = clip(&polygon, 1, face.height.min((row + 1) as f64 * step), -1.0);
                if polygon.len() >= 3 {
                    let a = polygon[0];
                    if polygon[1..].windows(2).any(|pair| {
                        let [b, c] = [pair[0], pair[1]];
                        (b[0] - a[0]) * (c[1] - a[1]) != (c[0] - a[0]) * (b[1] - a[1])
                    }) {
                        partial.entry(i).or_default().push(polygon);
                    }
                }
            }
        }
    }
    for (i, pieces) in partial {
        points[i] = sample(pieces);
    }
    Ok(points)
}

pub(super) fn cell_origin(face: &Face, [x, y]: Point) -> Vec3 {
    let point: Vec3 = std::array::from_fn(|i| face.origin[i] + face.u[i] * x + face.v[i] * y);
    // Keep the ray local even at georeferenced coordinates. The BVH
    // checks rounding against the receiver's own triangles only.
    std::array::from_fn(|axis| point[axis] + face.normal[axis] * RAY_ORIGIN_OFFSET)
}
