// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_geometry::{cmp_f64_nan_last, space_portal::SpacePortal, Mesh};

use crate::door_topology::opening_portal;

const RUN_BINS: usize = 10;
const MAX_DROP: f64 = 0.20; // One typical stair riser, in metres.
const SEAM_TOLERANCE: f64 = 0.001; // Allow small mesh seams without bridging a missing tread.

pub(super) fn rising_run(parts: &[Mesh]) -> Option<(SpacePortal, [f64; 2])> {
    let fit = opening_portal(parts)?;
    let perpendicular = SpacePortal {
        across: [-fit.across[1], fit.across[0]],
        width: fit.depth,
        depth: fit.width,
        ..fit
    };
    [fit, perpendicular]
        .into_iter()
        .filter_map(|axis| rising_profile(parts, axis).map(|heights| (axis, heights)))
        .reduce(|best, next| {
            let rise = |[a, b]: [f64; 2]| (b - a).abs();
            if rise(next.1) > rise(best.1) {
                next
            } else {
                best
            }
        })
}

type SectionPoint = [f64; 2]; // distance along the run, elevation
type SectionSegment = [SectionPoint; 2];

fn center_section(parts: &[Mesh], axis: SpacePortal) -> Option<Vec<SectionSegment>> {
    let mut segments = Vec::new();
    let [x, y] = axis.across;
    for mesh in parts {
        let offset: [f64; 2] = std::array::from_fn(|i| mesh.origin[i] - axis.center[i]);
        for face in mesh.indices.chunks_exact(3) {
            let mut triangle = [[0.; 3]; 3];
            for (point, &index) in triangle.iter_mut().zip(face) {
                let start = index as usize * 3;
                let xyz = mesh.positions.get(start..start + 3)?;
                let dx = f64::from(xyz[0]) + offset[0];
                let dy = f64::from(xyz[1]) + offset[1];
                *point = [
                    x * dx + y * dy,
                    -y * dx + x * dy,
                    f64::from(xyz[2]) + mesh.origin[2],
                ];
            }
            let mut section = [[0.; 2]; 3];
            let mut count = 0;
            for i in 0..3 {
                let [start, side, low] = triangle[i];
                let [end, other_side, high] = triangle[(i + 1) % 3];
                if side == 0.0 {
                    section[count] = [start, low];
                } else if side * other_side < 0.0 {
                    let t = side / (side - other_side);
                    section[count] = [start + t * (end - start), low + t * (high - low)];
                } else {
                    continue;
                }
                count += 1;
            }
            let edge_count = if count == 3 {
                3
            } else {
                count.saturating_sub(1)
            };
            for i in 0..edge_count {
                let a = section[i];
                let b = section[(i + 1) % count];
                segments.push(if a[0] <= b[0] { [a, b] } else { [b, a] });
            }
        }
    }
    Some(segments)
}

fn rising_profile(parts: &[Mesh], axis: SpacePortal) -> Option<[f64; 2]> {
    // Sample the straight center section. A switchback can legitimately lose
    // both endpoints: the plan projection alone can join different flights.
    let mut segments = center_section(parts, axis)?;
    segments.sort_unstable_by(|a, b| cmp_f64_nan_last(a[0][0], b[0][0]));
    let half = axis.width / 2.0;
    let end_band = (axis.width * 0.05).min(0.10);
    let mut bins = [f64::NEG_INFINITY; RUN_BINS];
    let mut heights = [f64::NEG_INFINITY; 2];
    let mut covered = -half + end_band;
    let bin_width = axis.width / RUN_BINS as f64;
    for segment @ [[start, _], [end, _]] in segments {
        if covered < half - end_band && start > covered + SEAM_TOLERANCE {
            return None;
        }
        covered = covered.max(end);
        // Bin the slice vertices and edge crossings. A single long ramp face
        // still covers the interior bins even when its only vertices are at the ends.
        for (i, height) in bins.iter_mut().enumerate() {
            let lower = -half + i as f64 * bin_width - SEAM_TOLERANCE;
            *height = height.max(band_height(
                segment,
                lower,
                lower + bin_width + 2.0 * SEAM_TOLERANCE,
            ));
        }
        heights[0] = heights[0].max(band_height(segment, f64::NEG_INFINITY, -half + end_band));
        heights[1] = heights[1].max(band_height(segment, half - end_band, f64::INFINITY));
    }
    if covered < half - end_band
        || heights
            .iter()
            .chain(&bins)
            .any(|height| !height.is_finite())
        || (heights[1] - heights[0]).abs() < 0.15
    {
        return None;
    }
    if heights[0] > heights[1] {
        bins.reverse();
    }
    let mut peak = heights[0].min(heights[1]);
    for height in bins.into_iter().chain([heights[0].max(heights[1])]) {
        if height < peak - MAX_DROP {
            return None;
        }
        peak = peak.max(height);
    }
    Some(heights)
}

fn band_height([[start, low], [end, high]]: SectionSegment, min: f64, max: f64) -> f64 {
    if end < min || start > max {
        f64::NEG_INFINITY
    } else if start == end {
        low.max(high)
    } else {
        let along = if low > high {
            start.max(min)
        } else {
            end.min(max)
        };
        low + (along - start) / (end - start) * (high - low)
    }
}
