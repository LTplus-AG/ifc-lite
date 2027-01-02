// SPDX-License-Identifier: MPL-2.0
//! Standard IFC units by symbol or name (`named-units.ts`) and STEP emission
//! for synthesized unit records (`step-unit-reference.ts`).

use std::collections::HashMap;
use std::sync::OnceLock;

use ifc_lite_core::project_units::symbols::{conversion_unit_symbol, si_unit_symbol_and_scale};
use ifc_lite_core::{SI_PREFIXES, US_SURVEY_FOOT_M};

use crate::step_text::quoted;

use super::jsval::format_step_real;
use super::units::normalize_map_unit_name;
use super::values::Unwritable;

/// Exact-scale tolerance (`sameScale` in `named-units.ts`).
pub(crate) const SCALE_TOLERANCE: f64 = 1e-9;
/// Files round factors to about seven digits; the US survey foot is 2e-6 off
/// the international foot and is not one (`ROUNDED_FACTOR` in `named-units.ts`).
pub(crate) const ROUNDED_FACTOR: f64 = 1e-7;

pub(crate) fn same_scale(a: f64, b: f64, tolerance: f64) -> bool {
    (a - b).abs() <= tolerance * a.abs().max(b.abs())
}

/// A unit with a fixed definition: an SI unit, or a conversion of one.
#[derive(Clone, Debug)]
pub(crate) struct StandardUnit {
    pub(crate) unit_type: &'static str,
    pub(crate) symbol: String,
    pub(crate) si_scale: f64,
    pub(crate) si_prefix: Option<&'static str>,
    pub(crate) si_name: &'static str,
    pub(crate) conversion: Option<(&'static str, f64)>,
}

const SI_UNITS: &[(&str, &str)] = &[
    ("LENGTHUNIT", "METRE"),
    ("AREAUNIT", "SQUARE_METRE"),
    ("VOLUMEUNIT", "CUBIC_METRE"),
    ("MASSUNIT", "GRAM"),
    ("TIMEUNIT", "SECOND"),
    ("PLANEANGLEUNIT", "RADIAN"),
    ("SOLIDANGLEUNIT", "STERADIAN"),
    ("THERMODYNAMICTEMPERATUREUNIT", "KELVIN"),
    ("THERMODYNAMICTEMPERATUREUNIT", "DEGREE_CELSIUS"),
    ("ELECTRICCURRENTUNIT", "AMPERE"),
    ("ELECTRICVOLTAGEUNIT", "VOLT"),
    ("ELECTRICRESISTANCEUNIT", "OHM"),
    ("ELECTRICCAPACITANCEUNIT", "FARAD"),
    ("ELECTRICCHARGEUNIT", "COULOMB"),
    ("ELECTRICCONDUCTANCEUNIT", "SIEMENS"),
    ("POWERUNIT", "WATT"),
    ("ENERGYUNIT", "JOULE"),
    ("FORCEUNIT", "NEWTON"),
    ("PRESSUREUNIT", "PASCAL"),
    ("FREQUENCYUNIT", "HERTZ"),
    ("INDUCTANCEUNIT", "HENRY"),
    ("ILLUMINANCEUNIT", "LUX"),
    ("LUMINOUSFLUXUNIT", "LUMEN"),
    ("LUMINOUSINTENSITYUNIT", "CANDELA"),
    ("MAGNETICFLUXUNIT", "WEBER"),
    ("MAGNETICFLUXDENSITYUNIT", "TESLA"),
    ("AMOUNTOFSUBSTANCEUNIT", "MOLE"),
    ("ABSORBEDDOSEUNIT", "GRAY"),
    ("DOSEEQUIVALENTUNIT", "SIEVERT"),
    ("RADIOACTIVITYUNIT", "BECQUEREL"),
];

const US_SURVEY_FOOT: &str = "US SURVEY FOOT";

type ConvRow = (&'static str, &'static str, f64, Option<&'static str>, &'static str, &'static [&'static str]);

