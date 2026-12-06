// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use nalgebra::Vector3;
use smallvec::SmallVec;

use super::{PortalRefusal, SpacePortal};
use crate::{
    math::tol::{SPATIAL_PROBE_JAMB_MARGIN_M, SPATIAL_PROBE_SURFACE_EPS_M},
    Mesh,
};

pub(super) fn aperture_faces(
    host: &[Mesh],
    portal: &SpacePortal,
    [x, y]: [f64; 2],
    budget: &mut usize,
) -> Result<Option<[f64; 2]>, PortalRefusal> {
    // Only the jamb bands carry the cut host faces. Anything else inside the
    // opening's width (an inboard return, say) is not a doorway face.
    let jamb = portal.width / 2.0;
    let across_limit = portal.depth / 2.0 + SPATIAL_PROBE_SURFACE_EPS_M;
    let height_limit = portal.height / 2.0 + SPATIAL_PROBE_SURFACE_EPS_M;
    let mut reveals = Vec::new();
    let (mut skin_low, mut skin_high) = (f64::INFINITY, f64::NEG_INFINITY);
    for mesh in host {
        if mesh.indices.is_empty()
            || !mesh.indices.len().is_multiple_of(3)
            || !mesh.positions.len().is_multiple_of(3)
            || mesh.origin.iter().any(|value| !value.is_finite())
        {
            return Err(PortalRefusal::UnavailableHostGeometry);
        }
        let offset = std::array::from_fn::<_, 3, _>(|i| mesh.origin[i] - portal.center[i]);
        for face in mesh.indices.chunks_exact(3) {
            *budget = budget.checked_sub(3).ok_or(PortalRefusal::WorkLimit)?;
            let [a, b, c] = [vertex(mesh, face[0])?, vertex(mesh, face[1])?, vertex(mesh, face[2])?];
            let normal = (b - a).cross(&(c - a));
            let along_normal = x * normal.x + y * normal.y;
            let depth_normal = x * normal.y - y * normal.x;
            let triangle = [a, b, c].map(|point| {
                let [dx, dy, dz] = std::array::from_fn(|i| point[i] + offset[i]);
                [x * dx + y * dy, x * dy - y * dx, dz]
            });
            // A jamb faces along the aperture width. The planar void-cut
            // fallback may leave only the cut edges of the host skins.
            if along_normal.abs() <= depth_normal.abs().max(normal.z.abs()) {
                if depth_normal.abs() > along_normal.abs().max(normal.z.abs()) {
                    for depth in skin_edge_depths(triangle, jamb, height_limit, across_limit) {
                        skin_low = skin_low.min(depth);
                        skin_high = skin_high.max(depth);
                    }
                }
                continue;
            }
            let section = clip(&clip(&triangle, 2, -height_limit, 1.0), 2, height_limit, -1.0);
            let section = clip(&clip(&section, 1, -across_limit, 1.0), 1, across_limit, -1.0);
            for sign in [-1.0, 1.0] {
                let at_jamb = clip(
                    &clip(&section, 0, sign * jamb - SPATIAL_PROBE_JAMB_MARGIN_M, 1.0),
                    0,
                    sign * jamb + SPATIAL_PROBE_JAMB_MARGIN_M,
                    -1.0,
                );
                if at_jamb.is_empty() {
                    continue;
                }
                let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
                for &[along, depth, _] in &at_jamb {
                    lo = [lo[0].min(along), lo[1].min(depth)];
                    hi = [hi[0].max(along), hi[1].max(depth)];
                }
                let edge = sign * jamb;
                reveals.push(((lo[0] - edge).max(edge - hi[0]).max(0.0), lo[1], hi[1]));
            }
        }
    }
    // Select the closest reveal surfaces before taking their depth range.
    // This keeps tapered reveals and excludes separate returns farther inboard.
    let closest_jamb = reveals.iter().map(|reveal| reveal.0).fold(f64::INFINITY, f64::min);
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for (_, from, to) in reveals.into_iter().filter(|reveal| reveal.0 <= closest_jamb + SPATIAL_PROBE_SURFACE_EPS_M) {
        low = low.min(from);
        high = high.max(to);
    }
    // The faces need not straddle the cutter's centre: an opening can
    // straddle a host face (as in the Archicad fixture) or lie mostly
    // outside the host. The caller clears from between the faces.
    if high - low <= SPATIAL_PROBE_SURFACE_EPS_M {
        (low, high) = (skin_low, skin_high);
    }
    Ok((high - low > SPATIAL_PROBE_SURFACE_EPS_M).then_some([low, high]))
}

