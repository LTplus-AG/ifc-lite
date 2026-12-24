// SPDX-License-Identifier: MPL-2.0
//! The `Unit` reference of a generated property or quantity (#14673,
//! `step-unit-reference.ts`). An edit names its unit (`mm`, `MILLIMETRE`), the
//! record needs the express id of an `IfcUnit`: the file's own record of that
//! unit, else one written with the value. A value saved without its unit reads
//! in the project's unit, a silent 1000x for 30 mm in a metre file, so a unit
//! that can be neither found nor written is reported in the warnings.

use std::collections::HashMap;

use ifc_lite_core::project_units::measure_unit;
use ifc_lite_core::project_units::named::{find_file_unit, is_same_scale, standard_unit, FileUnit, FoundUnit, StandardUnit, UnitNeed};
use ifc_lite_core::project_units::MeasureUnit;
use ifc_lite_core::{slot, IfcType};

use crate::step_text::quoted;

use super::collect::is_type_class;
use super::jsval::{to_step_real, JsVal};
use super::pass::Pass;
use super::unit_records::{clean_enum, current_project_unit, declared_unit, live_record, source_project_unit};
use super::units::{find_length_unit_reference, normalize_map_unit_name};
use super::values::Unwritable;

/// The records a unit is looked for in, by class, in this order.
const UNIT_RECORDS: [&str; 5] =
    ["IFCSIUNIT", "IFCCONVERSIONBASEDUNIT", "IFCCONVERSIONBASEDUNITWITHOFFSET", "IFCDERIVEDUNIT", "IFCMONETARYUNIT"];

/// Values a warning names before it only counts the rest.
const NAMED_VALUES: usize = 3;
/// The unit name a value without a readable one is listed under; no edit can name it, names are trimmed.
const UNREADABLE: &str = "";

/// The value a unit is needed for.
#[derive(Clone, Copy)]
pub(crate) struct UnitUse<'u> {
    pub(crate) entity: u32,
    pub(crate) set: &'u str,
    pub(crate) member: &'u str,
    /// The class of a quantity, `None` for a property. Its `Unit` is an `IfcNamedUnit`: no derived unit and no currency.
    pub(crate) quantity: Option<&'static str>,
}

/// What a unit name leads to for a kind of value.
#[derive(Clone, Copy)]
enum Resolution {
    Unit(u32),
    /// It is the unit of the project, which `$` means.
    Inherited,
    /// It was the unit of the project in the file, and no longer is.
    Superseded,
    Lost,
}

/// The unit name, the measure, whether it is for a quantity, and the bits of the size.
type Asked = (String, Option<String>, bool, Option<u64>);

struct Lost {
    unit: String,
    count: usize,
    first: Vec<(String, u32)>,
}

/// One per export: the units it adds are shared by every value that names them.
#[derive(Default)]
pub(crate) struct UnitWriter {
    file_units: Option<Vec<FileUnit>>,
    resolved: HashMap<Asked, Resolution>,
    written: Vec<(&'static str, String, u32)>,
    pending: Vec<(u32, String)>,
    lost: Vec<Lost>,
}

/// The measure a quantity states its value in; a count has no unit.
fn quantity_measure(class: &str) -> Option<&'static str> {
    Some(match class {
        "IFCQUANTITYLENGTH" => "IFCLENGTHMEASURE",
        "IFCQUANTITYAREA" => "IFCAREAMEASURE",
        "IFCQUANTITYVOLUME" => "IFCVOLUMEMEASURE",
        "IFCQUANTITYWEIGHT" => "IFCMASSMEASURE",
        "IFCQUANTITYTIME" => "IFCTIMEMEASURE",
        "IFCQUANTITYNUMBER" => "IFCNUMERICMEASURE",
        _ => return None,
    })
}

/// `neededUnitType`. A ratio, a count or a pH value has no dimension, so a unit that has one is never its unit.
fn needed(measure: Option<&str>) -> UnitNeed<'static> {
    match measure.and_then(measure_unit) {
        None => UnitNeed::Any,
        Some(MeasureUnit::Monetary) => UnitNeed::Money,
        Some(MeasureUnit::Typed { unit_type, .. }) => UnitNeed::Typed(unit_type),
        Some(MeasureUnit::Dimensionless) => UnitNeed::Typed("USERDEFINED"),
    }
}

fn is_named_unit(pass: &Pass<'_, '_>, id: u32) -> bool {
    !matches!(pass.type_of(id).as_deref(), Some("IFCDERIVEDUNIT" | "IFCMONETARYUNIT"))
}

