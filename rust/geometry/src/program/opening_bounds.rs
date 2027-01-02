// SPDX-License-Identifier: MPL-2.0
//! Source-free per-frame AABB calculation; preserves world/RTC arithmetic.
use crate::math::aabb::Aabb3;
use crate::router::transforms::WorldFrame;
use crate::{Mesh, Point3};
use nalgebra::Matrix4;

/// The bounds of `mesh` once placed by `placement_transform`, in `frame`.
///
/// Every vertex is placed and the box taken of the result. Placing the eight
/// corners of the item-frame box instead gives a box of a box: for an item
/// turned in its own frame and turned back by its placement (a solid whose
/// Position undoes its wall's rotation) that box is larger than the opening,
/// and an axis-aligned opening is cut by its bounds.
pub(crate) fn evaluate(
    mesh: &Mesh,
    placement_transform: &Matrix4<f64>,
    frame: WorldFrame,
) -> (Point3<f64>, Point3<f64>) {
    // Mapped items can carry a large f64 origin that must be folded in before
    // the element placement, or the cutter box lands near zero.
    let place = |local: &[f32]| {
        placement_transform.transform_point(&Point3::new(
            local[0] as f64 + mesh.origin[0],
            local[1] as f64 + mesh.origin[1],
            local[2] as f64 + mesh.origin[2],
        ))
    };
    // An empty mesh keeps its historical bounds: the placed item origin.
    let origin = [0.0f32; 3];
    let vertices = if mesh.is_empty() { &origin[..] } else { &mesh.positions[..] };
    let placed = Aabb3::from_points(vertices.chunks_exact(3).map(|vertex| place(vertex).coords.into()));
    let (world_min, world_max) = (Point3::from(placed.min), Point3::from(placed.max));

    // Match the host mesh's RTC frame. A raw item rebased by the model RTC
    // before narrowing (#5698) is already RTC-relative: subtracting it again
    // moved the cutter box one RTC away and dropped the cut.
    let rtc = frame.pending_rtc_offset(mesh);
    let rtc_min = Point3::new(
        world_min.x - rtc.0,
        world_min.y - rtc.1,
        world_min.z - rtc.2,
    );
    let rtc_max = Point3::new(
        world_max.x - rtc.0,
        world_max.y - rtc.1,
        world_max.z - rtc.2,
    );

    (rtc_min, rtc_max)
}

#[cfg(test)]
#[path = "opening_bounds_tests.rs"]
mod tests;
