// SPDX-License-Identifier: MPL-2.0
//! Export-scoped `Unit` resolver and synthesizer (`step-unit-reference.ts`,
//! `unit-choice.ts`) for regenerated properties and quantities (#14673).

use std::collections::HashMap;

use ifc_lite_core::project_units::measure::{measure_unit, MeasureUnit};

use super::base::{Prop, Quantity};
use super::collect::is_type_class;
use super::named_units::{
    derived_length_power, same_scale, standard_unit, standard_unit_lines, SCALE_TOLERANCE,
};
use super::pass::Pass;
use super::quantity_sources::QuantityCopy;
use super::unit_resolve::{find_file_unit, former_project_unit, resolve_unit_record, FileUnit, FoundUnit};
use super::units::{
    assigned_length, assigned_units, describe_element, fits, live_record, needed_unit_type, source_quantity_units,
    SourceQtyUnit, NAMED_UNIT_RECORDS, UNIT_RECORDS,
};
use super::values::Unwritable;

const NAMED_VALUES: usize = 3;
const UNREADABLE: &str = "";

struct UnitUse<'a> {
    measure: Option<&'a str>,
    si_scale: Option<f64>,
    count_only: bool,
    named_only: bool,
    subject: String,
    entity_id: u32,
    quantity_type: Option<&'a str>,
}

fn quantity_unit_need(ifc_type: &str) -> (Option<&'static str>, bool) {
    match ifc_type {
        "IFCQUANTITYLENGTH" => (Some("IFCLENGTHMEASURE"), false),
        "IFCQUANTITYAREA" => (Some("IFCAREAMEASURE"), false),
        "IFCQUANTITYVOLUME" => (Some("IFCVOLUMEMEASURE"), false),
        "IFCQUANTITYWEIGHT" => (Some("IFCMASSMEASURE"), false),
        "IFCQUANTITYTIME" => (Some("IFCTIMEMEASURE"), false),
        "IFCQUANTITYCOUNT" => (Some("IFCCOUNTMEASURE"), true),
        "IFCQUANTITYNUMBER" => (Some("IFCNUMERICMEASURE"), false),
        _ => (None, false),
    }
}

fn property_measure<'a>(value_str: &'a str, data_type: Option<&'a str>) -> Option<&'a str> {
    let rest = value_str.strip_prefix('(').unwrap_or(value_str);
    if let Some(open) = rest.find('(') {
        let head = &rest[..open];
        if !head.is_empty() && head.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Some(head);
        }
    }
    data_type
}

fn can_name(pass: &Pass<'_, '_>, id: u32) -> bool {
    pass.will_be_emitted(id) && !pass.skip.contains(&id)
}

fn unit_ids_in_order(pass: &Pass<'_, '_>, types: &[&str]) -> Vec<u32> {
    let place = |id: u32| (pass.src.span(id).map_or(usize::MAX, |(start, _)| start), id);
    let mut out = Vec::new();
    for ty in types {
        let mut ids = pass.of_type(ty);
        ids.sort_unstable_by_key(|&id| place(id));
        out.extend(ids);
    }
    out
}

struct LostEntry {
    count: usize,
    first: Vec<(String, u32)>,
}

/// Export-scoped unit resolver and synthesizer (`createUnitWriter`).
pub(crate) struct UnitWriter {
    written: HashMap<(String, String), u32>,
    lost_order: Vec<String>,
    lost: HashMap<String, LostEntry>,
    pending: Vec<(u32, String)>,
    file_units: Option<Vec<FileUnit>>,
    named_units: Option<Vec<FileUnit>>,
    assigned: Option<Vec<u32>>,
    has_project: Option<bool>,
    source_qty_units: HashMap<u32, HashMap<String, SourceQtyUnit>>,
}

impl UnitWriter {
    pub(crate) fn new() -> Self {
        UnitWriter {
            written: HashMap::new(),
            lost_order: Vec::new(),
            lost: HashMap::new(),
            pending: Vec::new(),
            file_units: None,
            named_units: None,
            assigned: None,
            has_project: None,
            source_qty_units: HashMap::new(),
        }
    }

