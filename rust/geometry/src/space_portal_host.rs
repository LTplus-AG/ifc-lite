// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use nalgebra::Vector3;

use super::PortalRefusal;
use crate::{math::tol::SPATIAL_PROBE_SURFACE_EPS_M, Mesh};

pub(super) fn require_clearance<'a>(
    host: &[Mesh],
    segments: impl Iterator<Item = &'a [[f64; 3]; 2]>,
    budget: &mut usize,
) -> Result<(), PortalRefusal> {
    if host.is_empty() {
        return Err(PortalRefusal::UnavailableHostGeometry);
    }
    for segment in segments {
        for mesh in host {
            if mesh.indices.is_empty()
                || !mesh.indices.len().is_multiple_of(3)
                || !mesh.positions.len().is_multiple_of(3)
                || mesh.origin.iter().any(|value| !value.is_finite())
            {
                return Err(PortalRefusal::UnavailableHostGeometry);
            }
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
