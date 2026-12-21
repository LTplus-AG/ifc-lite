// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{analysed, fixed_placements, Faces, ModulePlacement, PanelSpec, Position, WorkBudget};
use super::search::{improve_small_layout, select};

pub(super) const MAX_CANDIDATES: f64 = 100_000.0;
// Admit offsets that miss the margin or far edge only by rounding.
const RANGE_SLACK: f64 = 1e-9;

use super::contact::{axis_grid, AxisGrid};
use std::collections::HashSet;

// Tolerate floating-point summation/division roundoff (e.g. (3 * 100.1) / 3)
// when confirming a single-panel placement reaches the roof's peak yield.
const PEAK_TOLERANCE: f64 = 1e-12;

fn reaches_peak(energy: f64, peak: f64) -> bool {
    peak.is_finite() && energy >= peak * (1.0 - PEAK_TOLERANCE)
}

enum AxisError {
    CandidateBudget,
    Other(String),
}

// Extend roof, AC coverage and pin edges by whole module strides, deduplicating repeated anchors.
// Keep the original centred grid first for ties. All combinations still pass
// through footprint, AC coverage, occupancy and candidate budget checks.
fn offsets_checked(
    grid: &AxisGrid,
    cross_length: f64,
    face: &super::CandidateFace<'_>,
    spec: &PanelSpec,
    pinned: &[Position],
    axis: usize,
    work: &mut WorkBudget,
) -> Result<Vec<f64>, AxisError> {
    let surface = face.surface;
    let span = [surface.width, surface.height][axis];
    let length = grid.stride - spec.gap;
    let end = span - spec.margin - length;
    work.spend(pinned.len()).map_err(AxisError::Other)?;
    work.spend(surface.triangles.len() / 2)
        .map_err(AxisError::Other)?;
    work.spend(surface.values.ac.as_ref().map_or(0, Vec::len))
        .map_err(AxisError::Other)?;
    let in_range = |x: f64| x >= spec.margin - RANGE_SLACK && x <= end + RANGE_SLACK;
    let mut seen = HashSet::new();
    let mut values = Vec::new();
    let mut add = |x: f64| -> Result<(), AxisError> {
        work.spend(1).map_err(AxisError::Other)?;
        if in_range(x) && seen.insert(x.to_bits()) {
            values.push(x);
            if values.len() > MAX_CANDIDATES as usize {
                return Err(AxisError::CandidateBudget);
            }
        }
        Ok(())
    };
    for start in &grid.starts {
        for i in 0..grid.count as usize {
            add(start + i as f64 * grid.stride)?;
        }
    }
    // A centrally symmetric roof can require a centred module even when
    // the bounding box fits an even number of modules along this axis.
    add((span - length) / 2.)?;
    let mut anchors = HashSet::new();
    let mut extend = |start: f64, sign: f64, count: f64| -> Result<(), AxisError> {
        if !anchors.insert((start.to_bits(), sign.to_bits(), count.to_bits())) {
            return Ok(());
        }
        for i in 0..count as usize {
            let x = start + sign * i as f64 * grid.stride;
            if !in_range(x) {
                break;
            }
            add(x)?;
        }
        Ok(())
    };
    for vertex in surface.triangles.chunks_exact(2) {
        extend(vertex[axis] + spec.margin, 1., grid.count)?;
        extend(vertex[axis] - spec.margin - length, -1., grid.count)?;
    }
    // A panel flush with a vertex on the other axis can touch a slope
    // at its opposite corner. Include those intercepts even off the AC grid.
    let depth = cross_length + 2.0 * spec.margin;
    let cross = 1 - axis;
    for triangle in surface.triangles.chunks_exact(6) {
        for (a, b) in [(0, 2), (2, 4), (4, 0)] {
            let rise = (triangle[b + cross] - triangle[a + cross]).abs();
            let run = triangle[b + axis] - triangle[a + axis];
            if run == 0.0 || rise == 0.0 {
                continue;
            }
            // A panel can also straddle a vertex, touching the slopes on
            // either side half a depth away (e.g. an inscribed rectangle).
            for distance in [depth, depth / 2.] {
                if rise <= distance {
                    continue;
                }
                let delta = run * (distance / rise);
                for edge in [triangle[a + axis] + delta, triangle[b + axis] - delta] {
                    extend(edge + spec.margin, 1., grid.count)?;
                    extend(edge - spec.margin - length, -1., grid.count)?;
                }
            }
        }
    }
    for pin in pinned.iter().filter(|p| p.key == surface.key) {
        let origin = [pin.x, pin.y][axis];
        extend(origin - grid.stride, -1., grid.count)?;
        extend(
            origin + [pin.width, pin.height][axis] + spec.gap,
            1.,
            grid.count,
        )?;
    }
    let nx = surface.nx as usize;
    let step = [face.dx, face.dy][axis];
    if let Some(ac) = &surface.values.ac {
        let jump = [1, nx][axis];
        for (i, cell) in ac.iter().enumerate() {
            let pos = [i % nx, i / nx][axis];
            if pos > 0 && *cell != ac[i - jump] {
                let boundary = pos as f64 * step;
                match (cell, &ac[i - jump]) {
                    (Some(_), None) => extend(boundary, 1., grid.count)?,
                    (None, Some(_)) => extend(boundary - length, -1., grid.count)?,
                    _ => {
                        // Either side may start a tightly packed run.
                        let run = grid.count.min(spec.count);
                        extend(boundary, 1., run)?;
                        extend(boundary - length, -1., run)?;
                    }
                }
            }
        }
    }
    Ok(values)
}

