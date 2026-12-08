// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_geometry::{
    cmp_f64_nan_last,
    space_portal::{PortalRefusal, SpacePortal},
    Mesh,
};

use crate::door_topology::plan_fit;

const MIN_RUN_BINS: usize = 10;
const MAX_RUN_BINS: usize = 512;
// Metres. Longer bins would let one bin hide a storey-height step between touching slabs.
const MAX_BIN_WIDTH: f64 = 0.30;
const MAX_DROP: f64 = 0.20; // One typical stair riser, in metres.
const MAX_SLOPE: f64 = 1.0; // Metres of rise per metre of run (45 degrees).
const MAX_RISER: f64 = 0.25; // Metres of extra rise for a discrete tread at a bin boundary.
const END_HEIGHT_TOLERANCE: f64 = 0.40; // Metres for body thickness and end-band sampling.
const SEAM_TOLERANCE: f64 = 0.001; // Allow small mesh seams without bridging a missing tread.

pub(super) fn rising_run(
    parts: &[Mesh],
    budget: &mut usize,
) -> Result<Option<(SpacePortal, [f64; 2])>, PortalRefusal> {
    // Not a door-shaped fit: a near-square ramp is valid, and the rising
    // section below decides which plan axis is the run.
    let Some(fit) = plan_fit(parts) else {
        return Ok(None);
    };
    let perpendicular = SpacePortal {
        across: [-fit.across[1], fit.across[0]],
        width: fit.depth,
        depth: fit.width,
        ..fit
    };
    let mut best = None;
    let mut best_rise = 0.0;
    for axis in [fit, perpendicular] {
        let Some(section) = center_section(parts, axis, budget)? else {
            return Ok(None);
        };
        if let Some(heights) = rising_profile(section, axis.width, budget)? {
            let rise = (heights[1] - heights[0]).abs();
            if rise > best_rise {
                best_rise = rise;
                best = Some((axis, heights));
            }
        }
    }
    Ok(best)
}

type SectionPoint = [f64; 2]; // distance along the run, elevation
type SectionSegment = [SectionPoint; 2];

struct CenterSection {
    segments: Vec<SectionSegment>,
    min_z: f64,
    max_z: f64,
}

