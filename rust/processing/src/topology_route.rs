// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Minimum-door paths through model-local spatial evidence.

use std::collections::{BTreeMap, VecDeque};

use serde::Serialize;

use crate::door_topology::{DoorEvidence, DoorStatus, DoorTopology};

impl DoorEvidence {
    /// An inferred pair can be traversed when authored evidence is absent
    /// or names only members of that pair.
    pub fn routing_spaces(&self) -> Option<[u32; 2]> {
        let pair = self.spaces?;
        (self.status == DoorStatus::Connected
            && pair[0] != pair[1]
            && self
                .authored_boundaries
                .iter()
                .all(|row| pair.contains(&row.space)))
        .then_some(pair)
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum TopologyRoute {
    Found { spaces: Vec<u32>, doors: Vec<u32>, work_limit_reached: bool },
    NoKnownRoute { work_limit_reached: bool },
    UnknownSpace { space: u32 },
    UnavailableSpace { space: u32 },
}

impl DoorTopology {
    /// Returns a shortest path in the known graph by door count.
    /// Ties resolve by ascending door ID.
    pub fn route(&self, from: u32, to: u32) -> TopologyRoute {
        for space in [from, to] {
            if self.spaces.binary_search(&space).is_err() {
                return TopologyRoute::UnknownSpace { space };
            }
            if self.unavailable_spaces.binary_search(&space).is_ok() {
                return TopologyRoute::UnavailableSpace { space };
            }
        }
        let mut adjacency = BTreeMap::<u32, Vec<(u32, u32)>>::new();
        for door in &self.doors {
            if let Some([a, b]) = door.routing_spaces() {
                adjacency.entry(a).or_default().push((door.door, b));
                adjacency.entry(b).or_default().push((door.door, a));
            }
        }
        adjacency
            .values_mut()
            .for_each(|edges| edges.sort_unstable());
        let mut queue = VecDeque::from([from]);
        let mut predecessor = BTreeMap::from([(from, (from, 0))]);
        while let Some(space) = queue.pop_front() {
            if space == to {
                let mut spaces = vec![to];
                let mut doors = Vec::new();
                let mut cursor = to;
                while cursor != from {
                    let (previous, door) = predecessor[&cursor];
                    doors.push(door);
                    spaces.push(previous);
                    cursor = previous;
                }
                spaces.reverse();
                doors.reverse();
                return TopologyRoute::Found {
                    spaces,
                    doors,
                    work_limit_reached: self.work_limit_reached(),
                };
            }
            for &(door, target) in adjacency.get(&space).into_iter().flatten() {
                if let std::collections::btree_map::Entry::Vacant(entry) = predecessor.entry(target)
                {
                    entry.insert((space, door));
                    queue.push_back(target);
                }
            }
        }
        TopologyRoute::NoKnownRoute {
            work_limit_reached: self.work_limit_reached(),
        }
    }

    fn work_limit_reached(&self) -> bool {
        self.doors.iter().any(|door| door.status == DoorStatus::WorkLimit)
    }
}