/// Returns `Ok(None)` on per-axis candidate overflow while propagating work-budget errors.
fn offsets(
    grid: &AxisGrid,
    cross_length: f64,
    face: &super::CandidateFace<'_>,
    spec: &PanelSpec,
    pinned: &[Position],
    axis: usize,
    work: &mut WorkBudget,
) -> Result<Option<Vec<f64>>, String> {
    match offsets_checked(grid, cross_length, face, spec, pinned, axis, work) {
        Ok(values) => Ok(Some(values)),
        Err(AxisError::CandidateBudget) => Ok(None),
        Err(AxisError::Other(err)) => Err(err),
    }
}

fn collect_candidates(
    faces: &mut Faces<'_>,
    orientations: &[(f64, f64)],
    spec: &PanelSpec,
    pinned: &[Position],
    work: &mut WorkBudget,
) -> Result<Vec<ModulePlacement>, String> {
    let mut candidates = Vec::new();
    let mut generated = 0.0;
    'roofs: for surface in &faces.ordered {
        work.spend(1)?;
        let Some(ac) = &surface.values.ac else { continue };
        // One unpinned module cannot beat the highest cell on this roof.
        // Keep comparing other roofs, and never prune competing packings.
        let peak = if spec.count == 1. && pinned.is_empty() {
            work.spend(ac.len())?;
            ac.iter().flatten().copied().fold(0., f64::max) * (spec.watts / super::REFERENCE_WATTS)
        } else { f64::INFINITY };
        let face = analysed(&mut faces.cache, surface, work)?;
        let mut exceeded = false;
        for &(width, height) in orientations {
            let x = axis_grid(surface.width, width, spec);
            let y = axis_grid(surface.height, height, spec);
            if x.count == 0.0 || y.count == 0.0 {
                continue;
            }
            let mut try_position = |x, y, work: &mut WorkBudget| -> Result<bool, String> {
                // Most attempts miss the footprint; name the roof only on acceptance.
                let mut position = Position {
                    key: String::new(),
                    x,
                    y,
                    width,
                    height,
                };
                let bounds = position.bounds();
                if face.footprint.contains(bounds, spec.margin, work)? {
                    if let Some(energy) = face.energy(bounds, spec, work)? {
                        position.key.clone_from(&surface.key);
                        candidates.push(ModulePlacement { position, energy });
                        return Ok(reaches_peak(energy, peak));
                    }
                }
                Ok(false)
            };
            let probe_origins = |generated: &mut f64,
                                 try_position: &mut dyn FnMut(f64, f64, &mut WorkBudget) -> Result<bool, String>,
                                 work: &mut WorkBudget|
             -> Result<bool, String> {
                // One unpinned module that reaches this roof's peak cannot be
                // beaten here, so probe only the grid origins (at most nine).
                if spec.count == 1. && pinned.is_empty() {
                    for &left in &x.starts {
                        for &bottom in &y.starts {
                            *generated += 1.;
                            if *generated > MAX_CANDIDATES {
                                return Err("Solar panel layout exceeds its candidate budget".into());
                            }
                            if try_position(left, bottom, work)? {
                                return Ok(true);
                            }
                        }
                    }
                }
                Ok(false)
            };
            if !(x.count * y.count <= MAX_CANDIDATES - generated) {
                if probe_origins(&mut generated, &mut try_position, work)? {
                    continue 'roofs;
                }
                exceeded = true;
                continue;
            }
            let xs = offsets(&x, height, face, spec, pinned, 0, work)?;
            let ys = match xs.as_ref() {
                Some(_) => offsets(&y, width, face, spec, pinned, 1, work)?,
                None => None,
            };
            let (Some(xs), Some(ys)) = (xs, ys) else {
                if probe_origins(&mut generated, &mut try_position, work)? {
                    continue 'roofs;
                }
                exceeded = true;
                continue;
            };
            let expansion = xs.len() as f64 * ys.len() as f64;
            if !(expansion <= MAX_CANDIDATES - generated) {
                if probe_origins(&mut generated, &mut try_position, work)? {
                    continue 'roofs;
                }
                exceeded = true;
                continue;
            }
            generated += expansion;
            for &x in &xs {
                for &y in &ys {
                    if try_position(x, y, work)? { continue 'roofs; }
                }
            }
            // A grid fit can be lower yield than a simultaneous slope contact.
            let grid_x: HashSet<_> = xs.iter().map(|x| x.to_bits()).collect();
            let grid_y: HashSet<_> = ys.iter().map(|y| y.to_bits()).collect();
            for (x, y) in super::contact::contacts(face, width, height, spec, work)? {
                if grid_x.contains(&x.to_bits()) && grid_y.contains(&y.to_bits()) { continue; }
                generated += 1.;
                if generated > MAX_CANDIDATES {
                    return Err("Solar panel layout exceeds its candidate budget".into());
                }
                if try_position(x, y, work)? { continue 'roofs; }
            }
        }
        if exceeded {
            return Err("Solar panel layout exceeds its candidate budget".into());
        }
    }
    Ok(candidates)
}

pub(super) fn optimise(
    faces: &mut Faces<'_>,
    spec: &PanelSpec,
    pinned: &[Position],
    work: &mut WorkBudget,
) -> Result<Vec<ModulePlacement>, String> {
    if pinned.len() as f64 > spec.count {
        return Err("Pinned solar panels exceed the requested module count".into());
    }
    let fixed = fixed_placements(faces, spec, pinned, work)?;
    if fixed.len() as f64 == spec.count {
        return Ok(fixed);
    }
    let orientations = [(spec.width, spec.height), (spec.height, spec.width)];
    let orientations = &orientations[..if spec.width == spec.height { 1 } else { 2 }];
    let mut candidates = collect_candidates(faces, orientations, spec, pinned, work)?;
    candidates.sort_by(|a, b| b.energy.total_cmp(&a.energy));
    let mut best = select(&fixed, &candidates, orientations, spec, work)?;
    let energy = |layout: &[ModulePlacement]| {
        layout
            .iter()
            .skip(fixed.len())
            .map(|p| p.energy)
            .sum::<f64>()
    };
    let limit = spec.count as usize - fixed.len();
    let upper = candidates.iter().take(limit).map(|p| p.energy).sum::<f64>();
    if best.len() as f64 == spec.count && energy(&best) >= upper {
        return Ok(best);
    }
    if limit == 2 {
        super::pair::improve_pair(&mut best, &fixed, &candidates, spec, work)?;
        return Ok(best);
    }
    // On an equal-yield plateau, starting in the middle can force the next
    // panel into shade. Try the edge first, retaining the centred grid on ties.
    candidates.sort_by(|a, b| {
        b.energy
            .total_cmp(&a.energy)
            .then(a.position.y.total_cmp(&b.position.y))
            .then(a.position.x.total_cmp(&b.position.x))
    });
    let edge = select(&fixed, &candidates, orientations, spec, work)?;
    if edge.len() > best.len() || (edge.len() == best.len() && energy(&edge) > energy(&best)) {
        best = edge;
    }
    if best.len() as f64 == spec.count && energy(&best) >= upper {
        return Ok(best);
    }
    // High-yield interior offsets can strand both edges. Retry in packing order.
    // Keep each roof together, starting with the best available yield.
    let mut peaks = std::collections::HashMap::new();
    for panel in &candidates {
        peaks.entry(panel.position.key.as_str()).or_insert(panel.energy);
    }
    let peak: Vec<f64> = candidates.iter().map(|p| peaks[p.position.key.as_str()]).collect();
    let mut ranked: Vec<_> = peak.into_iter().zip(candidates.drain(..)).collect();
    ranked.sort_by(|(peak_a, a), (peak_b, b)| {
        peak_b
            .total_cmp(peak_a)
            .then(a.position.key.cmp(&b.position.key))
            .then(a.position.y.total_cmp(&b.position.y))
            .then(a.position.x.total_cmp(&b.position.x))
    });
    candidates.extend(ranked.into_iter().map(|(_, panel)| panel));
    let packed = select(&fixed, &candidates, orientations, spec, work)?;
    if packed.len() > best.len() || (packed.len() == best.len() && energy(&packed) > energy(&best))
    {
        best = packed;
    }
    if (best.len() as f64 != spec.count || energy(&best) < upper)
        && limit <= u64::BITS as usize
        && fixed.len() <= u64::BITS as usize
    {
        candidates.sort_by(|a, b| b.energy.total_cmp(&a.energy));
        // A dense peak can exhaust the shortlist with mutually overlapping
        // placements. Seed a full layout from the uncapped same-roof sweep.
        if candidates.len() > u64::BITS as usize && limit > 2 {
            let mut pair = fixed.clone();
            super::pair::improve_pair(&mut pair, &fixed, &candidates, spec, work)?;
            if pair.len() == fixed.len() + 2 {
                let retry = select(&pair, &candidates, orientations, spec, work)?;
                if retry.len() > best.len() || (retry.len() == best.len() && energy(&retry) > energy(&best)) {
                    best = retry;
                }
            }
        }
        candidates.truncate(u64::BITS as usize);
        improve_small_layout(&mut best, &fixed, &candidates, spec, work)?;
    }
    Ok(best)
}
