// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{ModulePlacement, Occupancy, PanelSpec, WorkBudget};

// Greedy already considers the best different-roof partner for the global
// maximum. On one roof, a feasible pair must separate on X or Y. Sweep each
// axis, retaining the highest yield that ends before the next start.
pub(super) fn improve_pair(
    best: &mut Vec<ModulePlacement>,
    fixed: &[ModulePlacement],
    candidates: &[ModulePlacement],
    spec: &PanelSpec,
    work: &mut WorkBudget,
) -> Result<(), String> {
    work.spend(4 * candidates.len())?;
    let mut pins = Occupancy::default();
    for pin in fixed {
        pins.insert(&pin.position, spec, work)?;
    }
    let mut score = best[fixed.len()..].iter().map(|p| p.energy).sum::<f64>();
    let mut events = Vec::with_capacity(2 * candidates.len());
    for horizontal in [true, false] {
        events.clear();
        for panel in candidates {
            let p = &panel.position;
            if !fixed.is_empty() && pins.free_cell(p, spec, work)?.is_none() {
                continue;
            }
            let b = p.bounds();
            let (start, end) = if horizontal {
                (b.left, b.right)
            } else {
                (b.bottom, b.top)
            };
            events.push((&p.key, end + spec.gap, false, panel));
            events.push((&p.key, start + p.tolerance(spec), true, panel));
        }
        events.sort_by(|a, b| a.0.cmp(b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)));
        let mut prior: Option<&ModulePlacement> = None;
        for &(key, _, start, panel) in &events {
            let previous = prior.filter(|p| &p.position.key == key);
            if !start {
                if previous.is_none_or(|p| panel.energy > p.energy) {
                    prior = Some(panel);
                }
            } else if let Some(left) = previous {
                let sum = left.energy + panel.energy;
                if !std::ptr::eq(left, panel) && (best.len() < fixed.len() + 2 || sum > score) {
                    best.truncate(fixed.len());
                    best.extend([left.clone(), panel.clone()]);
                    score = sum;
                }
            }
        }
    }
    Ok(())
}
