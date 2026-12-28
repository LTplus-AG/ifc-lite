// SPDX-License-Identifier: MPL-2.0

//! Split a host wall at nearby endpoints before cutting interior crossings.

use super::{closest_point_on_segment, Seg};

pub(super) fn split_at_endpoints(
    segments: &mut Vec<Seg>,
    vertices: &[[f64; 2]],
    snap_sq: f64,
    input_count: usize,
) {
    // Each split reuses an existing endpoint. Their sorted order never
    // changes, even when a later sweep needs to split a second host.
    let mut endpoints: Vec<_> = segments.iter().flat_map(|s| [s.a, s.b]).collect();
    endpoints.sort_unstable();
    endpoints.dedup();

    for _ in 0..(input_count * 5).max(50) {
        let mut changed = false;
        for &id in &endpoints {
            let p = vertices[id];
            for i in 0..segments.len() {
                let host = segments[i];
                if host.a == id || host.b == id {
                    continue;
                }
                let Some((proj, t)) =
                    closest_point_on_segment(p, vertices[host.a], vertices[host.b])
                else {
                    continue;
                };
                let dx = proj[0] - p[0];
                let dy = proj[1] - p[1];
                if dx * dx + dy * dy > snap_sq || !(1e-6..=1.0 - 1e-6).contains(&t) {
                    continue;
                }
                // The new pieces inherit the host wall’s source and thickness.
                segments[i].b = id;
                segments.push(Seg { a: id, ..host });
                changed = true;
                // Split at most one host per endpoint in each sweep.
                break;
            }
        }
        if !changed {
            break;
        }
    }
}