const CONVERSION_UNITS: &[ConvRow] = &[
    ("LENGTHUNIT", "INCH", 0.0254, None, "METRE", &["INCHES"]),
    ("LENGTHUNIT", "FOOT", 0.3048, None, "METRE", &["FEET"]),
    ("LENGTHUNIT", US_SURVEY_FOOT, US_SURVEY_FOOT_M, None, "METRE", &[]),
    ("LENGTHUNIT", "YARD", 0.9144, None, "METRE", &[]),
    ("LENGTHUNIT", "MILE", 1609.344, None, "METRE", &[]),
    ("AREAUNIT", "SQUARE INCH", 0.00064516, None, "SQUARE_METRE", &["in\u{00B2}", "SQUARE INCHES"]),
    ("AREAUNIT", "SQUARE FOOT", 0.09290304, None, "SQUARE_METRE", &["ft\u{00B2}", "SQUARE FEET"]),
    ("AREAUNIT", "SQUARE YARD", 0.83612736, None, "SQUARE_METRE", &["yd\u{00B2}"]),
    ("AREAUNIT", "ACRE", 4046.8564224, None, "SQUARE_METRE", &[]),
    ("VOLUMEUNIT", "CUBIC INCH", 0.000016387064, None, "CUBIC_METRE", &["in\u{00B3}", "CUBIC INCHES"]),
    ("VOLUMEUNIT", "CUBIC FOOT", 0.028316846592, None, "CUBIC_METRE", &["ft\u{00B3}", "CUBIC FEET"]),
    ("VOLUMEUNIT", "CUBIC YARD", 0.764554857984, None, "CUBIC_METRE", &["yd\u{00B3}"]),
    ("VOLUMEUNIT", "LITRE", 0.001, None, "CUBIC_METRE", &["l"]),
    ("PLANEANGLEUNIT", "DEGREE", std::f64::consts::PI / 180.0, None, "RADIAN", &["deg"]),
    ("PLANEANGLEUNIT", "GON", std::f64::consts::PI / 200.0, None, "RADIAN", &["GRAD"]),
    ("MASSUNIT", "POUND", 0.45359237, Some("KILO"), "GRAM", &[]),
    ("MASSUNIT", "OUNCE", 0.028349523125, Some("KILO"), "GRAM", &[]),
    ("MASSUNIT", "TONNE", 1000.0, Some("KILO"), "GRAM", &[]),
    ("FORCEUNIT", "POUND-FORCE", 4.4482216152605, None, "NEWTON", &[]),
    ("FORCEUNIT", "KIP", 4448.2216152605, None, "NEWTON", &[]),
    ("PRESSUREUNIT", "PSI", 6894.757293168361, None, "PASCAL", &[]),
    ("PRESSUREUNIT", "BAR", 100000.0, None, "PASCAL", &[]),
    ("ENERGYUNIT", "BTU", 1055.05585262, None, "JOULE", &[]),
    ("TIMEUNIT", "MIN", 60.0, None, "SECOND", &["MINUTE"]),
    ("TIMEUNIT", "HOUR", 3600.0, None, "SECOND", &[]),
    ("TIMEUNIT", "DAY", 86400.0, None, "SECOND", &[]),
];

fn conversion_dimensions(unit_type: &str) -> (&'static str, &'static str) {
    match unit_type {
        "LENGTHUNIT" => ("1,0,0,0,0,0,0", "IFCLENGTHMEASURE"),
        "AREAUNIT" => ("2,0,0,0,0,0,0", "IFCAREAMEASURE"),
        "VOLUMEUNIT" => ("3,0,0,0,0,0,0", "IFCVOLUMEMEASURE"),
        "PLANEANGLEUNIT" => ("0,0,0,0,0,0,0", "IFCPLANEANGLEMEASURE"),
        "MASSUNIT" => ("0,1,0,0,0,0,0", "IFCMASSMEASURE"),
        "TIMEUNIT" => ("0,0,1,0,0,0,0", "IFCTIMEMEASURE"),
        "FORCEUNIT" => ("1,1,-2,0,0,0,0", "IFCFORCEMEASURE"),
        "PRESSUREUNIT" => ("-1,1,-2,0,0,0,0", "IFCPRESSUREMEASURE"),
        "ENERGYUNIT" => ("2,1,-2,0,0,0,0", "IFCENERGYMEASURE"),
        _ => ("0,0,0,0,0,0,0", "IFCREAL"),
    }
}

