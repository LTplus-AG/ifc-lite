// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::profiles::ParametricProfileSpec;
use crate::gpu_parametric_wire::{is_affine_invertible_f32, mat4_to_affine3x4, GpuParametricKind};
use crate::math::{geom2d::segments_intersect, v2::point_in_polygon};
use crate::profile::Profile2D;
use nalgebra::{Matrix4, Vector3};

/// The CPU rounds item positions before scaling to metres and placing the
/// product. The GPU rounds the rebased profile and the composed affine. Check
/// both frames: model RTC can cancel the output translation while the CPU
/// still loses thickness to its earlier file-unit roundings.
pub(super) fn precision_allows_extrusion(
    profile: &Matrix4<f64>,
    item: &Matrix4<f64>,
    placed: &Matrix4<f64>,
    half_extents: Vector3<f64>,
    widths: Vector3<f64>,
    unit_scale: f64,
) -> bool {
    // CPU extrusion transforms preserve index order under reflection. The
    // compute shader flips winding there, so this IFC element must use CPU.
    if !(placed.fixed_view::<3, 3>(0, 0).determinant() > 0.0)
        || !is_affine_invertible_f32(&mat4_to_affine3x4(placed))
    {
        return false;
    }
    let Some(profile_error) = local_rounding_bound(profile, half_extents, 1.0) else {
        return false;
    };
    let Some(item_error) = local_rounding_bound(item, half_extents, 3.0) else {
        return false;
    };
    let Some(placed_error) = local_rounding_bound(placed, half_extents, 1.0) else {
        return false;
    };
    // Each dimension is the difference of two independently rounded points.
    // Leave margin within the 0.1% volume tolerance for the cross terms.
    let relative_error = (profile_error + item_error + placed_error).component_div(&widths).sum();
    2.0 * relative_error < 0.0009
        && (unit_scale as f32).is_normal()
        && ((unit_scale as f32 as f64 / unit_scale) - 1.0).abs() <= f32::EPSILON as f64
}

fn local_rounding_bound(
    transform: &Matrix4<f64>,
    half_extents: Vector3<f64>,
    translation_rounds: f64,
) -> Option<Vector3<f64>> {
    let linear = transform.fixed_view::<3, 3>(0, 0).into_owned();
    let shift = transform.fixed_view::<3, 1>(0, 3);
    let terms = linear.abs() * half_extents;
    let extent = terms + shift.abs();
    if !extent.iter().all(|&axis| (axis as f32).is_finite()) {
        return None;
    }
    // Allow CPU vertex and transform roundings or the WGSL dot product,
    // including rounded affine coefficients. The split translation is added
    // last, so its magnitude only contributes to the final GPU rounding.
    let error = (terms * 6.0 + shift.abs() * translation_rounds) * f32::EPSILON as f64;
    Some(linear.try_inverse()?.abs() * error)
}

pub(super) fn parametric_widths(spec: &ParametricProfileSpec, depth: f64) -> Vector3<f64> {
    use GpuParametricKind::*;
    let [_, p1, p2, p3, _, p5, ..] = spec.params.map(f64::from);
    let (x, y) = match spec.kind {
        CircleHollow => (p1, p1),
        RectangleHollow | LShape | CShape => (p2, p2),
        IShape | UShape | TShape => (p2, p3),
        AsymmetricIShape => (p2, p3.min(p5)),
        _ => (spec.hx * 2.0, spec.hy * 2.0),
    };
    Vector3::new(x, y, depth)
}

type Ring = Vec<[f64; 2]>;

fn ring_edges(ring: &[[f64; 2]]) -> impl Iterator<Item = ([f64; 2], [f64; 2])> + '_ {
    ring.iter().copied().zip(ring.iter().copied().cycle().skip(1))
}

fn simple_ring(ring: &[[f64; 2]]) -> bool {
    for (i, (a, b)) in ring_edges(ring).enumerate() {
        if a == b {
            return false;
        }
        let c = ring[(i + 2) % ring.len()];
        // Adjacent edges may only share their endpoint. Backtracking on a
        // collinear edge overlaps it even though the pair is adjacent.
        if crate::math::geom2d::on_segment(a, b, c) || crate::math::geom2d::on_segment(b, c, a) {
            return false;
        }
        let end = if i == 0 { ring.len() - 1 } else { ring.len() };
        if ring_edges(ring).take(end).skip(i + 2).any(|(c, d)| segments_intersect(a, b, c, d)) {
            return false;
        }
    }
    true
}

/// Validate the actual f32 rings read by WGSL, including contacts created by
/// quantization. Point containment alone misses a hole edge crossing a concave
/// outer boundary and cannot detect holes crossing or nesting in other holes.
pub(super) fn profile_widths(profile: &Profile2D, cx: f64, cy: f64) -> Option<[f64; 2]> {
    let rings: Vec<Ring> = std::iter::once(&profile.outer).chain(&profile.holes).map(|ring| {
        ring.iter().map(|p| [((p.x - cx) as f32) as f64, ((p.y - cy) as f32) as f64]).collect()
    }).collect();
    let [outer, holes @ ..] = rings.as_slice() else { return None; };
    let mut area = 0.0;
    let (mut dx, mut dy) = (0.0, 0.0);
    for (i, ring) in rings.iter().enumerate() {
        if !simple_ring(ring) {
            return None;
        }
        let sign = if i == 0 { 1.0 } else { -1.0 };
        area += sign * crate::math::v2::polygon_area(ring).abs();
        for (a, b) in ring_edges(ring) {
            dx += (a[0] - b[0]).abs();
            dy += (a[1] - b[1]).abs();
        }
    }
    for (i, hole) in holes.iter().enumerate() {
        if !point_in_polygon(hole[0], outer)
            || rings[..=i].iter().enumerate().any(|(j, other)| {
                (j != 0
                    && (point_in_polygon(hole[0], other) || point_in_polygon(other[0], hole)))
                    || ring_edges(hole).any(|(a, b)| {
                        ring_edges(other).any(|(c, d)| segments_intersect(a, b, c, d))
                    })
            })
        {
            return None;
        }
    }
    // Filled area divided by half the boundary's directional variation is the
    // rectangle width giving the same first-order area sensitivity. Including
    // every hole boundary accounts for thin webs and walls around voids.
    (area > 0.0).then_some([2.0 * area / dy, 2.0 * area / dx])
}
