// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A necessary condition for disjoint solids: they must fit inside the union
//! of their boxes. Overlapping boxes alone say nothing about solid overlap.
use crate::model::{EntityAabb, EntityFingerprint};
use crate::split_geometry::{box_intersection, box_volume};

/// Both callers have checked the configured piece limit, boxes and volumes.
pub(super) fn volumes_fit<R>(pieces: &[&EntityFingerprint<R>], tolerance: f64) -> bool {
    // Even with zero user tolerance, subtracting translated coordinates
    // (e.g. 101.6 - 100) can lose a few ulps. Do not infer overlap from that.
    let factor = 1.0 + tolerance + 64.0 * f64::EPSILON;
    let mut boxes = Vec::with_capacity(pieces.len());
    let mut total = 0.0;
    let mut capacity = 0.0;
    let mut overlapping = false;
    for p in pieces {
        let a = p.aabb.as_ref().unwrap();
        let volume = p.volume.unwrap();
        let size = box_volume(a);
        if volume > size * factor {
            return false;
        }
        for (&b, other) in boxes.iter().zip(pieces) {
            let shared = box_intersection(a, b);
            overlapping |= shared > 0.0;
            let pair = size + box_volume(b) - shared;
            if volume + other.volume.unwrap() > pair * factor {
                return false;
            }
        }
        boxes.push(a);
        capacity += size;
        total += volume;
    }
    if pieces.len() == 2 {
        return true; // The pair was the whole group.
    }
    if overlapping {
        capacity = union_volume(&boxes);
    }
    total <= capacity * factor
}

/// Exact axis-aligned union by slabs. Within each X slab, sweep Y and
/// accumulate covered Z intervals once, regardless of overlap multiplicity.
fn union_volume(boxes: &[&EntityAabb]) -> f64 {
    let edges = |axis: usize| {
        let mut values: Vec<_> = boxes.iter().flat_map(|b| [b.min[axis], b.max[axis]]).collect();
        values.sort_unstable_by(f64::total_cmp);
        values.dedup();
        values
    };
    let xs = edges(0);
    let zs = edges(2);
    let index = |z| zs.partition_point(|&v| v < z);
    let mut events = Vec::with_capacity(2 * boxes.len());
    for b in boxes {
        let range = index(b.min[2])..index(b.max[2]);
        events.push((b.min[1], b, range.clone(), 1));
        events.push((b.max[1], b, range, -1));
    }
    events.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut counts = vec![0_i32; zs.len()];
    let mut volume = 0.0;
    for x in xs.windows(2) {
        let mut area = 0.0;
        let mut length = 0.0;
        let mut last = events[0].0;
        for (y, b, range, delta) in &events {
            if b.min[0] > x[0] || b.max[0] < x[1] || b.min[1] >= b.max[1] {
                continue;
            }
            area += (y - last) * length;
            last = *y;
            for i in range.clone() {
                counts[i] += *delta;
                if counts[i] == 0 || (counts[i] == 1 && *delta == 1) {
                    length += f64::from(*delta) * (zs[i + 1] - zs[i]);
                }
            }
        }
        volume += (x[1] - x[0]) * area;
    }
    volume
}
