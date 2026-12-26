// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which of the parents that aggregate a child is its one parent. The twin of
//! `packages/parser/src/aggregate-parent.ts`: both read
//! `tests/fixtures/element_owner_vectors.json` (#14614).

use rustc_hash::FxHashMap;

/// The parents of every child, and the loops they form. The work is linear in
/// the links, so a crafted file cannot make it stall (#4285).
pub(crate) struct AggregateParents {
    /// In declared order.
    parents: FxHashMap<u32, Vec<u32>>,
    /// Two nodes have the same loop only when each is above the other. Holds
    /// the children with several parents and everything above them.
    loops: FxHashMap<u32, u32>,
    /// The one chosen parent for each contested child (`named.len() > 1`),
    /// cached once so per-edge `parent()` calls stay O(1).
    chosen: FxHashMap<u32, u32>,
}

impl AggregateParents {
    /// `links` are `(parent, child)` pairs in file order.
    pub(crate) fn from_links(links: impl Iterator<Item = (u32, u32)>) -> Self {
        let mut parents: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        for (parent, child) in links {
            parents.entry(child).or_default().push(parent);
        }
        let contested = parents.iter().filter(|(_, named)| named.len() > 1).map(|(&child, _)| child);
        let loops = aggregation_loops(&parents, contested);
        let chosen: FxHashMap<u32, u32> = parents
            .iter()
            .filter(|(_, named)| named.len() > 1)
            .map(|(&child, named)| {
                let child_loop = loops.get(&child);
                let picked = named
                    .iter()
                    .copied()
                    .find(|parent| loops.get(parent) != child_loop)
                    .unwrap_or(named[0]);
                (child, picked)
            })
            .collect();
        Self { parents, loops, chosen }
    }

    pub(super) fn children(&self) -> impl Iterator<Item = u32> + '_ {
        self.parents.keys().copied()
    }

    /// Every parent that names the child, in declared order.
    pub(super) fn named(&self, child: u32) -> &[u32] {
        self.parents.get(&child).map_or(&[], Vec::as_slice)
    }

    /// The one parent of the child, then the others that name it, in declared
    /// order. A parent that is itself a part of the child is left out (#4246),
    /// unless all are: then the first declared one is the parent.
    pub(super) fn in_order(&self, child: u32) -> Vec<u32> {
        let named = self.named(child);
        if named.len() < 2 {
            return named.to_vec();
        }
        let outside = |parent: &&u32| self.loops.get(*parent) != self.loops.get(&child);
        let kept: Vec<u32> = named.iter().filter(outside).copied().collect();
        if kept.is_empty() { vec![named[0]] } else { kept }
    }

    pub(crate) fn parent(&self, child: u32) -> Option<u32> {
        match self.named(child) {
            [] => None,
            [only] => Some(*only),
            _ => self.chosen.get(&child).copied(),
        }
    }
}

/// Names the aggregation loop of every node from `starts` up. Tarjan's strongly
/// connected components without recursion; a node is walked once.
fn aggregation_loops(
    parents: &FxHashMap<u32, Vec<u32>>,
    starts: impl Iterator<Item = u32>,
) -> FxHashMap<u32, u32> {
    let mut loops: FxHashMap<u32, u32> = FxHashMap::default();
    // Visit number, and that of the earliest node known to be on the same loop.
    let mut visits: FxHashMap<u32, (usize, usize)> = FxHashMap::default();
    let mut open: Vec<u32> = Vec::new();
    // The nodes being walked, each with the number of its parents already read.
    let mut path: Vec<(u32, usize)> = Vec::new();
    for start in starts {
        let mut enter = (!visits.contains_key(&start)).then_some(start);
        loop {
            if let Some(id) = enter.take() {
                visits.insert(id, (visits.len(), visits.len()));
                open.push(id);
                path.push((id, 0));
            }
            let Some((id, read)) = path.last_mut() else { break };
            let id = *id;
            if let Some(&parent) = parents.get(&id).and_then(|named| named.get(*read)) {
                *read += 1;
                match visits.get(&parent) {
                    None => enter = Some(parent),
                    Some(&(order, _)) if !loops.contains_key(&parent) => reach_back(&mut visits, id, order),
                    Some(_) => {}
                }
                continue;
            }
            path.pop();
            let (order, earliest) = visits[&id];
            if let Some(&(below, _)) = path.last() {
                reach_back(&mut visits, below, earliest);
            }
            if earliest == order {
                while let Some(member) = open.pop() {
                    loops.insert(member, id);
                    if member == id {
                        break;
                    }
                }
            }
        }
    }
    loops
}

fn reach_back(visits: &mut FxHashMap<u32, (usize, usize)>, id: u32, order: usize) {
    if let Some((_, earliest)) = visits.get_mut(&id) {
        *earliest = order.min(*earliest);
    }
}

/// The storey of an element: the one `held` names for it, else that of the first
/// of its wholes (`wholes_of`, its own one first) that is on one. `known` keeps
/// the answers between calls. The twin of `storeyThroughWholes`.
pub(super) fn storey_through_wholes(
    element: u32,
    held: &FxHashMap<u32, u32>,
    wholes_of: impl Fn(u32) -> Vec<u32>,
    known: &mut FxHashMap<u32, Option<u32>>,
) -> Option<u32> {
    let mut path: Vec<(u32, Vec<u32>, usize)> = Vec::new();
    let mut enter = (!known.contains_key(&element)).then_some(element);
    loop {
        if let Some(id) = enter.take() {
            let storey = held.get(&id).copied();
            known.insert(id, storey);
            path.push((id, if storey.is_none() { wholes_of(id) } else { Vec::new() }, 0));
        }
        let Some((id, wholes, read)) = path.last_mut() else { break };
        if *read > 0 {
            let storey = known.get(&wholes[*read - 1]).copied().flatten();
            known.insert(*id, storey);
        }
        if known[&*id].is_some() || *read == wholes.len() {
            path.pop();
            continue;
        }
        let whole = wholes[*read];
        *read += 1;
        enter = (!known.contains_key(&whole)).then_some(whole);
    }
    known[&element]
}
