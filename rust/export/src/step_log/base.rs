// SPDX-License-Identifier: MPL-2.0
//! The property and quantity sets an entity has BEFORE the session's
//! property edits, read the way the viewer's mutation view reads them.
//!
//! The TypeScript exporter regenerates a touched set from
//! `MutablePropertyView.getForEntity`, which merges the overlay over a BASE the
//! host wired in. The parity target is the viewer's wiring
//! (`configureMutationView`): a type object's base is
//! `extractTypeEntityOwnProperties`, everything else's is
//! `extractPropertiesOnDemand`, and quantities come from
//! `extractQuantitiesOnDemand`. Those read through `extractPsetsFromIds` /
//! `readQuantitySet` and `parsePropertyValue`, which are ported here with
//! their lossy edges intact: a regenerated set is written from THESE values,
//! so an enumerated, bounded or list property comes back as the single value
//! the extractor collapsed it to, exactly as it does from the TypeScript path.

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;
use serde_json::Value;

use super::extract::is_unrepresentable_numeric;
use super::jsval::JsVal;
use super::live_members::LiveMember;
use super::overlay::Overlay;
use super::property_value::parse_property_value;
use super::source::Source;

/// `IfcPropertySet.HasProperties`.
pub(crate) const HAS_PROPERTIES_SLOT: usize = slot::IfcPropertySet::HAS_PROPERTIES.index();

/// `PropertyValueType`.
pub(crate) mod pvt {
    pub(crate) const STRING: u8 = 0;
    pub(crate) const REAL: u8 = 1;
    pub(crate) const INTEGER: u8 = 2;
    pub(crate) const BOOLEAN: u8 = 3;
    pub(crate) const LOGICAL: u8 = 4;
    pub(crate) const LABEL: u8 = 5;
    pub(crate) const IDENTIFIER: u8 = 6;
    pub(crate) const TEXT: u8 = 7;
    pub(crate) const ENUM: u8 = 8;
    pub(crate) const LIST: u8 = 10;
}

