// SPDX-License-Identifier: MPL-2.0
//! The source records and length units `schema_georef_psets.rs` reads (#12564):
//! lookups by id and type, and the `MapUnit` label of a length unit record.

use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::{bare_measure, step_string};
use std::collections::BTreeMap;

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
    let measure = rec.slots(slot_ref(token)?)?;
    let unit_id = slot_ref(measure.get(1)?).filter(|_| measure.len() == 2)?;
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
    Some(bare_measure(&measure[0], "IFCLENGTHMEASURE")?.1 * prefix)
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
            enum_name(&slots[2])?
        };
        return (enum_name(&slots[3]).as_deref() == Some("METRE"))
            .then(|| format!("'{prefix}METRE'"));
    }
    if !ty.eq_ignore_ascii_case("IFCCONVERSIONBASEDUNIT") {
        return None;
    }
    let name = step_string(&slots[2])?;
    let label = ifc_lite_core::infer_map_unit_scale(unquoted(name)?)?;
    let factor = conversion_scale(rec, &slots[3])?;
    ((label - factor).abs() <= 1e-9 * label.abs()).then(|| name.to_string())
}