/// Fold symbol spellings (`m²`, `m2`, `m^2`, `μm` -> `µm`), keeping case intact.
pub(crate) fn symbol_key(text: &str) -> String {
    let trimmed = text.trim();
    let mut out = String::with_capacity(trimmed.len());
    let mut chars = trimmed.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{00B2}' => out.push('2'),
            '\u{00B3}' => out.push('3'),
            '\u{03BC}' => out.push('\u{00B5}'),
            '^' if chars.peek().is_some_and(char::is_ascii_digit) => {}
            _ => out.push(c),
        }
    }
    out
}

/// Plain ASCII words of a unit name (`nameKey` in `named-units.ts`).
pub(crate) fn name_key(text: &str) -> Option<String> {
    let words = text.trim().to_ascii_uppercase();
    let first = words.as_bytes().first().copied()?;
    if !first.is_ascii_uppercase()
        || !words.bytes().all(|b| b.is_ascii_uppercase() || matches!(b, b' ' | b'_' | b'.' | b'-'))
    {
        return None;
    }
    let mut collapsed = String::with_capacity(words.len());
    let mut prev_space = false;
    for b in words.bytes() {
        if matches!(b, b' ' | b'_' | b'.' | b'-') {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(b as char);
            prev_space = false;
        }
    }
    let normalized = collapsed.trim().replacen("METER", "METRE", 1).replacen("LITER", "LITRE", 1);
    (!normalized.is_empty()).then_some(normalized)
}

struct UnitTables {
    all: Vec<StandardUnit>,
    by_symbol: HashMap<String, Vec<usize>>,
    by_name: HashMap<String, Vec<usize>>,
}

fn add_index(map: &mut HashMap<String, Vec<usize>>, key: String, idx: usize) {
    let entry = map.entry(key).or_default();
    if !entry.contains(&idx) {
        entry.push(idx);
    }
}

fn add_name_index(map: &mut HashMap<String, Vec<usize>>, name: &str, idx: usize) {
    if let Some(key) = name_key(name) {
        let compact = key.replace(' ', "");
        add_index(map, key, idx);
        add_index(map, compact, idx);
    }
}

fn unit_tables() -> &'static UnitTables {
    static TABLES: OnceLock<UnitTables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let mut all = Vec::new();
        let mut by_symbol = HashMap::new();
        let mut by_name = HashMap::new();
        for &(unit_type, si_name) in SI_UNITS {
            for prefix in std::iter::once(None).chain(SI_PREFIXES.iter().map(|p| Some(p.name))) {
                let Some((symbol, si_scale)) = si_unit_symbol_and_scale(si_name, prefix) else { continue };
                let idx = all.len();
                let unit = StandardUnit { unit_type, symbol, si_scale, si_prefix: prefix, si_name, conversion: None };
                add_index(&mut by_symbol, symbol_key(&unit.symbol), idx);
                add_name_index(&mut by_name, &format!("{}{si_name}", prefix.unwrap_or("")), idx);
                if let Some(p) = prefix {
                    add_name_index(&mut by_name, &format!("{p} {si_name}"), idx);
                    if let Some(power) = si_name.strip_suffix("_METRE").filter(|&p| matches!(p, "SQUARE" | "CUBIC")) {
                        add_name_index(&mut by_name, &format!("{power} {p}METRE"), idx);
                    }
                }
                all.push(unit);
            }
        }
        for &(unit_type, conv_name, factor, prefix, si_name, aliases) in CONVERSION_UNITS {
            let Some((_, base_scale)) = si_unit_symbol_and_scale(si_name, prefix) else { continue };
            let symbol = conversion_unit_symbol(conv_name);
            let idx = all.len();
            let unit = StandardUnit {
                unit_type,
                symbol: symbol.clone(),
                si_scale: factor * base_scale,
                si_prefix: prefix,
                si_name,
                conversion: Some((conv_name, factor)),
            };
            add_index(&mut by_symbol, symbol_key(&symbol), idx);
            for &alias in aliases {
                add_index(&mut by_symbol, symbol_key(alias), idx);
            }
            add_name_index(&mut by_name, conv_name, idx);
            for &alias in aliases {
                add_name_index(&mut by_name, alias, idx);
            }
            all.push(unit);
        }
        UnitTables { all, by_symbol, by_name }
    })
}

