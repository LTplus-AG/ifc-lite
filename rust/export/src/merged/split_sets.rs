// SPDX-License-Identifier: MPL-2.0
//! The sets that emitted multi-set `IfcRelDefinesByProperties` relations name,
//! reserved against a later `IfcRelOverridesProperties` (#14665).
//!
//! Until the merge settles them, such a relation is written cut to its first
//! set. A cascade over that text drops the whole relation when only its first
//! set is omitted, yet settlement still writes one relation for each other set.
//! So a reservation does not follow the cut relation: it ends when its own set
//! is omitted, or when no relation that names the set can be written.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use super::{read_side, Side, PROPERTY_DEFINITION_OF};

/// Required in IFC2X3.
const OWNER_HISTORY: usize = slot::IfcRoot::OWNER_HISTORY.index();

/// What a relation needs besides a set.
struct Definer {
    owner_history: Option<u32>,
    objects: Vec<u32>,
}

impl Definer {
    /// Whether the relation is still written for a set that is.
    fn is_written(&self, omitted: &HashSet<u32>) -> bool {
        let live = |id: &u32| !omitted.contains(id);
        self.owner_history.as_ref().is_none_or(live)
            && (self.objects.is_empty() || self.objects.iter().any(live))
    }
}

#[derive(Default)]
pub(in crate::merged) struct SplitSets {
    /// Set to the multi-set relations that name it, by final id.
    relations: HashMap<u32, Vec<u32>>,
    definers: HashMap<u32, Definer>,
}

impl SplitSets {
    /// Reserve `sets` for the relation `rel`, written as `line`.
    pub(in crate::merged) fn reserve(&mut self, rel: u32, line: &str, sets: &[u32]) {
        let owner_history = match read_side(line, OWNER_HISTORY) {
            Some(Side::Single(id)) => Some(id),
            _ => None,
        };
        let objects = match read_side(line, PROPERTY_DEFINITION_OF.partner) {
            Some(Side::List(ids)) => ids,
            Some(Side::Single(id)) => vec![id],
            None => Vec::new(),
        };
        self.definers.insert(
            rel,
            Definer {
                owner_history,
                objects,
            },
        );
        for &set in sets {
            self.relations.entry(set).or_default().push(rel);
        }
    }

    pub(in crate::merged) fn contains(&self, set: u32) -> bool {
        self.relations.contains_key(&set)
    }

    /// End the reservation of each omitted set, and of each set that no
    /// relation can be written for any more.
    pub(in crate::merged) fn release(&mut self, omitted: &HashSet<u32>) {
        self.definers
            .retain(|_, definer| definer.is_written(omitted));
        let definers = &self.definers;
        self.relations.retain(|set, relations| {
            relations.retain(|rel| definers.contains_key(rel));
            !omitted.contains(set) && !relations.is_empty()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reserved(sets: [u32; 2]) -> SplitSets {
        let mut split = SplitSets::default();
        let line = format!(
            "#40=IFCRELDEFINESBYPROPERTIES('g',#9,$,$,(#1,#2),#{});",
            sets[0]
        );
        split.reserve(40, &line, &sets);
        split
    }

    /// The cascade also names the relation `#40` when its cut line lost `#32`.
    #[test]
    fn an_omitted_set_leaves_its_sibling_reserved_in_both_orders_14665() {
        for (sets, omitted) in [
            ([32, 12], HashSet::from([30, 32, 40])),
            ([12, 32], HashSet::from([30, 32])),
        ] {
            let mut split = reserved(sets);
            split.release(&omitted);
            assert!(split.contains(12), "{sets:?}");
            assert!(!split.contains(32), "{sets:?}");
        }
    }

    #[test]
    fn a_relation_without_objects_or_owner_history_releases_its_sets_14665() {
        for (omitted, kept) in [
            (HashSet::from([1, 40]), true),
            (HashSet::from([1, 2, 40]), false),
            (HashSet::from([9, 40]), false),
        ] {
            let mut split = reserved([32, 12]);
            split.release(&omitted);
            assert_eq!(split.contains(12), kept, "{omitted:?}");
            assert_eq!(split.contains(32), kept, "{omitted:?}");
        }
    }

    #[test]
    fn a_set_stays_reserved_while_another_relation_names_it_14665() {
        let mut split = reserved([32, 12]);
        let line = "#41=IFCRELDEFINESBYPROPERTIES('h',#9,$,$,(#3),#12);";
        split.reserve(41, line, &[12, 22]);
        split.release(&HashSet::from([1, 2, 40]));
        assert!(split.contains(12) && split.contains(22));
        assert!(!split.contains(32));
        split.release(&HashSet::from([1, 2, 3, 40, 41]));
        assert!(!split.contains(12) && !split.contains(22));
    }
}
