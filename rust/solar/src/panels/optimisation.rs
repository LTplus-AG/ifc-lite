// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{analysed, fixed_placements, Faces, ModulePlacement, Occupancy, PanelSpec, Position, WorkBudget};

pub(super) const MAX_CANDIDATES: f64 = 100_000.0;

use super::contact::{axis_grid, AxisGrid};
use std::collections::HashSet;

// Extend roof, AC coverage and pin edges by whole module strides, deduplicating repeated anchors.
// Keep the original centred grid first for ties. All combinations still pass
// through footprint, AC coverage, occupancy and candidate budget checks.
fn offsets(
    grid: &AxisGrid,
    cross_length: f64,
    face: &super::CandidateFace<'_>,
    spec: &PanelSpec,
    pinned: &[Position],
    axis: usize,
    work: &mut WorkBudget,
) -> Result<Vec<f64>, String> {
    let surface = face.surface;
    let span = [surface.width, surface.height][axis];
    let length = grid.stride - spec.gap;
    let end = span - spec.margin - length;
    work.spend(pinned.len())?;
    work.spend(surface.triangles.len() / 2)?;
    work.spend(surface.values.ac.as_ref().map_or(0, Vec::len))?;
    let mut seen = HashSet::new();
    let mut values = Vec::new();
    let mut add = |x: f64| -> Result<(), String> {
        work.spend(1)?;
        if x >= spec.margin - 1e-9 && x <= end + 1e-9 && seen.insert(x.to_bits()) {
            values.push(x);
            if values.len() > MAX_CANDIDATES as usize {
                return Err("Solar panel layout exceeds its candidate budget".into());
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
    let mut extend = |start: f64, sign: f64, count: f64| -> Result<(), String> {
        if !anchors.insert((start.to_bits(), sign.to_bits(), count.to_bits())) {
            return Ok(());
        }
        for i in 0..count as usize {
            let x = start + sign * i as f64 * grid.stride;
            if x < spec.margin - 1e-9 || x > end + 1e-9 {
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
    let mut candidates = Vec::new();
    let mut generated = 0.0;
    'roofs: for surface in &faces.ordered {
        work.spend(1)?;
        let Some(ac) = &surface.values.ac else { continue };
        // One unpinned module cannot beat the highest cell on this roof.
        // Keep comparing other roofs, and never prune competing packings.
        let peak = if spec.count == 1. {
            work.spend(ac.len())?;
            ac.iter().flatten().copied().fold(0., f64::max) * (spec.watts / super::REFERENCE_WATTS)
        } else { f64::INFINITY };
        let face = analysed(&mut faces.cache, surface, work)?;
        for &(width, height) in orientations {
            let x = axis_grid(surface.width, width, spec);
            let y = axis_grid(surface.height, height, spec);
            if x.count == 0.0 || y.count == 0.0 {
                continue;
            }
            if x.count * y.count > MAX_CANDIDATES {
                return Err("Solar panel layout exceeds its candidate budget".into());
            }
            let xs = offsets(&x, height, face, spec, pinned, 0, work)?;
            let ys = offsets(&y, width, face, spec, pinned, 1, work)?;
            generated += xs.len() as f64 * ys.len() as f64;
            if generated > MAX_CANDIDATES {
                return Err("Solar panel layout exceeds its candidate budget".into());
            }
            let mut try_position = |x, y, work: &mut WorkBudget| -> Result<bool, String> {
                let position = Position {
                    key: surface.key.clone(),
                    x,
                    y,
                    width,
                    height,
                };
                let bounds = position.bounds();
                if face.footprint.contains(bounds, spec.margin, work)? {
                    if let Some(energy) = face.energy(bounds, spec, work)? {
                        candidates.push(ModulePlacement { position, energy });
                        return Ok(energy >= peak);
                    }
                }
                Ok(false)
            };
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
    }
    candidates.sort_by(|a, b| {
        b.energy
            .partial_cmp(&a.energy)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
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
        peaks
            .entry(panel.position.key.clone())
            .or_insert(panel.energy);
    }
    candidates.sort_by(|a, b| {
        peaks[&b.position.key]
            .total_cmp(&peaks[&a.position.key])
            .then(a.position.key.cmp(&b.position.key))
            .then(a.position.y.total_cmp(&b.position.y))
            .then(a.position.x.total_cmp(&b.position.x))
    });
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

// Explore both taking and skipping each high-yield panel. A single central
// peak can block two better neighbours. Keep the greedy result on ties and
// bound the search even when many combinations have similar yields.
fn improve_small_layout(
    best: &mut Vec<ModulePlacement>,
    fixed: &[ModulePlacement],
    candidates: &[ModulePlacement],
    spec: &PanelSpec,
    work: &mut WorkBudget,
) -> Result<(), String> {
    let mut available = 0u64;
    let mut conflicts = vec![0u64; candidates.len()];
    for (i, panel) in candidates.iter().enumerate() {
        let mut occupied = Occupancy::default();
        for pin in fixed {
            work.spend(1)?;
            occupied.insert(&pin.position, spec, work)?;
        }
        if !occupied.insert(&panel.position, spec, work)? {
            continue;
        }
        available |= 1 << i;
        for (j, other) in candidates.iter().enumerate().skip(i + 1) {
            work.spend(1)?;
            let mut pair = Occupancy::default();
            pair.insert(&panel.position, spec, work)?;
            if !pair.insert(&other.position, spec, work)? {
                conflicts[i] |= 1 << j;
            }
        }
    }

    let limit = spec.count as usize - fixed.len();
    let mut score = best[fixed.len()..].iter().map(|p| p.energy).sum::<f64>();
    let mut stack = vec![(available, 0u64, 0.0)];
    for _ in 0..16_384 {
        let Some((remaining, chosen, energy)) = stack.pop() else {
            break;
        };
        work.spend(1)?;
        let count = chosen.count_ones() as usize;
        let target = best.len() - fixed.len();
        if count + (remaining.count_ones() as usize) < target {
            continue;
        }
        if count == limit || remaining == 0 {
            if count > target || (count == target && energy > score) {
                score = energy;
                best.truncate(fixed.len());
                best.extend(
                    candidates
                        .iter()
                        .enumerate()
                        .filter(|(i, _)| chosen & (1 << i) != 0)
                        .map(|(_, panel)| panel.clone()),
                );
            }
            continue;
        }
        let i = remaining.trailing_zeros() as usize;
        let rest = remaining & (remaining - 1);
        if target == limit && energy + (limit - count) as f64 * candidates[i].energy <= score {
            continue;
        }
        stack.push((rest, chosen, energy));
        stack.push((
            rest & !conflicts[i],
            chosen | (1 << i),
            energy + candidates[i].energy,
        ));
    }
    Ok(())
}

fn select(
    fixed: &[ModulePlacement],
    candidates: &[ModulePlacement],
    orientations: &[(f64, f64)],
    spec: &PanelSpec,
    work: &mut WorkBudget,
) -> Result<Vec<ModulePlacement>, String> {
    let mut best = Vec::new();
    let mut best_energy = f64::NEG_INFINITY;
    // Starting with one orientation can place more panels than mixing orientations from the start.
    for width in std::iter::once(None).chain(orientations.iter().map(|&(width, _)| Some(width))) {
        let mut occupancy = Occupancy::default();
        let mut selected: Vec<_> = fixed.iter().collect();
        for panel in fixed {
            occupancy.insert(&panel.position, spec, work)?;
        }
        let mut energy = 0.0;
        let passes: &[bool] = if width.is_some() {
            &[true, false]
        } else {
            &[false]
        };
        for &preferred in passes {
            for panel in candidates {
                if selected.len() as f64 == spec.count {
                    break;
                }
                work.spend(1)?;
                if preferred == (Some(panel.position.width) == width)
                    && occupancy.insert(&panel.position, spec, work)?
                {
                    selected.push(panel);
                    energy += panel.energy;
                }
            }
        }
        if selected.len() > best.len() || (selected.len() == best.len() && energy > best_energy) {
            best = selected;
            best_energy = energy;
        }
    }
    Ok(best.into_iter().cloned().collect())
}