fn skin_edge_depths(
    triangle: [[f64; 3]; 3],
    jamb: f64,
    height_limit: f64,
    depth_limit: f64,
) -> impl Iterator<Item = f64> {
    let eps = SPATIAL_PROBE_SURFACE_EPS_M;
    (0..3).filter_map(move |index| {
        let [a, b, outside] = std::array::from_fn(|offset| triangle[(index + offset) % 3]);
        let sign = a[0].signum();
        // A vertical edge at the fitted jamb with the face extending into
        // the wall. Edges running across the hole cannot locate the skins.
        ((a[0].abs() - jamb).abs() <= eps
            && (b[0] - a[0]).abs() <= eps
            && (b[1] - a[1]).abs() <= eps
            && outside[0] * sign > jamb + eps
            && a[2].min(b[2]) <= height_limit
            && a[2].max(b[2]) >= -height_limit
            && a[1].abs() <= depth_limit)
            .then_some(a[1])
    })
}

/// Project all contacts through the aperture onto the width axis at the
/// three clearance heights. An obstacle between two probe lanes still
/// splits the clear interval.
pub(super) fn clear_lanes(
    host: &[Mesh],
    portal: &SpacePortal,
    [x, y]: [f64; 2],
    [near, far]: [f64; 2],
    budget: &mut usize,
) -> Result<[f64; 3], PortalRefusal> {
    let half = portal.width / 2.0;
    let mut obstructions = Vec::new();
    for mesh in host {
        let offset = Vector3::from(mesh.origin) - Vector3::from(portal.center);
        for indices in mesh.indices.chunks_exact(3) {
            *budget = budget.checked_sub(3).ok_or(PortalRefusal::WorkLimit)?;
            let triangle = [vertex(mesh, indices[0])?, vertex(mesh, indices[1])?, vertex(mesh, indices[2])?]
                .map(|point| {
                    let p = point + offset;
                    [x * p.x + y * p.y, x * p.y - y * p.x, p.z]
                });
            let depths = clip(&clip(&triangle, 1, near, 1.0), 1, far, -1.0);
            if depths.is_empty() {
                continue;
            }
            for level in [-0.25, 0.0, 0.25] {
                let z = level * portal.height;
                let eps = SPATIAL_PROBE_SURFACE_EPS_M;
                let section = clip(&clip(&depths, 2, z - eps, 1.0), 2, z + eps, -1.0);
                let (lo, hi) = section.into_iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), point| {
                    (lo.min(point[0]), hi.max(point[0]))
                });
                if lo <= hi && hi >= -half && lo <= half {
                    obstructions.push([(lo - eps).max(-half), (hi + eps).min(half)]);
                }
            }
        }
    }
    obstructions.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]));
    let mut longest = [-half, -half];
    let mut start = -half;
    for [lo, hi] in obstructions.into_iter().chain([[half, half]]) {
        if lo - start > longest[1] - longest[0] {
            longest = [start, lo];
        }
        start = start.max(hi);
    }
    let width = longest[1] - longest[0];
    if width < half {
        return Err(PortalRefusal::BlockedAperture);
    }
    Ok([0.25, 0.5, 0.75].map(|fraction| (longest[0] + fraction * width) / portal.width))
}

