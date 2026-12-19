// SPDX-License-Identifier: MPL-2.0
//! The source records and length units `schema_georef_psets.rs` reads (#12564):
//! lookups by id and type, the `MapUnit` label of a length unit record, and
//! whether the source already has a georeferencing property set.

use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::{bare_measure, step_string};
use ifc_lite_core::slot::{IfcMeasureWithUnit, IfcNamedUnit, IfcProject, IfcPropertySet};
use std::collections::{BTreeMap, HashSet};

pub(crate) type Index<'a> = BTreeMap<u32, (&'a str, usize, usize)>;

/// The source records, by id and type.
pub(crate) struct Records<'a> {
    pub(crate) content: &'a [u8],
    pub(crate) index: &'a Index<'a>,
}

impl Records<'_> {
    pub(crate) fn ids(&self, kind: &str) -> Vec<u32> {
        self.index
            .iter()
            .filter(|(_, (ty, _, _))| ty.eq_ignore_ascii_case(kind))
            .map(|(&id, _)| id)
            .collect()
    }

    pub(crate) fn slots(&self, id: u32) -> Option<Vec<String>> {
        let &(_, start, end) = self.index.get(&id)?;
        crate::step_log::read_slots(&String::from_utf8_lossy(&self.content[start..end]))
            .map(|(_, s)| s)
    }

    pub(crate) fn type_of(&self, id: u32) -> Option<&str> {
        self.index.get(&id).map(|&(ty, _, _)| ty)
    }
}