    fn has_project(&mut self, pass: &Pass<'_, '_>) -> bool {
        *self.has_project.get_or_insert_with(|| !pass.of_type("IFCPROJECT").is_empty())
    }

    fn assigned_list(&mut self, pass: &Pass<'_, '_>) -> &[u32] {
        self.assigned.get_or_insert_with(|| assigned_units(pass).unwrap_or_default()).as_slice()
    }

    fn nameable_units(&mut self, pass: &Pass<'_, '_>, named_only: bool) -> &[FileUnit] {
        let slot = if named_only { &mut self.named_units } else { &mut self.file_units };
        slot.get_or_insert_with(|| {
            let types = if named_only { NAMED_UNIT_RECORDS } else { UNIT_RECORDS };
            unit_ids_in_order(pass, types)
                .into_iter()
                .filter(|&id| can_name(pass, id))
                .filter_map(|id| resolve_unit_record(&|r| live_record(pass, r), id, false))
                .collect()
        })
        .as_slice()
    }

    fn lose(&mut self, name: &str, subject: String, entity_id: u32) {
        let key = name.to_string();
        if !self.lost.contains_key(&key) {
            self.lost_order.push(key.clone());
        }
        let entry = self.lost.entry(key).or_insert_with(|| LostEntry { count: 0, first: Vec::new() });
        entry.count += 1;
        if entry.first.len() < NAMED_VALUES {
            entry.first.push((subject, entity_id));
        }
    }

    fn left_out(pass: &Pass<'_, '_>, quantity_type: Option<&str>) -> bool {
        quantity_type.is_some_and(|qt| crate::schema_quantity_number::omits(qt, pass.count_schema))
    }

    /// Resolve a regenerated property's `Unit` token (`#id` or `$`).
    pub(crate) fn resolve_property_unit(
        &mut self,
        pass: &mut Pass<'_, '_>,
        host: u32,
        pset_name: &str,
        prop: &Prop,
        value_str: &str,
    ) -> Result<String, Unwritable> {
        let Some(name) = prop.unit.as_deref().filter(|u| !u.is_empty()) else {
            return Ok("$".to_string());
        };
        let use_info = UnitUse {
            measure: property_measure(value_str, prop.data_type.as_deref()),
            si_scale: prop.unit_si_scale,
            count_only: false,
            named_only: false,
            subject: format!("{pset_name}.{}", prop.name),
            entity_id: host,
            quantity_type: None,
        };
        Ok(self.reference(pass, name, use_info)?.map_or_else(|| "$".to_string(), |u| format!("#{u}")))
    }

    /// Resolve a regenerated quantity's `Unit` token (`#id` or `$`).
    pub(crate) fn resolve_quantity_unit(
        &mut self, pass: &mut Pass<'_, '_>, host: u32, qset: &QuantityCopy, q: &Quantity, entity: &str,
    ) -> Result<String, Unwritable> {
        if let Some(u) = self.kept_quantity_unit(pass, host, qset, q, entity) {
            return Ok(format!("#{u}"));
        }
        self.resolve_new_quantity_unit(pass, host, &qset.name, q, entity)
    }

    /// Resolve a named `Unit` token (`#id` or `$`) for a quantity of `entity` (`quantityUnitReference`).
    pub(crate) fn resolve_named_quantity_unit(
        &mut self, pass: &mut Pass<'_, '_>, host: u32, subject: String, entity: &str, name: &str, si_scale: Option<f64>,
    ) -> Result<String, Unwritable> {
        let (measure, count_only) = quantity_unit_need(entity);
        let use_info = UnitUse { measure, si_scale, count_only, named_only: true, subject, entity_id: host, quantity_type: Some(entity) };
        Ok(self.reference(pass, name, use_info)?.map_or_else(|| "$".to_string(), |u| format!("#{u}")))
    }

