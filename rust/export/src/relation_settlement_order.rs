// SPDX-License-Identifier: MPL-2.0
//! Keep an element's original order of same-name sets wherever the available
//! relations allow it (#14834). See step-relation-homes.ts.

use std::collections::{HashMap, HashSet};

use super::{NamedSets, Place, Swap};

type Neighbours = HashMap<u32, HashSet<u32>>;

#[derive(Default)]
struct Order {
    before: Neighbours,
    after: Neighbours,
}

#[derive(Clone, Copy)]
struct Naming {
    place: Place,
    rel: u32,
}

pub(super) fn homes_in_order(
    swaps: &[Swap],
    settled: &[NamedSets],
    all: &[NamedSets],
    name_of: &mut impl FnMut(u32) -> Option<String>,
) -> HashMap<u32, u32> {
    let names: HashSet<&str> = swaps.iter().map(|swap| swap.name.as_str()).collect();
    let (order, namings) = read_order(&names, all, name_of);
    let movable: HashSet<u32> = settled.iter().map(|named| named.rel).collect();
    let candidates = |set: u32| -> &[Naming] {
        namings.get(&set).map_or(&[], Vec::as_slice)
    };
    let mut visited = HashSet::new();
    let mut homes = HashMap::new();
    for swap in swaps {
        if !visited.insert(swap.first) {
            continue;
        }
        let connected = connected_sets(swap.first, &order);
        visited.extend(&connected);
        if let Some(chosen) = choose_homes(&connected, &order, &movable, &candidates) {
            homes.extend(chosen.into_iter().filter_map(|(set, home)| movable.contains(&home.rel).then_some((set, home.rel))));
        }
    }
    homes
}

fn read_order(
    names: &HashSet<&str>,
    relations: &[NamedSets],
    name_of: &mut impl FnMut(u32) -> Option<String>,
) -> (Order, HashMap<u32, Vec<Naming>>) {
    let mut namings: HashMap<u32, Vec<Naming>> = HashMap::new();
    let mut read: HashMap<(u32, String), Vec<u32>> = HashMap::new();
    let mut seen = HashSet::new();
    for (relation, named) in relations.iter().enumerate() {
        let mut index = 0;
        for group in &named.groups {
            for &set in &group.set_ids {
                let Some(name) = name_of(set).filter(|name| names.contains(name.as_str())) else { continue };
                namings.entry(set).or_default().push(Naming { place: (relation, index), rel: named.rel });
                index += 1;
                for &element in &group.related {
                    if seen.insert((element, set)) {
                        read.entry((element, name.clone())).or_default().push(set);
                    }
                }
            }
        }
    }
    let mut order = Order::default();
    for sets in read.values() {
        for pair in sets.windows(2) {
            order.after.entry(pair[0]).or_default().insert(pair[1]);
            order.before.entry(pair[1]).or_default().insert(pair[0]);
        }
    }
    (order, namings)
}

fn connected_sets(first: u32, order: &Order) -> HashSet<u32> {
    let mut connected = HashSet::from([first]);
    let mut open = vec![first];
    while let Some(set) = open.pop() {
        for neighbours in [&order.before, &order.after] {
            for &other in neighbours.get(&set).into_iter().flatten() {
                if connected.insert(other) {
                    open.push(other);
                }
            }
        }
    }
    connected
}

fn choose_homes<'a>(
    sets: &HashSet<u32>,
    order: &Order,
    movable: &HashSet<u32>,
    candidates: &impl Fn(u32) -> &'a [Naming],
) -> Option<HashMap<u32, Naming>> {
    let mut waiting: HashMap<u32, usize> = sets.iter().map(|&set| {
        (set, order.before.get(&set).map_or(0, HashSet::len))
    }).collect();
    let mut ready: Vec<u32> = waiting.iter().filter_map(|(&set, &count)| (count == 0).then_some(set)).collect();
    let mut chosen: HashMap<u32, Naming> = HashMap::new();
    while let Some(set) = ready.pop() {
        let required = order.before.get(&set).into_iter().flatten()
            .filter_map(|earlier| chosen.get(earlier).map(|home| home.place)).max();
        let all = candidates(set);
        let has_movable = all.iter().any(|home| movable.contains(&home.rel));
        let home = all.iter().enumerate().find(|(i, home)| {
            (if has_movable { movable.contains(&home.rel) } else { *i == 0 })
                && required.is_none_or(|place| home.place > place)
        })?.1;
        chosen.insert(set, *home);
        for next in order.after.get(&set).into_iter().flatten() {
            let count = waiting.get_mut(next)?;
            *count -= 1;
            if *count == 0 {
                ready.push(*next);
            }
        }
    }
    // Sets in a cycle never become ready.
    (chosen.len() == sets.len()).then_some(chosen)
}