fn file_unit(pass: &Pass<'_, '_>, id: u32) -> Option<FileUnit> {
    let unit = declared_unit(&|id| live_record(pass, id), id, false)?;
    let value = unit.value.filter(|_| unit.unit_type.is_none() == unit.monetary)?;
    Some(FileUnit { id, unit_type: unit.unit_type, symbol: value.symbol, si_scale: value.si_scale, si_offset: value.si_offset })
}

/// `readFileUnits`: every unit of the file as the session leaves it. One without a size is left out.
fn file_units(pass: &Pass<'_, '_>) -> Vec<FileUnit> {
    UNIT_RECORDS.iter().flat_map(|class| pass.of_type(class)).filter(|&id| can_name(pass, id)).filter_map(|id| file_unit(pass, id)).collect()
}

fn can_name(pass: &Pass<'_, '_>, id: u32) -> bool {
    pass.will_be_emitted(id) && !pass.left_out.contains(&id)
}

/// `findUnitId`: the project's length unit of that name. `normalize_map_unit_name` drops every
/// separator and then a plural S, so `metre/s` would come back as a metre: a name it changed has to
/// be a length unit as it stands. A project may also call another size by that name, so the size has
/// to be the standard one, or `si_scale` when the name was read from a record; a name of the file's
/// own must not stand for two sizes in it.
pub(crate) fn find_unit_id(pass: &Pass<'_, '_>, unit: &str, si_scale: Option<f64>) -> Option<u32> {
    let length = UnitNeed::Typed("LENGTHUNIT");
    let name = normalize_map_unit_name(unit);
    let standard = standard_unit(unit, Some("LENGTHUNIT")).is_some();
    if !standard && name != unit.trim().to_uppercase().split_whitespace().collect::<Vec<_>>().join(" ") {
        return None;
    }
    let id = find_length_unit_reference(&name, pass)?;
    let agrees = if standard || si_scale.is_some() {
        file_unit(pass, id).is_some_and(|own| find_file_unit(&[own], unit, length, si_scale) != FoundUnit::None)
    } else {
        let units = file_units(pass);
        let mut sizes = units.iter()
            .filter(|unit| length.admits(unit.unit_type.as_deref()) && normalize_map_unit_name(&unit.symbol) == name)
            .map(|unit| unit.si_scale);
        sizes.next().is_none_or(|first| sizes.all(|size| is_same_scale(size, first)))
    };
    agrees.then_some(id)
}

/// `#5`, or `$` for none.
pub(crate) fn unit_token(id: Option<u32>) -> String {
    id.map_or_else(|| "$".to_string(), |id| format!("#{id}"))
}

/// `IfcDimensionalExponents` and measure of each dimension [`standard_unit`] has a conversion in.
fn conversion_dimension(unit_type: &str) -> (&'static str, &'static str) {
    match unit_type {
        "AREAUNIT" => ("2,0,0,0,0,0,0", "IFCAREAMEASURE"),
        "VOLUMEUNIT" => ("3,0,0,0,0,0,0", "IFCVOLUMEMEASURE"),
        "PLANEANGLEUNIT" => ("0,0,0,0,0,0,0", "IFCPLANEANGLEMEASURE"),
        "MASSUNIT" => ("0,1,0,0,0,0,0", "IFCMASSMEASURE"),
        "TIMEUNIT" => ("0,0,1,0,0,0,0", "IFCTIMEMEASURE"),
        "FORCEUNIT" => ("1,1,-2,0,0,0,0", "IFCFORCEMEASURE"),
        "PRESSUREUNIT" => ("-1,1,-2,0,0,0,0", "IFCPRESSUREMEASURE"),
        "ENERGYUNIT" => ("2,1,-2,0,0,0,0", "IFCENERGYMEASURE"),
        _ => ("1,0,0,0,0,0,0", "IFCLENGTHMEASURE"),
    }
}

