// SPDX-License-Identifier: MPL-2.0
//! The generated tables are searched by binary search; a generator change
//! that stopped sorting one would turn lookups into silent misses.

use super::counts::COUNT_SLOTS;
use crate::generated::step_log_tables::*;
use ifc_lite_core::attribute_names_for_schema;

fn sorted<T: PartialOrd>(v: &[T]) -> bool {
    v.windows(2).all(|w| w[0] < w[1])
}

#[test]
fn every_binary_searched_table_is_strictly_sorted() {
    assert!(sorted(&SLOT_ROWS.iter().map(|r| r.0).collect::<Vec<_>>()));
    assert!(sorted(&IFC_VALUE_MEMBERS.iter().map(|m| m.token).collect::<Vec<_>>()));
    assert!(sorted(TYPE_OBJECT_CLASSES));
    assert!(sorted(&WHOLE_SLOTS.iter().map(|r| r.0).collect::<Vec<_>>()));
    assert!(sorted(&RETYPE_ROWS.iter().map(|r| (r.0, r.1)).collect::<Vec<_>>()));
    assert!(sorted(&DEFINED_TYPE_BASES.iter().map(|r| r.0).collect::<Vec<_>>()));
    assert!(sorted(&SELECT_ENTITY_BEARING.iter().map(|r| r.0).collect::<Vec<_>>()));
    let nonrel: Vec<(&str, &str, u8)> = NONREL_AGGREGATE_SLOTS.iter().map(|r| (r.0, r.1, r.2)).collect();
    assert!(sorted(&nonrel));
}

/// `whole_slot` lets the finished file decide for `COUNT_SLOTS` only, so they
/// have to be every attribute that is whole in one schema and not in another.
/// The names are core's: `SLOT_ROWS` gives a class the names of another schema
/// where its own does not declare it.
#[test]
fn the_count_slots_are_all_that_differ_between_the_schemas_15053() {
    let schemas = ["IFC2X3", "IFC4", "IFC4X3"];
    let mut differing = Vec::new();
    for (upper, masks, _) in WHOLE_SLOTS {
        let whole = |schema: usize, name: &str| {
            // `None`: the schema has no such class, or the class no such attribute.
            let index = attribute_names_for_schema(schemas[schema], upper)?.iter().position(|n| *n == name)?;
            Some((index, masks[schema] & (1 << index) != 0))
        };
        let mut names: Vec<&str> = schemas.iter().filter_map(|schema| attribute_names_for_schema(schema, upper)).flatten().copied().collect();
        names.sort_unstable();
        names.dedup();
        for name in names {
            let found: Vec<(usize, bool)> = (0..3).filter_map(|schema| whole(schema, name)).collect();
            if found.iter().any(|(_, is_whole)| *is_whole != found[0].1) {
                assert!(found.iter().all(|(index, _)| *index == found[0].0), "{upper}.{name} moves: {found:?}");
                differing.push((*upper, found[0].0));
            }
        }
    }
    assert_eq!(differing, COUNT_SLOTS);
}