    /// Resolve a newly emitted quantity's `Unit` token (`#id` or `$`) (`generateQuantityAtom`).
    pub(crate) fn resolve_new_quantity_unit(
        &mut self, pass: &mut Pass<'_, '_>, host: u32, set_name: &str, q: &Quantity, entity: &str,
    ) -> Result<String, Unwritable> {
        if let Some(name) = q.unit.as_deref().or(q.explicit_unit.as_deref()) {
            let si_scale = q.unit_si_scale.or_else(|| {
                (q.explicit_unit.as_deref() == Some(name)).then_some(q.explicit_unit_si_scale).flatten()
            });
            return self.resolve_named_quantity_unit(pass, host, format!("{set_name}.{}", q.name), entity, name, si_scale);
        }
        if q.explicit_unit_unresolved && !Self::left_out(pass, Some(entity)) {
            self.lose(UNREADABLE, format!("{set_name}.{}", q.name), host);
        }
        Ok("$".to_string())
    }

    /// Record a source quantity unit dropped because its quantity kind changed (`reportDropped`).
    pub(crate) fn report_dropped_unit(&mut self, pass: &Pass<'_, '_>, host: u32, subject: String, entity: &str, unit_id: Option<u32>) {
        if Self::left_out(pass, Some(entity)) {
            return;
        }
        let symbol = unit_id.and_then(|u| resolve_unit_record(&|r| live_record(pass, r), u, false)).map(|u| u.symbol);
        self.lose(symbol.as_deref().unwrap_or(UNREADABLE), subject, host);
    }

    fn reference(&mut self, pass: &mut Pass<'_, '_>, name: &str, u: UnitUse<'_>) -> Result<Option<u32>, Unwritable> {
        if Self::left_out(pass, u.quantity_type) {
            return Ok(None);
        }
        let text = name.trim();
        if text.is_empty() {
            return Ok(None);
        }
        if u.count_only || !self.has_project(pass) {
            self.lose(text, u.subject, u.entity_id);
            return Ok(None);
        }
        let unit_type = needed_unit_type(u.measure);
        let explicit_digits = text
            .strip_prefix('#')
            .filter(|d| d.as_bytes().first().is_some_and(|b| (b'1'..=b'9').contains(b)) && d.bytes().all(|b| b.is_ascii_digit()));
        if let Some(digits) = explicit_digits {
            let valid = digits.parse::<u32>().ok().filter(|&id| can_name(pass, id) && fits(pass, id, unit_type, u.named_only));
            if let Some(id) = valid {
                return Ok(Some(id));
            }
            self.lose(text, u.subject, u.entity_id);
            return Ok(None);
        }
        if let Some(id) = u.si_scale.is_none().then(|| assigned_length(pass, text, u.measure, None)).flatten() {
            return Ok(Some(id));
        }
        match find_file_unit(self.nameable_units(pass, u.named_only), text, unit_type, u.si_scale) {
            FoundUnit::One(id) => return Ok(Some(id)),
            FoundUnit::Ambiguous => {
                self.lose(text, u.subject, u.entity_id);
                return Ok(None);
            }
            FoundUnit::None => {}
        }
        let std_match = (unit_type != Some(None))
            .then(|| standard_unit(text, unit_type.flatten()))
            .flatten()
            .filter(|su| u.si_scale.is_none_or(|s| same_scale(su.si_scale, s, SCALE_TOLERANCE)));
        if let Some(std_unit) = std_match {
            let key = (std_unit.unit_type.to_string(), std_unit.symbol.clone());
            if let Some(&id) = self.written.get(&key) {
                return Ok(Some(id));
            }
            let (id, lines) = standard_unit_lines(&std_unit, &mut || pass.allocate())?;
            self.written.insert(key, id);
            self.pending.extend(lines);
            return Ok(Some(id));
        }
        let Some(kind) = u.measure.and_then(measure_unit).filter(|k| !matches!(k, MeasureUnit::Dimensionless)) else {
            self.lose(text, u.subject, u.entity_id);
            return Ok(None);
        };
        let states = |cand: Option<&(String, f64)>| {
            cand.is_some_and(|(sym, sc)| sym == text && u.si_scale.is_none_or(|s| *sc == s))
        };
        if states(self.current_project_unit(pass, unit_type, kind).as_ref()) {
            return Ok(None);
        }
        if u.named_only
            && pass.type_of(u.entity_id).is_some_and(|t| is_type_class(&t))
            && states(u.measure.and_then(|m| former_project_unit(pass.src, m)).as_ref())
        {
            let quoted_name = serde_json::to_string(text).unwrap_or_else(|_| format!("\"{text}\""));
            return Err(Unwritable(format!(
                "Type quantity {} of #{} names the unit {quoted_name}, which the project no longer uses and no record it could reference states",
                u.subject, u.entity_id
            )));
        }
        self.lose(text, u.subject, u.entity_id);
        Ok(None)
    }