/// `QuantityType`.
pub(crate) mod qty {
    pub(crate) const LENGTH: u8 = 0;
    pub(crate) const AREA: u8 = 1;
    pub(crate) const VOLUME: u8 = 2;
    pub(crate) const COUNT: u8 = 3;
    pub(crate) const WEIGHT: u8 = 4;
    pub(crate) const TIME: u8 = 5;
    pub(crate) const NUMBER: u8 = 6;
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Prop {
    pub(crate) name: String,
    pub(crate) ty: u8,
    /// `PropertyValue`: string, number, boolean, null or a list of those.
    pub(crate) value: Value,
    pub(crate) unit: Option<String>,
    pub(crate) data_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PSet {
    pub(crate) name: String,
    pub(crate) global_id: String,
    pub(crate) properties: Vec<Prop>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Quantity {
    pub(crate) name: String,
    pub(crate) ty: u8,
    pub(crate) value: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct QSet {
    pub(crate) name: String,
    /// The record it was read from; `None` for a set of the session.
    pub(crate) source: Option<u32>,
    pub(crate) quantities: Vec<Quantity>,
}

/// The viewer's property and quantity base: property sets read live through
/// the session's edits (`base_live.rs`), quantity sets from the source map the
/// parser builds from `IfcRelDefinesByProperties` (entity -> quantity-set ids),
/// both restricted to the entities the log touches so a large file does not
/// pay for every element.
pub(crate) struct BaseSets<'s, 'a> {
    src: &'s Source<'a>,
    schema: &'static str,
    /// Entity -> the source `IfcRelDefinesByProperties` naming it, in file order.
    rels_of: HashMap<u32, Vec<u32>>,
    qsets_of: HashMap<u32, Vec<u32>>,
    cache_p: HashMap<u32, Live>,
    cache_q: HashMap<u32, Vec<QSet>>,
    /// The created and attribute-edited records that are property
    /// relationships, at one overlay revision.
    edited_relations: Option<(u64, Vec<u32>)>,
    /// Every `IfcComplexProperty` listed by a property set, resolved once for
    /// the whole file, by `(set id, HasProperties index)` (see
    /// [`Self::complex_values`]). A cut value carries its marker into the
    /// written IFC; the exporters' warnings are mirrored TS to Rust, so no
    /// Rust-only warning is added.
    complex: OnceCell<ComplexValues>,
}

/// One entity's live property base at one overlay revision and creation position.
#[derive(Default)]
struct Live {
    revision: u64,
    pending_creations: usize,
    psets: Vec<PSet>,
    predefined: Vec<PredefinedSet>,
}

type ComplexValues = HashMap<(u32, usize), (u8, Value, Option<String>)>;

#[path = "base_complex.rs"]
mod complex;
#[path = "base_live.rs"]
mod live;
pub(crate) use live::PredefinedSet;

impl<'s, 'a> BaseSets<'s, 'a> {
    /// The working class and source schema used to match a named edit to an argument slot.
    pub(crate) fn attribute_class(&self, overlay: &Overlay, id: u32) -> Option<(String, &'static str)> {
        let kind = overlay.retypes.get(&id).map(|(name, _)| name.as_str())
            .or_else(|| overlay.created(id).map(|row| row.entity_type.as_str()));
        let upper = match kind {
            Some(name) => name.to_ascii_uppercase(),
            None => self.src.type_of(id)?,
        };
        Some((upper, self.schema))
    }

    pub(crate) fn new(src: &'s Source<'a>, schema: &'static str, wanted: &HashSet<u32>) -> Self {
        let qset_ids: HashSet<u32> = src.of_type("IFCELEMENTQUANTITY").iter().copied().collect();
        let mut rels_of: HashMap<u32, Vec<u32>> = HashMap::new();
        let mut qsets_of: HashMap<u32, Vec<u32>> = HashMap::new();
        for &rel in src.of_type("IFCRELDEFINESBYPROPERTIES") {
            let Some((_, attrs)) = src.entity(rel) else { continue };
            let related = refs(attrs.get(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index()));
            let defs = definition_refs(attrs.get(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index()));
            for &obj in related.iter().filter(|obj| wanted.contains(obj)) {
                let rels = rels_of.entry(obj).or_default();
                if !rels.contains(&rel) {
                    rels.push(rel);
                }
                for &def in defs.iter().filter(|def| qset_ids.contains(def)) {
                    let list = qsets_of.entry(obj).or_default();
                    if !list.contains(&def) {
                        list.push(def);
                    }
                }
            }
        }
        super::type_owned_quantities::seed_type_qsets(src, wanted, &qset_ids, &mut qsets_of);
        BaseSets {
            src,
            schema,
            rels_of,
            qsets_of,
            cache_p: HashMap::new(),
            cache_q: HashMap::new(),
            edited_relations: None,
            complex: OnceCell::new(),
        }
    }

    /// The viewer's property base for `id`, as the view `o` reads it now.
    pub(crate) fn psets(&mut self, o: &Overlay, id: u32) -> Vec<PSet> {
        self.current(o, id).psets.clone()
    }

    /// The predefined sets `id` carries now (`extractPredefinedPropertySetNames`).
    pub(crate) fn predefined(&mut self, o: &Overlay, id: u32) -> Vec<PredefinedSet> {
        self.current(o, id).predefined.clone()
    }

    fn current(&mut self, o: &Overlay, id: u32) -> &Live {
        if self.cache_p.get(&id).is_none_or(|hit| {
            hit.revision != o.entity_revision || hit.pending_creations != o.pending_creates.len()
        }) {
            let live = self.read_live(o, id);
            self.cache_p.insert(id, live);
        }
        &self.cache_p[&id]
    }

    /// `extractQuantitiesOnDemand`.
    pub(crate) fn qsets(&mut self, id: u32) -> Vec<QSet> {
        if let Some(hit) = self.cache_q.get(&id) {
            return hit.clone();
        }
        let ids = self.qsets_of.get(&id).cloned().unwrap_or_default();
        let sets: Vec<QSet> = ids.iter().filter_map(|&q| self.read_qset(q)).collect();
        self.cache_q.insert(id, sets.clone());
        sets
    }

    /// Replay looks up the original owners. For export, a relationship edit
    /// can give a different owner the same source quantities (#14625).
    pub(super) fn attached_qsets(&mut self, id: u32, rels: &[(u32, u32)]) -> Vec<QSet> {
        let mut seen = HashSet::new();
        let ids: Vec<_> = rels.iter()
            .map(|&(_, set)| set)
            .filter(|&set| seen.insert(set) && self.src.type_of(set).as_deref() == Some("IFCELEMENTQUANTITY"))
            .collect();
        if self.qsets_of.get(&id) == Some(&ids) {
            return self.qsets(id);
        }
        ids.into_iter().filter_map(|set| self.read_qset(set)).collect()
    }

    /// Complex values are budgeted by position in the source set. A live
    /// listing can move the member, so find its original position by id.
    fn source_member_indices(&self, set: u32) -> HashMap<u32, usize> {
        let source = self.src.entity(set).filter(|(ty, _)| ty == "IFCPROPERTYSET");
        let items = source.as_ref().and_then(|(_, attrs)| attrs.get(HAS_PROPERTIES_SLOT)?.as_arr()).unwrap_or(&[]);
        let mut first_index = HashMap::with_capacity(items.len());
        for (index, item) in items.iter().enumerate() {
            if let JsVal::Num(n) = item {
                first_index.entry(*n as u32).or_insert(index);
            }
        }
        first_index
    }

    /// `extractPsetMemberRows`: each live member's row, from its record as the
    /// export writes it and under its Name. A complex member's parts come from
    /// set `set`'s source listing where the source set lists it, else the
    /// budget marker.
    pub(crate) fn member_rows(&self, o: &Overlay, set: u32, members: &[LiveMember]) -> Vec<Prop> {
        let first_index = self.source_member_indices(set);
        members
            .iter()
            .map(|m| {
                let index = first_index.get(&m.id).copied().unwrap_or(usize::MAX);
                self.row(o, set, index, &m.ty, &m.attrs, &m.name)
            })
            .collect()
    }

    /// One property row of set `set`, its member at `index` read under `name`.
    fn row(&self, o: &Overlay, set: u32, index: usize, pty: &str, pattrs: &[JsVal], name: &str) -> Prop {
        let (ty, value, data_type) = if pty == "IFCCOMPLEXPROPERTY" {
            self.complex_values().get(&(set, index)).cloned().unwrap_or_else(complex::budget_spent)
        } else {
            self.property_value(pty, pattrs)
        };
        let unit = explicit_unit(self, o, pty, pattrs);
        Prop { name: name.to_string(), ty, value, unit, data_type }
    }

    /// `parsePropertyValueWithComplex` for a non-complex property: an
    /// `IfcPropertyReferenceValue` reads as the referenced object's `Name`,
    /// else its `Identification`, else `#<id>`
    /// (`property-reference-value.ts`, #5475).
    fn property_value(&self, ty: &str, attrs: &[JsVal]) -> (u8, Value, Option<String>) {
        if ty == "IFCPROPERTYREFERENCEVALUE" {
            if let Some(JsVal::Num(n)) = attrs.get(slot::IfcPropertyReferenceValue::PROPERTY_REFERENCE.index()) {
                if let Some(label) = self.referenced_label(*n as u32) {
                    return (pvt::STRING, Value::String(label), None);
                }
            }
        }
        parse_property_value(ty, attrs)
    }

    fn referenced_label(&self, id: u32) -> Option<String> {
        let (ty, attrs) = self.src.entity(id)?;
        let names = ifc_lite_core::IfcType::from_str(&ty).attribute_names();
        ["Name", "Identification"].iter().find_map(|wanted| {
            let index = names.iter().position(|n| n == wanted)?;
            attrs.get(index).and_then(JsVal::as_str).filter(|s| !s.trim().is_empty()).map(str::to_string)
        })
    }

    /// `readQuantitySet`, with `collectQuantitiesFromRefs`.
    fn read_qset(&self, qid: u32) -> Option<QSet> {
        let (_, attrs) = self.src.entity(qid)?;
        let name = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str).unwrap_or("").to_string();
        let mut quantities = Vec::new();
        if let Some(JsVal::Arr(items)) = attrs.get(slot::IfcElementQuantity::QUANTITIES.index()) {
            for item in items {
                let JsVal::Num(n) = item else { continue };
                let Some((qty_type, qattrs)) = self.src.entity(*n as u32) else { continue };
                if qty_type == "IFCPHYSICALCOMPLEXQUANTITY" {
                    continue;
                }
                let qname = qattrs.first().and_then(JsVal::as_str).unwrap_or("");
                if qname.is_empty() {
                    continue;
                }
                // `collectQuantitiesFromRefs` drops a measure the double range
                // cannot hold (an overflow or malformed literal, kept as raw
                // text by the tokenizer, D13) rather than writing a fabricated
                // `0.` (#7770). Anything else non-numeric, `$` included, reads
                // as `0` there, so it does here.
                let raw = qattrs.get(quantity_value_slot(&qty_type));
                if raw.is_some_and(is_unrepresentable_numeric) {
                    continue;
                }
                let value = raw.and_then(JsVal::as_num).unwrap_or(0.0);
                quantities.push(Quantity { name: qname.to_string(), ty: quantity_type_of(&qty_type), value });
            }
        }
        (!quantities.is_empty()).then_some(QSet { name, source: Some(qid), quantities })
    }
}

pub(super) fn quantity_value_slot(upper: &str) -> usize {
    match upper {
        "IFCQUANTITYLENGTH" => slot::IfcQuantityLength::LENGTH_VALUE.index(),
        "IFCQUANTITYAREA" => slot::IfcQuantityArea::AREA_VALUE.index(),
        "IFCQUANTITYVOLUME" => slot::IfcQuantityVolume::VOLUME_VALUE.index(),
        "IFCQUANTITYCOUNT" => slot::IfcQuantityCount::COUNT_VALUE.index(),
        "IFCQUANTITYWEIGHT" => slot::IfcQuantityWeight::WEIGHT_VALUE.index(),
        "IFCQUANTITYTIME" => slot::IfcQuantityTime::TIME_VALUE.index(),
        "IFCQUANTITYNUMBER" => slot::IfcQuantityNumber::NUMBER_VALUE.index(),
        _ => slot::IfcQuantityCount::COUNT_VALUE.index(),
    }
}

/// `QUANTITY_TYPE_MAP`, defaulting to Count.
pub(crate) fn quantity_type_of(upper: &str) -> u8 {
    match upper {
        "IFCQUANTITYLENGTH" => qty::LENGTH,
        "IFCQUANTITYAREA" => qty::AREA,
        "IFCQUANTITYVOLUME" => qty::VOLUME,
        "IFCQUANTITYCOUNT" => qty::COUNT,
        "IFCQUANTITYWEIGHT" => qty::WEIGHT,
        "IFCQUANTITYTIME" => qty::TIME,
        "IFCQUANTITYNUMBER" => qty::NUMBER,
        _ => qty::COUNT,
    }
}

/// Reference ids in one attribute: a single `#id` or a list of them.
pub(crate) fn refs(v: Option<&JsVal>) -> Vec<u32> {
    match v {
        Some(JsVal::Num(n)) if *n >= 1.0 => vec![*n as u32],
        Some(JsVal::Arr(items)) => items
            .iter()
            .filter_map(|i| match i {
                JsVal::Num(n) if *n >= 1.0 => Some(*n as u32),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// The sets a `RelatingPropertyDefinition` names: [`refs`], also inside the
/// typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))` (#14625).
pub(crate) fn definition_refs(v: Option<&JsVal>) -> Vec<u32> {
    match v.and_then(JsVal::as_arr) {
        Some([JsVal::Str(name), sets]) if name.eq_ignore_ascii_case(crate::step_reference_list::DEFINITION_SET) => refs(Some(sets)),
        _ => refs(v),
    }
}

/// The unit symbol `resolvePropertyUnit` reports for an explicit `Unit`.
///
/// Only its ability to name a project LENGTH unit reaches the file (the
/// regenerated line writes `findUnitId(symbol)` or `$`), and no SI, derived or
/// monetary symbol normalises to a length-unit NAME. A conversion-based unit's
/// symbol can: an uncommon name passes through `conversionUnitSymbol`
/// unchanged. So SI and derived units report a symbol that cannot match, and
/// conversion-based ones report the symbol of the name they have now (#15062).
fn explicit_unit(base: &BaseSets<'_, '_>, o: &Overlay, ty: &str, attrs: &[JsVal]) -> Option<String> {
    let slot = match ty {
        "IFCPROPERTYBOUNDEDVALUE" => slot::IfcPropertyBoundedValue::UNIT.index(),
        "IFCPROPERTYSINGLEVALUE" => slot::IfcPropertySingleValue::UNIT.index(),
        "IFCPROPERTYLISTVALUE" => slot::IfcPropertyListValue::UNIT.index(),
        _ => return None,
    };
    let unit_ref = attrs.get(slot)?.as_num()? as u32;
    match base.live(o, unit_ref) {
        Some((uty, uattrs)) if uty == "IFCCONVERSIONBASEDUNIT" => {
            let name = uattrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str).unwrap_or("");
            Some(super::units::conversion_unit_symbol(name))
        }
        _ => Some(format!("#{unit_ref}")),
    }
}

#[cfg(test)]
#[path = "base_tests.rs"]
mod tests;