fn center_section(
    parts: &[Mesh],
    axis: SpacePortal,
    budget: &mut usize,
) -> Result<Option<CenterSection>, PortalRefusal> {
    let mut segments = Vec::new();
    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    let [x, y] = axis.across;
    for mesh in parts {
        let offset: [f64; 2] = std::array::from_fn(|i| mesh.origin[i] - axis.center[i]);
        for face in mesh.indices.chunks_exact(3) {
            *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
            let mut triangle = [[0.; 3]; 3];
            for (point, &index) in triangle.iter_mut().zip(face) {
                let start = index as usize * 3;
                let Some(xyz) = mesh.positions.get(start..start + 3) else {
                    return Ok(None);
                };
                let dx = f64::from(xyz[0]) + offset[0];
                let dy = f64::from(xyz[1]) + offset[1];
                let z = f64::from(xyz[2]) + mesh.origin[2];
                min_z = min_z.min(z);
                max_z = max_z.max(z);
                *point = [x * dx + y * dy, -y * dx + x * dy, z];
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
    Ok(Some(CenterSection {
        segments,
        min_z,
        max_z,
    }))
}

fn rising_profile(
    section: CenterSection,
    width: f64,
    budget: &mut usize,
) -> Result<Option<[f64; 2]>, PortalRefusal> {
    // Sample the straight center section. A switchback can legitimately lose
    // both endpoints: the plan projection alone can join different flights.
    let CenterSection {
        mut segments,
        min_z,
        max_z,
    } = section;
    segments.sort_unstable_by(|a, b| cmp_f64_nan_last(a[0][0], b[0][0]));
    let half = width / 2.0;
    let end_band = (width * 0.05).min(0.10);
    // A run too long for MAX_RUN_BINS bins of MAX_BIN_WIDTH is refused, not
    // sampled with wider bins that could hide a storey step.
    if !(width <= MAX_BIN_WIDTH * MAX_RUN_BINS as f64) {
        return Ok(None);
    }
    let bin_count = ((width / MAX_BIN_WIDTH).ceil() as usize).clamp(MIN_RUN_BINS, MAX_RUN_BINS);
    let mut bins = vec![f64::NEG_INFINITY; bin_count];
    let mut heights = [f64::NEG_INFINITY; 2];
    let mut covered = -half + end_band;
    let bin_width = width / bin_count as f64;
    for &segment @ [[start, _], [end, _]] in &segments {
        if covered < half - end_band && start > covered + SEAM_TOLERANCE {
            return Ok(None);
        }
        covered = covered.max(end);
        // Bin the slice vertices and edge crossings. A single long ramp face
        // still covers the interior bins even when its only vertices are at the ends.
        // Only the bins this segment overlaps can take a height from it.
        let first = (((start + half) / bin_width).floor().max(1.0) as usize - 1).min(bin_count);
        let last = (((end + half) / bin_width).ceil().max(0.0) as usize + 1).min(bin_count);
        for (i, height) in bins.iter_mut().enumerate().take(last).skip(first) {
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
        return Ok(None);
    }
    let reversed = heights[0] > heights[1];
    if reversed {
        bins.reverse();
    }
    let lower = heights[0].min(heights[1]);
    let upper = heights[0].max(heights[1]);
    // The upper envelope alone can follow just the top flight of a stacked stair.
    if lower - min_z > END_HEIGHT_TOLERANCE || max_z - upper > END_HEIGHT_TOLERANCE {
        return Ok(None);
    }
    let max_rise = bin_width * MAX_SLOPE + MAX_RISER;
    let mut peak = lower;
    let mut previous = lower;
    for height in bins.into_iter().chain([upper]) {
        if height < peak - MAX_DROP || height - previous > max_rise {
            return Ok(None);
        }
        peak = peak.max(height);
        previous = height;
    }
    if !walking_surface_is_continuous(&segments, reversed, budget)? {
        return Ok(None);
    }
    Ok(Some(heights))
}

/// Check the upper section immediately before and after each segment endpoint.
/// The upper envelope can only jump at an endpoint. Sweeping the segments
/// keeps the work local to the geometry present at each transition.
fn walking_surface_is_continuous(
    segments: &[SectionSegment],
    reversed: bool,
    budget: &mut usize,
) -> Result<bool, PortalRefusal> {
    let mut crossings = Vec::new();
    let mut remaining = segments.iter().filter(|segment| segment[0][0] < segment[1][0]).peekable();
    for &[[start, _], [end, _]] in remaining.clone() {
        *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
        crossings.extend([start, end]);
    }
    crossings.sort_unstable_by(|a, b| cmp_f64_nan_last(*a, *b));
    crossings.dedup();
    let mut active: Vec<SectionSegment> = Vec::new();
    for x in crossings {
        while remaining.peek().is_some_and(|segment| segment[0][0] <= x + SEAM_TOLERANCE) {
            active.extend(remaining.next().copied());
        }
        let mut before = f64::NEG_INFINITY;
        let mut after = f64::NEG_INFINITY;
        *budget = budget.checked_sub(active.len()).ok_or(PortalRefusal::WorkLimit)?;
        active.retain(|&segment @ [[start, _], [end, _]]| {
            if end < x - SEAM_TOLERANCE {
                return false;
            }
            if start <= x && end >= x {
                let z = section_elevation(segment, x);
                if start < x {
                    before = before.max(z);
                }
                if end > x {
                    after = after.max(z);
                }
            }
            true
        });
        let (lower, upper) = if reversed { (after, before) } else { (before, after) };
        let step_limit = MAX_RISER + SEAM_TOLERANCE;
        if upper.is_finite() && upper - lower > step_limit {
            let lower = approach_height_across_seam(&active, x, reversed, lower, budget)?;
            if lower.is_finite() && upper - lower > step_limit {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// A narrow gap can expose a lower base even though a tread reaches the seam.
/// Use an exposed tread endpoint. When another surface covers the endpoint
/// or continues it toward the transition, use the actual upper section.
fn approach_height_across_seam(
    active: &[SectionSegment],
    x: f64,
    reversed: bool,
    mut height: f64,
    budget: &mut usize,
) -> Result<f64, PortalRefusal> {
    const JOIN_TOLERANCE: f64 = 1e-7; // Rounding when a shared edge is sliced from both faces.
    let (endpoint, direction) = if reversed { (0, -1.0) } else { (1, 1.0) };
    for segment in active {
        *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
        let [edge, z] = segment[endpoint];
        let gap = direction * (x - edge);
        if gap <= 0.0 || gap > SEAM_TOLERANCE || z <= height {
            continue;
        }
        let mut covered_or_joined = false;
        for &other in active {
            *budget = budget.checked_sub(1).ok_or(PortalRefusal::WorkLimit)?;
            let near = direction * (other[1 - endpoint][0] - edge);
            let far = direction * (other[endpoint][0] - edge);
            if near > JOIN_TOLERANCE || far < -JOIN_TOLERANCE {
                continue;
            }
            let surface = section_elevation(other, edge.clamp(other[0][0], other[1][0]));
            let covers = surface > z + JOIN_TOLERANCE;
            let joins = far > JOIN_TOLERANCE && surface >= z - JOIN_TOLERANCE;
            if covers || joins {
                covered_or_joined = true;
                break;
            }
        }
        if !covered_or_joined {
            height = z;
        }
    }
    Ok(height)
}

fn section_elevation([[start, low], [end, high]]: SectionSegment, along: f64) -> f64 {
    low + (high - low) * (along - start) / (end - start)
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
