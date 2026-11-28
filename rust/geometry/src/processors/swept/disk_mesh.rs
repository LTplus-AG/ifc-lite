// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::miter::{MiterSections, Unmiterable};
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
) -> (Vec<f32>, Vec<u32>) {
    let miters = if miter_chords && curve_points.len() > 2 {
        match MiterSections::build(curve_points, radius) {
            Ok(sections) => Some(sections),
            Err(Unmiterable::Retraced) => return (Vec::new(), Vec::new()),
            // Keep the chord-frame sweep when short legs reverse so sharply
            // that they cannot accommodate even a limited miter.
            Err(Unmiterable::ShortReversal) => None,
        }
    } else {
        None
    };
    let (curve_points, closed) = miters
        .as_ref()
        .map_or((curve_points, false), |m| (m.points.as_slice(), m.closed));
    let n = curve_points.len();
    let seg = segments as u32;
    let walls = if inner_radius.is_some() { 2 } else { 1 };
    let mut positions: Vec<f32> = Vec::with_capacity(3 * (walls * n * segments + 2));
    let mut indices: Vec<u32> = Vec::with_capacity(6 * segments * walls * n);

    let axes = miters.is_none().then(|| match tangents {
        Some(tangents) if tangents.len() == n => curve_frames(tangents, &Vector3::z()),
        _ => {
            let (_, perp1s, perp2s) = build_tube_rmf(curve_points);
            (perp1s, perp2s)
        }
    });
    let unit_circle: Vec<(f64, f64)> = (0..segments)
        .map(|j| {
            let angle = 2.0 * std::f64::consts::PI * j as f64 / segments as f64;
            (angle.cos(), angle.sin())
        })
        .collect();

    let push_ring = |positions: &mut Vec<f32>, i: usize, r: f64| {
        let p = curve_points[i];
        let (u, v) = match &axes {
            Some((perp1s, perp2s)) => (perp1s[i], perp2s[i]),
            None => miters.as_ref().expect("miter sections").axes[i],
        };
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
    for i in 0..n {
        push_ring(&mut positions, i, radius);
    }
    let strips = n - usize::from(!closed);
    for i in 0..strips {
        push_strip(&mut indices, ring(i), ring((i + 1) % n), true);
    }

    match inner_radius {
        Some(inner) => {
            // Bore rings follow the outer rings, same sample order.
            let bore = |i: usize| ring(n + i);
            for i in 0..n {
                push_ring(&mut positions, i, inner);
            }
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