/// `standardUnit`: the standard unit a symbol or name stands for, or `None` when
/// none matches or several match and `unit_type` does not decide.
pub(crate) fn standard_unit(name: &str, unit_type: Option<&str>) -> Option<StandardUnit> {
    let tables = unit_tables();
    let one = |indices: Option<&Vec<usize>>| -> Option<StandardUnit> {
        let mut fitting = indices?
            .iter()
            .map(|&i| &tables.all[i])
            .filter(|u| unit_type.is_none_or(|ut| u.unit_type == ut));
        let first = fitting.next()?;
        fitting.next().is_none().then(|| first.clone())
    };
    if let Some(unit) = one(tables.by_symbol.get(&symbol_key(name))) {
        return Some(unit);
    }
    let survey = !name.is_empty()
        && name.bytes().all(|b| b.is_ascii_alphabetic() || matches!(b, b' ' | b'_' | b'.' | b',' | b'(' | b')' | b'-'))
        && normalize_map_unit_name(name) == US_SURVEY_FOOT;
    let key = if survey { Some(US_SURVEY_FOOT.to_string()) } else { name_key(name) }?;
    if let Some(unit) = one(tables.by_name.get(&key)) {
        return Some(unit);
    }
    let bytes = key.as_bytes();
    if bytes.len() >= 4
        && bytes[bytes.len() - 1] == b'S'
        && bytes[bytes.len() - 4..bytes.len() - 1].iter().all(u8::is_ascii_uppercase)
    {
        return one(tables.by_name.get(&key[..key.len() - 1]));
    }
    None
}

/// STEP record(s) for a synthesized standard unit (`unitLines` in `step-unit-reference.ts`).
pub(crate) fn standard_unit_lines(
    unit: &StandardUnit,
    allocate: &mut impl FnMut() -> Result<u32, Unwritable>,
) -> Result<(u32, Vec<(u32, String)>), Unwritable> {
    let prefix = unit.si_prefix.map_or_else(|| "$".to_string(), |p| format!(".{p}."));
    let si_body = format!("IFCSIUNIT(*,.{}.,{prefix},.{}.);", unit.unit_type, unit.si_name);
    let Some((conv_name, factor)) = unit.conversion else {
        let id = allocate()?;
        return Ok((id, vec![(id, format!("#{id}={si_body}"))]));
    };
    let (exponents, measure) = conversion_dimensions(unit.unit_type);
    let dimensions = allocate()?;
    let si = allocate()?;
    let factor_id = allocate()?;
    let id = allocate()?;
    Ok((
        id,
        vec![
            (dimensions, format!("#{dimensions}=IFCDIMENSIONALEXPONENTS({exponents});")),
            (si, format!("#{si}={si_body}")),
            (factor_id, format!("#{factor_id}=IFCMEASUREWITHUNIT({measure}({}),#{si});", format_step_real(factor))),
            (id, format!("#{id}=IFCCONVERSIONBASEDUNIT(#{dimensions},.{}.,{},#{factor_id});", unit.unit_type, quoted(conv_name))),
        ],
    ))
}

/// `currencySymbol` (`project-units-symbols.ts`).
pub(crate) fn currency_symbol(code: &str) -> String {
    let clean: String = code.chars().filter(|&c| c != '\'' && c != '.').collect();
    let trimmed = clean.trim();
    match trimmed.to_ascii_uppercase().as_str() {
        "EUR" => "\u{20AC}".to_string(),
        "USD" => "$".to_string(),
        "GBP" => "\u{00A3}".to_string(),
        "JPY" | "CNY" | "RMB" => "\u{00A5}".to_string(),
        "" => String::new(),
        _ => trimmed.to_string(),
    }
}

/// `derivedLengthPowerUnit` (`project-units-symbols.ts`).
pub(crate) fn derived_length_power(symbol: &str, si_scale: f64, power: i32, default_symbol: &str) -> Option<(String, f64)> {
    if si_scale == 1.0 && symbol == "m" {
        return Some((default_symbol.to_string(), 1.0));
    }
    let scale = si_scale.powi(power);
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let sup = if power == 2 { "\u{00B2}" } else { "\u{00B3}" };
    let sym = if symbol.is_empty() { String::new() } else { format!("{symbol}{sup}") };
    Some((sym, scale))
}