impl UnitWriter {
    /// The express id to write as `Unit`, or `None` for `$`. `measure` is the type the value is written as;
    /// `si_scale` the size of the unit, when the name was read from a record that gave one.
    pub(crate) fn reference(
        &mut self,
        pass: &mut Pass<'_, '_>,
        name: &str,
        measure: Option<&str>,
        si_scale: Option<f64>,
        value: UnitUse<'_>,
    ) -> Result<Option<u32>, Unwritable> {
        let name = name.trim();
        if name.is_empty() || left_out(pass, value) {
            return Ok(None);
        }
        let measure = match value.quantity {
            Some(class) => quantity_measure(class),
            None => measure,
        };
        let asked = (name.to_string(), measure.map(str::to_string), value.quantity.is_some(), si_scale.map(f64::to_bits));
        let resolution = match self.resolved.get(&asked) {
            Some(&known) => known,
            None => {
                // A count has no unit, and a file without its project no unit context (#14048).
                let has_none = (value.quantity.is_some() && measure.is_none()) || pass.of_type("IFCPROJECT").is_empty();
                let found = if has_none { Resolution::Lost } else { self.resolve(pass, name, measure, si_scale, value.quantity.is_some())? };
                self.resolved.insert(asked, found);
                found
            }
        };
        match resolution {
            Resolution::Unit(id) => return Ok(Some(id)),
            Resolution::Inherited => return Ok(None),
            Resolution::Superseded if value.quantity.is_some() && pass.type_of(value.entity).is_some_and(|t| is_type_class(&t)) => {
                return Err(Unwritable(format!(
                    "Type quantity {}.{} of #{} names the unit {}, which the project no longer uses and no record it could reference states",
                    value.set, value.member, value.entity, json(name)
                )));
            }
            Resolution::Superseded | Resolution::Lost => self.lose(name, value),
        }
        Ok(None)
    }

    fn resolve(&mut self, pass: &mut Pass<'_, '_>, name: &str, measure: Option<&str>, si_scale: Option<f64>, named_only: bool) -> Result<Resolution, Unwritable> {
        let need = needed(measure);
        // The readers show a unit they have no symbol for as its own record. An edit can name any record, so it has to fit the value.
        if let Some(digits) = name.strip_prefix('#').filter(|d| d.bytes().all(|b| b.is_ascii_digit()) && !d.is_empty() && !d.starts_with('0')) {
            let fits = digits.parse().ok().filter(|&id| can_name(pass, id) && fits(pass, id, need, named_only));
            return Ok(fits.map_or(Resolution::Lost, Resolution::Unit));
        }
        if si_scale.is_none() && need.admits(Some("LENGTHUNIT")) {
            if let Some(id) = find_unit_id(pass, name, None) {
                return Ok(Resolution::Unit(id));
            }
        }
        let units = self.file_units.get_or_insert_with(|| file_units(pass));
        let named: Vec<FileUnit>;
        let units = if named_only {
            named = units.iter().filter(|unit| is_named_unit(pass, unit.id)).cloned().collect();
            &named
        } else {
            &*units
        };
        match find_file_unit(units, name, need, si_scale) {
            FoundUnit::One(unit) => return Ok(Resolution::Unit(unit.id)),
            FoundUnit::Ambiguous => return Ok(Resolution::Lost),
            FoundUnit::None => {}
        }
        let standard = match need {
            UnitNeed::Money => None,
            UnitNeed::Any => standard_unit(name, None),
            UnitNeed::Typed(unit_type) => standard_unit(name, Some(unit_type)),
        };
        if let Some(unit) = standard.filter(|unit| si_scale.is_none_or(|scale| is_same_scale(unit.si_scale, scale))) {
            return self.write(pass, unit).map(Resolution::Unit);
        }
        // `$` reads as the project's unit, so a name that is that unit loses nothing.
        let inherits = |unit: Option<super::unit_records::UnitValue>| unit.is_some_and(|u| u.symbol == name && si_scale.is_none_or(|scale| scale == u.si_scale));
        Ok(match measure {
            Some(measure) if inherits(source_project_unit(pass, measure)) => {
                // The session may have given the project another unit, in which `$` would now be read.
                if inherits(current_project_unit(pass, measure)) { Resolution::Inherited } else { Resolution::Superseded }
            }
            _ => Resolution::Lost,
        })
    }

    /// `unitLines`: the records of a unit the file does not have, once for all values.
    fn write(&mut self, pass: &mut Pass<'_, '_>, unit: StandardUnit) -> Result<u32, Unwritable> {
        if let Some((_, _, id)) = self.written.iter().find(|(unit_type, symbol, _)| *unit_type == unit.unit_type && *symbol == unit.symbol) {
            return Ok(*id);
        }
        let prefix = unit.si_prefix.map_or_else(|| "$".to_string(), |prefix| format!(".{prefix}."));
        let si = format!("IFCSIUNIT(*,.{}.,{prefix},.{}.);", unit.unit_type, unit.si_name);
        let id = if let Some((name, factor)) = unit.conversion {
            let (exponents, measure) = conversion_dimension(unit.unit_type);
            let (dimensions, si_id, factor_id, id) = (pass.allocate()?, pass.allocate()?, pass.allocate()?, pass.allocate()?);
            self.pending.push((dimensions, format!("#{dimensions}=IFCDIMENSIONALEXPONENTS({exponents});")));
            self.pending.push((si_id, format!("#{si_id}={si}")));
            self.pending.push((factor_id, format!("#{factor_id}=IFCMEASUREWITHUNIT({measure}({}),#{si_id});", to_step_real(factor)?)));
            self.pending.push((id, format!("#{id}=IFCCONVERSIONBASEDUNIT(#{dimensions},.{}.,{},#{factor_id});", unit.unit_type, quoted(name))));
            id
        } else {
            let id = pass.allocate()?;
            self.pending.push((id, format!("#{id}={si}")));
            id
        };
        self.written.push((unit.unit_type, unit.symbol, id));
        Ok(id)
    }

