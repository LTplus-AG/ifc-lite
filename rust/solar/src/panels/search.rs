// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{ModulePlacement, Occupancy, PanelSpec, WorkBudget};

// Explore both taking and skipping each high-yield panel. A single central
// peak can block two better neighbours. Keep the greedy result on ties and
// bound the search even when many combinations have similar yields.
pub(super) fn improve_small_layout(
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

pub(super) fn select(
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