    fn current_project_unit(
        &mut self,
        pass: &Pass<'_, '_>,
        unit_type: Option<Option<&str>>,
        kind: MeasureUnit,
    ) -> Option<(String, f64)> {
        let assigned = self.assigned_list(pass).to_vec();
        if let Some(id) = assigned.iter().copied().find(|&each| fits(pass, each, unit_type, false)) {
            return resolve_unit_record(&|r| live_record(pass, r), id, false).map(|u| (u.symbol, u.si_scale));
        }
        let MeasureUnit::Typed { unit_type: ut, default_symbol } = kind else { return None };
        let power = match ut {
            "AREAUNIT" => Some(2),
            "VOLUMEUNIT" => Some(3),
            _ => None,
        };
        let len_power = power.and_then(|p| {
            assigned
                .iter()
                .copied()
                .find(|&each| fits(pass, each, Some(Some("LENGTHUNIT")), false))
                .map(|id| (p, id))
        });
        if let Some((p, len_id)) = len_power {
            let len = resolve_unit_record(&|r| live_record(pass, r), len_id, false)?;
            return derived_length_power(&len.symbol, len.si_scale, p, default_symbol);
        }
        Some((default_symbol.to_string(), 1.0))
    }

    fn kept_quantity_unit(
        &mut self,
        pass: &Pass<'_, '_>,
        host: u32,
        qset: &QuantityCopy,
        q: &Quantity,
        ifc_type: &str,
    ) -> Option<u32> {
        let set_id = qset.source_units_set?;
        let edit = pass.overlay.quants.get(&(host, qset.name.clone(), q.name.clone())).or_else(|| {
            qset.source_file_name
                .as_deref()
                .and_then(|old| pass.overlay.quants.get(&(host, old.to_string(), q.name.clone())))
        }).filter(|m| !super::quantity_values::refused_quantity_edit(m, Some(q)));
        if edit.is_some_and(|e| e.unit_removed || e.unit.as_deref().is_some_and(|u| q.explicit_unit.as_deref() != Some(u))) {
            return None;
        }
        let (unit, matches_type) = {
            let units = self
                .source_qty_units
                .entry(set_id)
                .or_insert_with(|| source_quantity_units(pass, set_id));
            let source = units.get(&q.name)?;
            (source.unit?, source.types.contains(ifc_type))
        };
        if matches_type {
            return unit.filter(|&u| can_name(pass, u));
        }
        if edit.is_some() {
            self.report_dropped_unit(pass, host, format!("{}.{}", qset.name, q.name), ifc_type, unit);
        }
        None
    }

    pub(crate) fn take_lines(&mut self) -> Vec<(u32, String)> {
        std::mem::take(&mut self.pending)
    }

    pub(crate) fn warnings(&self, pass: &Pass<'_, '_>) -> Vec<String> {
        self.lost_order
            .iter()
            .filter_map(|name| {
                let entry = self.lost.get(name)?;
                let named = entry
                    .first
                    .iter()
                    .map(|(subject, entity_id)| format!("{subject} of {}", describe_element(pass, *entity_id)))
                    .collect::<Vec<_>>()
                    .join(", ");
                let more = if entry.count > entry.first.len() {
                    format!(" and {} more", entry.count - entry.first.len())
                } else {
                    String::new()
                };
                let prefix = if name == UNREADABLE {
                    "A unit without a readable name".to_string()
                } else {
                    let quoted_name = serde_json::to_string(name).unwrap_or_else(|_| format!("\"{name}\""));
                    format!("The unit {quoted_name}")
                };
                let target = if entry.count == 1 { named } else { format!("{} values: {named}{more}", entry.count) };
                let tail = if entry.count == 1 { "The value was" } else { "The values were" };
                Some(format!("{prefix} could not be written for {target}. {tail} saved without a unit and will be read in the project's unit."))
            })
            .collect()
    }
}