    /// `reportDropped`: the file's own unit of a value that changed its kind and so lost it. `None` is a unit that is no
    /// reference, or cannot be told; so is one nothing can read a name from.
    pub(crate) fn report_dropped(&mut self, pass: &Pass<'_, '_>, id: Option<u32>, value: UnitUse<'_>) {
        if !left_out(pass, value) {
            let unit = id.and_then(|id| file_unit(pass, id));
            self.lose(unit.as_ref().map_or(UNREADABLE, |unit| &unit.symbol), value);
        }
    }

    fn lose(&mut self, unit: &str, value: UnitUse<'_>) {
        let at = self.lost.iter().position(|lost| lost.unit == unit).unwrap_or_else(|| {
            self.lost.push(Lost { unit: unit.to_string(), count: 0, first: Vec::new() });
            self.lost.len() - 1
        });
        let lost = &mut self.lost[at];
        lost.count += 1;
        if lost.first.len() < NAMED_VALUES {
            lost.first.push((format!("{}.{}", value.set, value.member), value.entity));
        }
    }

    /// The records of the units written since the last call: they go ahead of the set that names them.
    pub(crate) fn take_lines(&mut self) -> Vec<(u32, String)> {
        std::mem::take(&mut self.pending)
    }

    /// One warning for each unit that was not written, naming the first few values it belongs to.
    pub(crate) fn warnings(self, pass: &Pass<'_, '_>) -> Vec<String> {
        self.lost.iter().map(|Lost { unit, count, first }| {
            let named = first.iter().map(|(value, entity)| format!("{value} of {}", describe_element(pass, *entity))).collect::<Vec<_>>().join(", ");
            let what = if unit == UNREADABLE { "A unit without a readable name".to_string() } else { format!("The unit {}", json(unit)) };
            let (values, were) = match count - first.len() {
                _ if *count == 1 => (named, "The value was"),
                0 => (format!("{count} values: {named}"), "The values were"),
                more => (format!("{count} values: {named} and {more} more"), "The values were"),
            };
            format!("{what} could not be written for {values}. {were} saved without a unit and will be read in the project's unit.")
        }).collect()
    }
}

/// A quantity the finished file leaves out loses no unit; a warning of its own names it (#14882).
fn left_out(pass: &Pass<'_, '_>, value: UnitUse<'_>) -> bool {
    pass.omits_numbers && value.quantity == Some("IFCQUANTITYNUMBER")
}

/// Whether record `id` is a unit of the kind `need`.
fn fits(pass: &Pass<'_, '_>, id: u32, need: UnitNeed<'_>, named_only: bool) -> bool {
    let Some(class) = pass.type_of(id) else { return false };
    if !(UNIT_RECORDS.contains(&class.as_str()) || class == "IFCCONTEXTDEPENDENTUNIT") || (named_only && !is_named_unit(pass, id)) {
        return false;
    }
    match need {
        UnitNeed::Any => true,
        UnitNeed::Money => class == "IFCMONETARYUNIT",
        UnitNeed::Typed(unit_type) => {
            let stated = live_record(pass, id).and_then(|(_, attrs)| clean_enum(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())));
            class != "IFCMONETARYUNIT" && stated.as_deref() == Some(unit_type)
        }
    }
}

fn json(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}

/// An element as a user can find it: `IfcBeam "Beam" (#20)`.
fn describe_element(pass: &Pass<'_, '_>, id: u32) -> String {
    let class = pass.type_of(id).unwrap_or_default();
    let class = IfcType::from_str(&class);
    let record = live_record(pass, id);
    let name = record.as_ref().and_then(|(_, attrs)| attrs.get(slot::IfcRoot::NAME.index())).and_then(JsVal::as_str).unwrap_or("");
    let name = if name.is_empty() { String::new() } else { format!(" {}", json(name)) };
    format!("{}{name} (#{id})", class.name()).trim_start().to_string()
}

#[cfg(test)]
#[path = "unit_writer_tests.rs"]
mod tests;
