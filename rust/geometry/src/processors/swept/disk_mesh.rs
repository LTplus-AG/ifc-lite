// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::profiles::indexed_3d::ArcTangents;

use super::miter::{MiterSections, RingAxes};
use super::{build_tube_rmf, curve_frames, Point3, Vector3};

/// Mesh a circular or annular sweep with one ring per station, using the
/// curve's evaluated tangents or the miter planes of a sampled piecewise path.
/// Rings are counter-clockwise when seen from along the tangent. Outer walls
/// face away from the axis, bore walls face into it, and open paths get caps.
pub(super) fn build_tube_along(
    curve_points: &[Point3<f64>],
    tangents: Option<&[Vector3<f64>]>,
    radius: f64,
    inner_radius: Option<f64>,
    segments: usize,
    miter_chords: bool,
    arc_tangents: &[ArcTangents],
) -> (Vec<f32>, Vec<u32>) {
    if miter_chords && curve_points.len() > 2 {
        let sections = MiterSections::build(curve_points, radius, arc_tangents, segments);
        let mut runs = sections.iter().map(|run| {
            mesh_sections(
                &run.points,
                run.axes.iter().copied(),
                run.closed,
                radius,
                inner_radius,
                segments,
            )
        });
        let (mut positions, mut indices) = runs.next().unwrap_or_default();
        for (mut run_positions, run_indices) in runs {
            let base = (positions.len() / 3) as u32;
            positions.append(&mut run_positions);
            indices.extend(run_indices.into_iter().map(|i| i + base));
        }
        return (positions, indices);
    }

    let (u, v) = match tangents {
        Some(tangents) if tangents.len() == curve_points.len() => {
            curve_frames(tangents, &Vector3::z())
        }
        _ => {
            let (_, u, v) = build_tube_rmf(curve_points);
            (u, v)
        }
    };
    mesh_sections(
        curve_points,
        u.iter().copied().zip(v.iter().copied()),
        false,
        radius,
        inner_radius,
        segments,
    )
}

pub(super) fn mesh_sections(
    curve_points: &[Point3<f64>],
    axes: impl Iterator<Item = RingAxes> + Clone,
    closed: bool,
    radius: f64,
    inner_radius: Option<f64>,
    segments: usize,
) -> (Vec<f32>, Vec<u32>) {
    let n = curve_points.len();
    let seg = segments as u32;
    let walls = if inner_radius.is_some() { 2 } else { 1 };
    let mut positions: Vec<f32> = Vec::with_capacity(3 * (walls * n * segments + 2));
    let mut indices: Vec<u32> = Vec::with_capacity(6 * segments * walls * n);
    let unit_circle = unit_circle(segments);

    let push_ring = |positions: &mut Vec<f32>, p: Point3<f64>, (u, v): RingAxes, r: f64| {
        for &(cos, sin) in &unit_circle {
            let vertex = p + (u * (r * cos) + v * (r * sin));
            positions.extend_from_slice(&[vertex.x as f32, vertex.y as f32, vertex.z as f32]);
        }
    };
    // Join ring `a` to ring `b`. `outward` is the outer wall's winding
    // (ring i to ring i+1, normal away from the axis); `false` is its mirror.
    // The bore wall and both annular caps (outer ring to bore ring) reuse it.
    let push_strip = |indices: &mut Vec<u32>, a: u32, b: u32, outward: bool| {
        for j in 0..seg {
            let j_next = (j + 1) % seg;
            if outward {
                indices.extend_from_slice(&[a + j, b + j_next, b + j]);
                indices.extend_from_slice(&[a + j, a + j_next, b + j_next]);
            } else {
                indices.extend_from_slice(&[a + j, b + j, b + j_next]);
                indices.extend_from_slice(&[a + j, b + j_next, a + j_next]);
            }
        }
    };

    let ring = |i: usize| (i * segments) as u32;
    for (&point, axes) in curve_points.iter().zip(axes.clone()) {
        push_ring(&mut positions, point, axes, radius);
    }
    let strips = n - usize::from(!closed);
    for i in 0..strips {
        push_strip(&mut indices, ring(i), ring((i + 1) % n), true);
    }

    match inner_radius {
        Some(inner) => {
            // Bore rings follow the outer rings, same sample order.
            for (&point, axes) in curve_points.iter().zip(axes) {
                push_ring(&mut positions, point, axes, inner);
            }
            let bore = |i: usize| ring(n + i);
            for i in 0..strips {
                push_strip(&mut indices, bore(i), bore((i + 1) % n), false);
            }
            if !closed {
                // Annular caps: start faces -t, end faces +t.
                push_strip(&mut indices, ring(0), bore(0), false);
                push_strip(&mut indices, ring(n - 1), bore(n - 1), true);
            }
        }
        None if closed => {}
        None => {
            // Disc caps fanned from the sample point on the axis.
            let (c0, c1) = (ring(n), ring(n) + 1);
            for p in [curve_points[0], curve_points[n - 1]] {
                positions.extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
            }
            let (o0, o1) = (ring(0), ring(n - 1));
            for j in 0..seg {
                let jn = (j + 1) % seg;
                indices.extend_from_slice(&[c0, o0 + jn, o0 + j]); // start cap faces -t
                indices.extend_from_slice(&[c1, o1 + j, o1 + jn]); // end cap faces +t
            }
        }
    }

    (positions, indices)
}

/// The (cos, sin) of each ring vertex's angle about the section centre.
pub(super) fn unit_circle(segments: usize) -> Vec<(f64, f64)> {
    (0..segments)
        .map(|j| {
            let angle = 2.0 * std::f64::consts::PI * j as f64 / segments as f64;
            (angle.cos(), angle.sin())
        })
        .collect()
}
