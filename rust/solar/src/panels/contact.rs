// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{PanelSpec, WorkBudget};

pub(super) struct AxisGrid {
    pub(super) count: f64,
    pub(super) stride: f64,
    pub(super) starts: Vec<f64>,
}

pub(super) fn axis_grid(span: f64, length: f64, spec: &PanelSpec) -> AxisGrid {
    let stride = length + spec.gap;
    let available = span - 2.0 * spec.margin - length;
    let tolerance = (stride * 1e-8).min(16.0 * f64::EPSILON * span);
    if available < -tolerance {
        return AxisGrid {
            count: 0.0,
            stride,
            starts: Vec::new(),
        };
    }
    let count = ((available + tolerance) / stride).floor() + 1.0;
    let slack = (available - (count - 1.0) * stride).max(0.0);
    let starts = if slack <= tolerance {
        vec![spec.margin]
    } else {
        vec![spec.margin + slack / 2.0, spec.margin, spec.margin + slack]
    };
    AxisGrid {
        count,
        stride,
        starts,
    }
}

type Segment = (f64, f64, f64, f64);

fn interval((x, y, dx, dy): Segment, vertical: bool) -> (f64, f64) {
    let (start, end) = if vertical { (y, y + dy) } else { (x, x + dx) };
    (start.min(end), start.max(end))
}

// Count overlapping pairs without enumerating them. A strip mesh may have
// quadratic overlap on one axis and only local neighbours on the other.
fn sweep_cost(segments: &mut [Segment], vertical: bool) -> u64 {
    let start = |s: &Segment| interval(*s, vertical).0;
    segments.sort_unstable_by(|a, b| start(a).total_cmp(&start(b)));
    segments
        .iter()
        .enumerate()
        .map(|(i, &s)| {
            let end = interval(s, vertical).1;
            segments[i + 1..].partition_point(|other| start(other) <= end) as u64
        })
        .sum()
}

// A tight fit can require two panel corners to touch independent sloping
// edges simultaneously. In origin space each contact traces a segment.
pub(super) fn contacts(
    face: &super::CandidateFace<'_>,
    width: f64,
    height: f64,
    spec: &PanelSpec,
    work: &mut WorkBudget,
) -> Result<Vec<(f64, f64)>, String> {
    let margin = spec.margin;
    let mut segments = Vec::new();
    for t in face.surface.triangles.chunks_exact(6) {
        for (a, b) in [(0, 2), (2, 4), (4, 0)] {
            let dx = t[b] - t[a];
            let dy = t[b + 1] - t[a + 1];
            for x in [-margin, width + margin] {
                for y in [-margin, height + margin] {
                    segments.push((t[a] - x, t[a + 1] - y, dx, dy));
                }
            }
        }
    }
    work.spend(segments.len())?;
    let horizontal_cost = sweep_cost(&mut segments, false);
    let vertical = sweep_cost(&mut segments, true) < horizontal_cost;
    if !vertical {
        segments.sort_unstable_by(|a, b| interval(*a, false).0.total_cmp(&interval(*b, false).0));
    }
    let mut points = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut add = |p: (f64, f64)| -> Result<(), String> {
        if seen.insert((p.0.to_bits(), p.1.to_bits())) {
            points.push(p);
            if points.len() > super::optimisation::MAX_CANDIDATES as usize {
                return Err("Solar panel layout exceeds its candidate budget".into());
            }
        }
        Ok(())
    };
    for (i, &(x, y, dx, dy)) in segments.iter().enumerate() {
        let rest = &segments[i + 1..];
        let end = interval(segments[i], vertical).1;
        let count = rest.partition_point(|s| interval(*s, vertical).0 <= end);
        work.spend(count)?;
        for &(u, v, du, dv) in &rest[..count] {
            let det = dx * dv - dy * du;
            if det == 0. {
                continue;
            }
            let a = ((u - x) * dv - (v - y) * du) / det;
            let b = ((u - x) * dy - (v - y) * dx) / det;
            if (0.0..=1.).contains(&a) && (0.0..=1.).contains(&b) {
                add((x + a * dx, y + a * dy))?;
            }
        }
        if dx != 0. && dy != 0. && face.surface.values.ac.is_some() {
            slope_yield(face, segments[i], [width,height], spec, work, &mut add)?;
        }
    }
    Ok(points)
}

// Along a slope the intersection area with each AC cell is a product of
// two linear lengths until a panel edge crosses a grid line. Include those
// crossings and the stationary point of each concave quadratic interval.
fn slope_yield(
    face: &super::CandidateFace<'_>,
    (x, y, dx, dy): Segment,
    [width, height]: [f64; 2],
    spec: &PanelSpec,
    work: &mut WorkBudget,
    emit: &mut impl FnMut((f64, f64)) -> Result<(), String>,
) -> Result<(), String> {
    let mut lo = 0_f64;
    let mut hi = 1_f64;
    for (start, delta, limit) in [
        (x, dx, face.surface.width - width),
        (y, dy, face.surface.height - height),
    ] {
        let a = (spec.margin - start) / delta;
        let b = (limit - spec.margin - start) / delta;
        lo = lo.max(a.min(b));
        hi = hi.min(a.max(b));
    }
    if lo > hi {
        return Ok(());
    }
    let mut cuts = vec![lo, hi];
    for (start, delta, step, length, cells) in [
        (x, dx, face.dx, width, face.surface.nx),
        (y, dy, face.dy, height, face.surface.ny),
    ] {
        for edge in [start, start + length] {
            let first = (edge.min(edge + delta) / step).ceil().max(0.) as usize;
            let last = (edge.max(edge + delta) / step).floor().min(cells) as usize;
            for i in first..=last {
                work.spend(1)?;
                let u = (i as f64 * step - edge) / delta;
                if u > lo && u < hi {
                    cuts.push(u);
                }
            }
        }
    }
    cuts.sort_unstable_by(f64::total_cmp);
    cuts.dedup();
    let mut add = |u: f64| emit((x + u * dx, y + u * dy));
    for &u in &cuts {
        add(u)?;
    }
    for pair in cuts.windows(2) {
        let (lo, hi) = (pair[0], pair[1]);
        let mid = (lo + hi) * 0.5;
        let mut sample = |u: f64| {
            let (left, bottom) = (x + u * dx, y + u * dy);
            face.energy(
                super::Bounds {
                    left,
                    bottom,
                    right: left + width,
                    top: bottom + height,
                },
                spec,
                work,
            )
        };
        let (Some(l), Some(m), Some(r)) = (sample(lo)?, sample(mid)?, sample(hi)?) else {
            continue;
        };
        let curvature = l - 2. * m + r;
        if curvature < 0. {
            let peak = mid + (hi - lo) * (l - r) / (4. * curvature);
            if peak > lo && peak < hi {
                add(peak)?;
            }
        }
    }
    Ok(())
}