/// The enum member of `token` (`.METRE.` -> `METRE`), upper-cased.
fn enum_name(token: &str) -> Option<String> {
    let text = crate::step_slot::without_comments(token);
    let inner = text.strip_prefix('.')?.strip_suffix('.')?;
    (!inner.is_empty()
        && inner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_'))
    .then(|| inner.to_ascii_uppercase())
}

/// A STEP string token without its quotes.
pub(crate) fn unquoted(token: &str) -> Option<&str> {
    token.strip_prefix('\'')?.strip_suffix('\'')
}

/// The metres one unit of the `IfcMeasureWithUnit` a conversion based unit gives as its ConversionFactor makes, or `None` when it is not a length in a (prefixed) SI metre.
fn conversion_scale(rec: &Records, token: &str) -> Option<f64> {
    let measure_id = slot_ref(token)?;
    // Another record with two slots is no conversion factor (#14048), as core's `ProjectUnits` reads it.
    if !rec.type_of(measure_id)?.eq_ignore_ascii_case("IFCMEASUREWITHUNIT") {
        return None;
    }
    let measure = rec.slots(measure_id)?;
    let unit_id = slot_ref(measure.get(IfcMeasureWithUnit::UNIT_COMPONENT.index())?)
        .filter(|_| measure.len() == 2)?;
    let unit = rec.slots(unit_id)?;
    if unit.len() != 4
        || !rec.type_of(unit_id)?.eq_ignore_ascii_case("IFCSIUNIT")
        || enum_name(&unit[1]).as_deref() != Some("LENGTHUNIT")
        || enum_name(&unit[3]).as_deref() != Some("METRE")
    {
        return None;
    }
    let prefix = if slot_unset(&unit[2]) {
        1.0
    } else {
        ifc_lite_core::si_prefix(&enum_name(&unit[2])?)?.factor
    };
    // Only the value is read here, so comments in the slot are read as trivia (#14048).
    let value = crate::step_slot::without_comments(&measure[0]);
    let (_, raw) = bare_measure(&value, "IFCLENGTHMEASURE")
        .or_else(|| bare_measure(&value, "IFCPOSITIVELENGTHMEASURE"))?;
    let scale = raw * prefix;
    (scale.is_finite() && scale > 0.0).then_some(scale)
}

/// The `MapUnit` label the georeference reader takes for a length unit record: an SI unit as its
/// prefix and name (`MILLIMETRE`), a conversion based unit as its Name, but only when the readers'
/// label table gives that name the scale its ConversionFactor states (a name it lacks would be read
/// as the project length unit, and the model placed at the wrong scale). `None` for any other
/// record, so the file stays refused instead of changing its map unit.
pub(crate) fn unit_label(rec: &Records, unit: u32) -> Option<String> {
    let slots = rec.slots(unit)?;
    let ty = rec.type_of(unit)?;
    if slots.len() != 4 || enum_name(&slots[1]).as_deref() != Some("LENGTHUNIT") {
        return None;
    }
    if ty.eq_ignore_ascii_case("IFCSIUNIT") {
        let prefix = if slot_unset(&slots[2]) {
            String::new()
        } else {
            let name = enum_name(&slots[2])?;
            ifc_lite_core::si_prefix(&name)?;
            name
        };
        return (enum_name(&slots[3]).as_deref() == Some("METRE"))
            .then(|| format!("'{prefix}METRE'"));
    }
    if !ty.eq_ignore_ascii_case("IFCCONVERSIONBASEDUNIT") {
        return None;
    }
    let name = step_string(&slots[2])?;
    let decoded = ifc_lite_core::step_encoding::decode_step_literal(name.as_bytes())?;
    let label = ifc_lite_core::infer_map_unit_scale(&decoded)?;
    let factor = conversion_scale(rec, &slots[3])?;
    ((label - factor).abs() <= 1e-9 * label.abs()).then(|| name.to_string())
}

fn readable_length_unit(rec: &Records, unit: u32) -> bool {
    let Some(slots) = rec.slots(unit) else {
        return false;
    };
    let Some(ty) = rec.type_of(unit) else {
        return false;
    };
    if slots.len() != 4 || enum_name(&slots[1]).as_deref() != Some("LENGTHUNIT") {
        return false;
    }
    if ty.eq_ignore_ascii_case("IFCSIUNIT") {
        let prefix_ok = slot_unset(&slots[2])
            || enum_name(&slots[2]).is_some_and(|name| ifc_lite_core::si_prefix(&name).is_some());
        return prefix_ok && enum_name(&slots[3]).as_deref() == Some("METRE");
    }
    if !ty.eq_ignore_ascii_case("IFCCONVERSIONBASEDUNIT") {
        return false;
    }
    if step_string(&slots[2])
        .and_then(|raw| ifc_lite_core::step_encoding::decode_step_literal(raw.as_bytes()))
        .and_then(|decoded| ifc_lite_core::units::get_conversion_based_unit_factor(&decoded))
        .is_some()
    {
        return true;
    }
    conversion_scale(rec, &slots[3]).is_some()
}

/// Whether `IfcProject` `host` declares one readable project length unit in `UnitsInContext`.
pub(crate) fn has_readable_project_length_unit(rec: &Records, host: u32) -> bool {
    let Some(assign_id) = rec
        .slots(host)
        .and_then(|s| slot_ref(s.get(IfcProject::UNITS_IN_CONTEXT.index())?))
    else {
        return false;
    };
    if !rec
        .type_of(assign_id)
        .is_some_and(|ty| ty.eq_ignore_ascii_case("IFCUNITASSIGNMENT"))
    {
        return false;
    }
    let Some(items) = rec
        .slots(assign_id)
        .and_then(|s| (s.len() == 1).then(|| list_items(&s[0])).flatten())
    else {
        return false;
    };
    let mut length_units = HashSet::new();
    for item in items {
        let Some(id) = slot_ref(&item) else { continue };
        let Some(slots) = rec.slots(id) else { continue };
        if slots
            .get(IfcNamedUnit::UNIT_TYPE.index())
            .and_then(|t| enum_name(t))
            .as_deref()
            != Some("LENGTHUNIT")
        {
            continue;
        }
        if !readable_length_unit(rec, id) {
            return false;
        }
        length_units.insert(id);
    }
    length_units.len() == 1
}

/// The georeferencing property set names the reader reads (`georef_pset.rs` in core).
const GEOREF_SETS: [&str; 5] = [
    "ePSet_MapConversion",
    "ePSet_MapConversionScaled",
    "ePSet_RigidOperation",
    "ePSet_ProjectedCRS",
    "ePSet_GeographicCRS",
];

/// Whether the source already has a georeferencing property set, of any name the reader reads, on
/// any object or on none: the reader keeps the first set of each name anywhere in the file, by its
/// decoded name, and pairs the sets it finds, so one more would leave it the older or a pair the
/// source never stated.
pub(crate) fn has_georef_set(rec: &Records) -> bool {
    rec.ids("IFCPROPERTYSET").into_iter().any(|set| {
        rec.slots(set).is_some_and(|slots| {
            slots
                .get(IfcPropertySet::NAME.index())
                .and_then(|name| step_string(name))
                .and_then(|name| ifc_lite_core::step_encoding::decode_step_literal(name.as_bytes()))
                .is_some_and(|name| {
                    GEOREF_SETS
                        .iter()
                        .any(|known| known.eq_ignore_ascii_case(&name))
                })
        })
    })
}