fn clip(polygon: &[[f64; 3]], axis: usize, limit: f64, sign: f64) -> SmallVec<[[f64; 3]; 8]> {
    let mut output = SmallVec::new();
    let Some(&last) = polygon.last() else { return output };
    let mut previous = last;
    for &point in polygon {
        let a = sign * (previous[axis] - limit);
        let b = sign * (point[axis] - limit);
        if (a < 0.0) != (b < 0.0) {
            let fraction = a / (a - b);
            output.push(std::array::from_fn(|i| previous[i] + fraction * (point[i] - previous[i])));
        }
        if b >= 0.0 {
            output.push(point);
        }
        previous = point;
    }
    output
}

/// First face encountered from inside the host on this station's line.
pub(super) fn wall_face(
    path: [[f64; 3]; 2],
    mesh: &Mesh,
    budget: &mut usize,
) -> Result<Option<[f64; 3]>, PortalRefusal> {
    let local = path.map(|p| Vector3::from(p) - Vector3::from(mesh.origin));
    let mut first_face: Option<f64> = None;
    for indices in mesh.indices.chunks_exact(3) {
        *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
        let triangle = [vertex(mesh, indices[0])?, vertex(mesh, indices[1])?, vertex(mesh, indices[2])?];
        if let Some([hit, _]) = segment_triangle_interval(local, triangle) {
            first_face = Some(first_face.map_or(hit, |prior| prior.min(hit)));
        }
    }
    Ok(first_face.map(|hit| std::array::from_fn(|axis| path[0][axis] + hit * (path[1][axis] - path[0][axis]))))
}

/// Whether a segment touches a triangle, both in the common frame.
pub(crate) fn segment_touches(segment: [[f64; 3]; 2], corners: [[f64; 3]; 3]) -> bool {
    segment_triangle_interval(segment.map(Vector3::from), corners.map(Vector3::from)).is_some()
}

fn vertex(mesh: &Mesh, index: u32) -> Result<Vector3<f64>, PortalRefusal> {
    let xyz = mesh.positions.chunks_exact(3).nth(index as usize);
    match xyz {
        Some(xyz) if xyz.iter().all(|value| value.is_finite()) => {
            Ok(Vector3::new(xyz[0].into(), xyz[1].into(), xyz[2].into()))
        }
        _ => Err(PortalRefusal::UnavailableHostGeometry),
    }
}

fn segment_triangle_interval(segment: [Vector3<f64>; 2], tri: [Vector3<f64>; 3]) -> Option<[f64; 2]> {
    let [a, b, c] = tri;
    let normal = (b - a).cross(&(c - a)).try_normalize(0.0)?;
    let [start, end] = segment.map(|point| normal.dot(&(point - a)));
    if start.min(end) > SPATIAL_PROBE_SURFACE_EPS_M || start.max(end) < -SPATIAL_PROBE_SURFACE_EPS_M {
        return None;
    }
    let (mut low, mut high) = (0.0, 1.0);
    if start.abs().max(end.abs()) > SPATIAL_PROBE_SURFACE_EPS_M {
        let crossing = (start / (start - end)).clamp(0.0, 1.0);
        (low, high) = (crossing, crossing);
    }
    // Clip the crossing (or coplanar segment) against the three triangle
    // edges. Endpoint and edge contact both obstruct the aperture.
    for (from, to) in [(a, b), (b, c), (c, a)] {
        let inward = normal.cross(&(to - from)).normalize();
        let [start, end] = segment.map(|point| inward.dot(&(point - from)) + SPATIAL_PROBE_SURFACE_EPS_M);
        if start.max(end) < 0.0 {
            return None;
        }
        if start < 0.0 {
            low = f64::max(low, start / (start - end));
        } else if end < 0.0 {
            high = f64::min(high, start / (start - end));
        }
    }
    (low <= high).then_some([low, high])
}
