// SPDX-License-Identifier: MPL-2.0
//! #14820. Refuse a negative physical quantity (`quantity-values.ts`).
//!
//! Only the sets to write are checked, under their current names and next to
//! the rows of the file. A negative of the file is not an edit, and an entry
//! of the log that a later one superseded is not written.

use std::collections::{HashMap, HashSet};

use super::base::{qty, BaseSets, QSet, Quantity};
use super::jsval::js_number_to_string;
use super::live_members::current_name;
use super::overlay::{Op, QuantMut};
use super::pass::Pass;
use super::readers::element_quantity_name;
use super::type_owned_quantities_base::OwnedQSet;
use super::type_owned_quantities_units::{edit_changes_unit, TypeQuantityEdit};

pub(super) fn negative_quantity(value: f64, ty: u8) -> bool {
    value.is_finite() && value < 0.0 && ty != qty::NUMBER
}

/// `acceptedQuantityEdit`: an edit is refused where the final `row` of its set
/// does not have its value and kind. Its unit does not apply either then.
pub(super) fn refused_quantity_edit(m: &QuantMut, row: Option<&Quantity>) -> bool {
    let Some(value) = m.value.filter(|_| m.op == Op::Set) else { return false };
    let ty = m.quantity_type.or(row.map(|q| q.ty)).unwrap_or(qty::COUNT);
    negative_quantity(value, ty) && row.is_none_or(|q| q.value != value || q.ty != ty)
}

fn refusal(entity: u32, set: &str, q: &Quantity) -> String {
    let kind = match q.ty {
        qty::LENGTH => "Length",
        qty::AREA => "Area",
        qty::VOLUME => "Volume",
        qty::WEIGHT => "Weight",
        qty::TIME => "Time",
        _ => "Count",
    };
    format!(
        "Element #{entity}, set '{set}': Quantity '{}': {} is negative, and IfcQuantity{kind} must be at least 0",
        q.name,
        js_number_to_string(q.value)
    )
}

/// `sameUnit`: a row made under the new name of a set does not repeat the unit of the file.
fn same_unit(q: &Quantity, old: &Quantity, unit_removed: bool) -> bool {
    match q.unit.as_deref() {
        Some(unit) => old.explicit_unit.as_deref() == Some(unit),
        None => !(unit_removed && (old.explicit_unit.is_some() || old.explicit_unit_unresolved)),
    }
}

/// `writableQuantitySets`: `sets` without the negatives the log put there, and
/// a warning for each. The row of the file comes back in place of a refused one.
///
/// `rows_of` gives the rows the file has for a set, and `same_unit` tells
/// whether a row that repeats one of them also has its unit.
fn check_sets<'r>(
    entity: u32,
    sets: Vec<QSet>,
    rows_of: impl Fn(&QSet) -> Vec<&'r Quantity>,
    same_unit: impl Fn(&QSet, &Quantity, &Quantity) -> bool,
) -> (Vec<QSet>, Vec<String>) {
    let mut warnings = Vec::new();
    let mut rejected = HashSet::new();
    let mut changed = HashSet::new();
    let mut out = Vec::new();
    for set in sets {
        let in_file = set.source.is_some();
        let mut rows = rows_of(&set);
        let mut quantities = Vec::with_capacity(set.quantities.len());
        let mut same = true;
        for q in &set.quantities {
            let old = rows.iter().position(|row| row.name == q.name).map(|at| rows.remove(at));
            let repeated = old.filter(|old| old.ty == q.ty && old.value == q.value);
            if repeated.is_some() || !negative_quantity(q.value, q.ty) {
                same &= repeated.is_some_and(|old| same_unit(&set, q, old));
                quantities.push(q.clone());
                continue;
            }
            warnings.push(refusal(entity, &set.name, q));
            rejected.insert(set.name.clone());
            if in_file {
                quantities.extend(old.cloned());
            }
        }
        // The rows left over are members the log deleted.
        if !same || (in_file && !rows.is_empty()) {
            changed.insert(set.name.clone());
        }
        if in_file || !quantities.is_empty() {
            out.push(QSet { name: set.name, source: set.source, quantities });
        }
    }
    // A refused edit alone must not detach the source or lose its native
    // metadata. All instances of one set name are replaced together.
    out.retain(|set| !rejected.contains(&set.name) || changed.contains(&set.name));
    (out, warnings)
}

fn has_negative(sets: &[QSet]) -> bool {
    sets.iter().any(|set| set.quantities.iter().any(|q| negative_quantity(q.value, q.ty)))
}

/// [`check_sets`] for an occurrence. `in_file` are the sets it is written from.
pub(super) fn writable_quantity_sets(
    pass: &Pass<'_, '_>,
    base: &mut BaseSets<'_, '_>,
    entity: u32,
    in_file: &[QSet],
    sets: Vec<QSet>,
) -> (Vec<QSet>, Vec<String>) {
    if !has_negative(&sets) {
        return (sets, Vec::new());
    }
    let own = base.qsets(entity);
    let source_of = |set: &QSet| set.source.and_then(|id| in_file.iter().find(|s| s.source == Some(id)));
    let rows_of = |set: &QSet| -> Vec<&Quantity> {
        if let Some(source) = source_of(set) {
            return source.quantities.iter().collect();
        }
        if pass.overlay.is_qset_deleted(entity, &set.name, set.source) {
            return Vec::new();
        }
        let named = |s: &&QSet| {
            s.name == set.name
                || s.source.and_then(|id| current_name(pass, id, element_quantity_name)).as_deref() == Some(set.name.as_str())
        };
        own.iter().filter(named).flat_map(|s| &s.quantities).collect()
    };
    let unit_removed = |set: &QSet, quantity: &str| {
        let file_name = source_of(set).map_or(&set.name, |s| &s.name);
        [&set.name, file_name]
            .into_iter()
            .find_map(|name| pass.overlay.quants.get(&(entity, name.clone(), quantity.to_string())))
            .is_some_and(|m| m.unit_removed)
    };
    check_sets(entity, sets, rows_of, |set, q, old| same_unit(q, old, unit_removed(set, &q.name)))
}

/// [`check_sets`] for the sets a type object owns (#15104). Their units are in
/// `own_base` and `edits`, and a refused edit leaves `edits` with its unit.
pub(super) fn writable_type_quantity_sets(
    pass: &mut Pass<'_, '_>,
    entity: u32,
    own_base: &[OwnedQSet],
    sets: Vec<QSet>,
    edits: &mut HashMap<(String, String), TypeQuantityEdit>,
) -> Vec<QSet> {
    if !has_negative(&sets) {
        return sets;
    }
    let source_of = |set: &QSet| set.source.and_then(|id| own_base.iter().find(|s| s.id == id));
    let rows_of = |set: &QSet| -> Vec<&Quantity> { source_of(set).into_iter().flat_map(|s| &s.qset.quantities).collect() };
    let same_unit = |set: &QSet, q: &Quantity, _: &Quantity| {
        let unit = source_of(set).and_then(|s| s.base_units.get(&q.name));
        edits.get(&(set.name.clone(), q.name.clone())).is_none_or(|edit| !edit_changes_unit(edit, unit, true))
    };
    let (sets, refusals) = check_sets(entity, sets, rows_of, same_unit);
    edits.retain(|(set, quantity), _| {
        let row = sets.iter().filter(|s| s.name == *set).flat_map(|s| &s.quantities).find(|q| q.name == *quantity);
        let edit = pass.overlay.quants.get(&(entity, set.clone(), quantity.clone()));
        edit.is_none_or(|m| !refused_quantity_edit(m, row))
    });
    pass.warnings.extend(refusals);
    sets
}
