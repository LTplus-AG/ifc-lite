// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use nalgebra::Vector3;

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
) -> Result<[f64; 2], PortalRefusal> {
    // Only the jamb bands carry the cut host faces. Anything else inside the
    // opening's width (an inboard return, say) is not a doorway face.
    let jamb = portal.width / 2.0;
    let across_limit = portal.depth / 2.0 + SPATIAL_PROBE_SURFACE_EPS_M;
    let height_limit = portal.height / 2.0 + SPATIAL_PROBE_SURFACE_EPS_M;
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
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
            // A jamb faces along the doorway's width. The host's broad
            // faces and the opening head cannot establish its cut depth.
            if along_normal.abs() <= depth_normal.abs().max(normal.z.abs()) {
                continue;
            }
            for point in [a, b, c] {
                let [dx, dy, dz] = std::array::from_fn(|i| point[i] + offset[i]);
                let along = (x * dx + y * dy).abs();
                let across = x * dy - y * dx;
                if along >= jamb - SPATIAL_PROBE_SURFACE_EPS_M
                    && along <= jamb + SPATIAL_PROBE_JAMB_MARGIN_M
                    && across.abs() <= across_limit
                    && dz.abs() <= height_limit
                {
                    low = low.min(across);
                    high = high.max(across);
                }
            }
        }
    }
    // The faces need not straddle the cutter's centre: an opening can
    // straddle a host face (as in the Archicad fixture) or lie mostly
    // outside the host. The caller clears from between the faces.
    if high - low > SPATIAL_PROBE_SURFACE_EPS_M {
        Ok([low, high])
    } else {
        Err(PortalRefusal::UnavailableHostGeometry)
    }
}

pub(super) fn require_clearance(
    host: &[Mesh],
    segments: impl Iterator<Item = [[f64; 3]; 2]>,
    budget: &mut usize,
) -> Result<(), PortalRefusal> {
    for segment in segments {
        for mesh in host {
            let local = segment.map(|point| Vector3::from(point) - Vector3::from(mesh.origin));
            for indices in mesh.indices.chunks_exact(3) {
                *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
                let triangle = [
                    vertex(mesh, indices[0])?,
                    vertex(mesh, indices[1])?,
                    vertex(mesh, indices[2])?,
                ];
                if segment_hits_triangle(local, triangle) {
                    return Err(PortalRefusal::BlockedAperture);
                }
            }
        }
    }
    Ok(())
}

/// Whether a segment touches a triangle, both in the common frame.
pub(crate) fn segment_touches(segment: [[f64; 3]; 2], corners: [[f64; 3]; 3]) -> bool {
    segment_hits_triangle(segment.map(Vector3::from), corners.map(Vector3::from))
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

fn segment_hits_triangle(segment: [Vector3<f64>; 2], tri: [Vector3<f64>; 3]) -> bool {
    let [a, b, c] = tri;
    let Some(normal) = (b - a).cross(&(c - a)).try_normalize(0.0) else {
        return false;
    };
    let [start, end] = segment.map(|point| normal.dot(&(point - a)));
    if start.min(end) > SPATIAL_PROBE_SURFACE_EPS_M || start.max(end) < -SPATIAL_PROBE_SURFACE_EPS_M {
        return false;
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
            return false;
        }
        if start < 0.0 {
            low = f64::max(low, start / (start - end));
        } else if end < 0.0 {
            high = f64::min(high, start / (start - end));
        }
    }
    low <= high
}
