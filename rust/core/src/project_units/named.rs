// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! From a unit's name to the unit (#14673). The readers turn an `IfcUnit` into
//! the symbol they show (`mm`, `m\u{00B2}`, `\u{00B0}`); a writer that is handed that symbol,
//! or an IFC name such as `MILLIMETRE`, needs the way back: the file's own
//! record of that unit, or what to write when the file has none.
//!
//! A name is matched WHOLE and within one dimension, and two units that share
//! a name but not a scale are never chosen between. Twin of
//! `packages/parser/src/named-units.ts`.

use super::symbols::{conversion_unit_symbol, si_unit_symbol_and_scale};
use crate::unit_labels::{is_us_survey_foot_key, is_us_survey_foot_tokens, SI_PREFIXES, US_SURVEY_FOOT_M};

/// A unit with a fixed definition: an SI unit, or a conversion of one.
#[derive(Clone, Debug, PartialEq)]
pub struct StandardUnit {
    /// `IfcUnitEnum` token, such as `LENGTHUNIT`.
    pub unit_type: &'static str,
    pub symbol: String,
    pub si_scale: f64,
    /// The `IfcSIUnit`: the unit itself, or the one `conversion` is stated in.
    pub si_prefix: Option<&'static str>,
    pub si_name: &'static str,
    /// Set for an `IfcConversionBasedUnit`, `(name, factor)`: one of it is `factor` of the SI unit.
    pub conversion: Option<(&'static str, f64)>,
}

/// A unit record of a file, as the readers resolve it.
#[derive(Clone, Debug, PartialEq)]
pub struct FileUnit {
    pub id: u32,
    /// `None` for a monetary unit, which has no `UnitType`.
    pub unit_type: Option<String>,
    pub symbol: String,
    pub si_scale: f64,
    /// Additive offset of an `IfcConversionBasedUnitWithOffset`.
    pub si_offset: Option<f64>,
}

/// The kind of unit a value needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnitNeed<'t> {
    /// The value's type does not say.
    Any,
    /// A currency.
    Money,
    /// The `IfcUnitEnum` token.
    Typed(&'t str),
}

impl UnitNeed<'_> {
    /// Whether a unit of `unit_type` (`None` for a currency) is of this kind.
    pub fn admits(self, unit_type: Option<&str>) -> bool {
        match self {
            UnitNeed::Any => true,
            UnitNeed::Money => unit_type.is_none(),
            UnitNeed::Typed(needed) => unit_type == Some(needed),
        }
    }
}

/// What [`find_file_unit`] found.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FoundUnit<'u> {
    None,
    /// Several units fit and do not say the same.
    Ambiguous,
    One(&'u FileUnit),
}

const SI_UNITS: [(&str, &str); 30] = [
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

/// `(unit type, name, factor, SI prefix, SI name, aliases)`.
type ConversionRow = (&'static str, &'static str, f64, Option<&'static str>, &'static str, &'static [&'static str]);

/// Each name is one [`conversion_unit_symbol`] reads back as the same unit.
const CONVERSION_UNITS: [ConversionRow; 26] = [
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

/// The `IfcUnitEnum` an UPPERCASE `IfcSIUnitName` measures, or `None` when `name` is not one.
pub fn si_unit_type(name: &str) -> Option<&'static str> {
    SI_UNITS.iter().find(|(_, si_name)| *si_name == name).map(|(unit_type, _)| *unit_type)
}

/// Symbols differ by case (`Mg`, `mg`), so only their spellings are folded: `m\u{00B2}`, `m2`, `m^2`.
fn symbol_key(text: &str) -> String {
    let mut key = String::with_capacity(text.len());
    let mut chars = text.trim().chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{00B2}' => key.push('2'),
            '\u{00B3}' => key.push('3'),
            '\u{03BC}' => key.push('\u{00B5}'),
            '^' if chars.peek().is_some_and(char::is_ascii_digit) => {}
            _ => key.push(c),
        }
    }
    key
}

/// The words of a unit's name, or `None` for anything that is not plain words. A
/// rate, a product or a power (`l/s`, `N\u{00B7}m`, `m^2`) is a symbol and never a name,
/// and the words stay apart: `m in` and `bar s` are not a minute and two bars.
fn name_key(text: &str) -> Option<String> {
    let words = text.trim().to_uppercase();
    let separator = |c: char| matches!(c, ' ' | '_' | '.' | '-');
    if !words.starts_with(|c: char| c.is_ascii_uppercase()) || !words.chars().all(|c| c.is_ascii_uppercase() || separator(c)) {
        return None;
    }
    let key = words.split(separator).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    Some(key.replacen("METER", "METRE", 1).replacen("LITER", "LITRE", 1))
}

/// Whether `key` is `spelling`, also as one word (`SQUAREMETRE`).
fn spells(key: &str, spelling: &str) -> bool {
    name_key(spelling).is_some_and(|known| key == known || key == known.replace(' ', ""))
}

/// How a unit is looked for.
enum Wanted<'k> {
    Symbol(&'k str),
    Name(&'k str),
}

impl Wanted<'_> {
    fn is_si(&self, symbol: &str, prefix: Option<&str>, name: &str) -> bool {
        let key = match self {
            Wanted::Symbol(key) => return *key == symbol_key(symbol),
            Wanted::Name(key) => *key,
        };
        let Some(prefix) = prefix else { return spells(key, name) };
        // `SQUARE MILLIMETRE` as well as IFC's own `MILLI` + `SQUARE_METRE`.
        let power = name.split_once('_').filter(|(_, base)| *base == "METRE");
        spells(key, &format!("{prefix}{name}"))
            || spells(key, &format!("{prefix} {name}"))
            || power.is_some_and(|(power, base)| spells(key, &format!("{power} {prefix}{base}")))
    }

    fn is_conversion(&self, symbol: &str, (_, name, _, _, _, aliases): &ConversionRow) -> bool {
        match self {
            Wanted::Symbol(key) => *key == symbol_key(symbol) || aliases.iter().any(|alias| *key == symbol_key(alias)),
            Wanted::Name(key) => spells(key, name) || aliases.iter().any(|alias| spells(key, alias)),
        }
    }
}

/// The one standard unit of the type that `wanted` finds, else `None`.
fn only_standard(wanted: &Wanted<'_>, unit_type: Option<&str>) -> Option<StandardUnit> {
    let mut found = None;
    let of_type = |known: &str| unit_type.is_none_or(|needed| needed == known);
    for (unit_type, si_name) in SI_UNITS.into_iter().filter(|(known, _)| of_type(known)) {
        for si_prefix in std::iter::once(None).chain(SI_PREFIXES.iter().map(|row| Some(row.name))) {
            let Some((symbol, si_scale)) = si_unit_symbol_and_scale(si_name, si_prefix) else { continue };
            if !wanted.is_si(&symbol, si_prefix, si_name) {
                continue;
            }
            if found.is_some() {
                return None;
            }
            found = Some(StandardUnit { unit_type, symbol, si_scale, si_prefix, si_name, conversion: None });
        }
    }
    for row in CONVERSION_UNITS.iter().filter(|row| of_type(row.0)) {
        let (unit_type, name, factor, si_prefix, si_name, _) = *row;
        let symbol = conversion_unit_symbol(name);
        if !wanted.is_conversion(&symbol, row) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        let base = si_unit_symbol_and_scale(si_name, si_prefix).map_or(1.0, |(_, scale)| scale);
        let conversion = Some((name, factor));
        found = Some(StandardUnit { unit_type, symbol, si_scale: factor * base, si_prefix, si_name, conversion });
    }
    found
}

/// Re-ordered spellings of the US survey foot, `foot (US survey)`.
fn is_us_survey_foot(name: &str) -> bool {
    if !name.chars().all(|c| c.is_ascii_alphabetic() || matches!(c, ' ' | '_' | '.' | ',' | '(' | ')' | '-')) {
        return false;
    }
    let tokens: Vec<String> =
        name.split(|c: char| !c.is_ascii_alphabetic()).filter(|t| !t.is_empty()).map(str::to_ascii_uppercase).collect();
    let key = tokens.concat();
    is_us_survey_foot_tokens(&tokens)
        || is_us_survey_foot_key(&key)
        || ["S", "ES"].iter().any(|plural| key.strip_suffix(plural).is_some_and(is_us_survey_foot_key))
}

/// The standard unit a symbol (`mm`, `ft`) or a name (`MILLIMETRE`, `feet`)
/// stands for, or `None` when it names none, or several and `unit_type` does
/// not decide (`T` is a tesla, `t` a tonne, and the two are never confused). A
/// unit made of several (`l/s`, `kN/m`) is none of them.
pub fn standard_unit(name: &str, unit_type: Option<&str>) -> Option<StandardUnit> {
    if let Some(unit) = only_standard(&Wanted::Symbol(&symbol_key(name)), unit_type) {
        return Some(unit);
    }
    let key = if is_us_survey_foot(name) { US_SURVEY_FOOT.to_string() } else { name_key(name)? };
    only_standard(&Wanted::Name(&key), unit_type).or_else(|| {
        // One plural S of a word, not of an abbreviation: `ls` is no litre.
        let word = key.strip_suffix('S')?;
        let letters = word.bytes().rev().take_while(u8::is_ascii_uppercase).count();
        (letters >= 3).then(|| only_standard(&Wanted::Name(word), unit_type))?
    })
}

fn same_scale(a: f64, b: f64, tolerance: f64) -> bool {
    (a - b).abs() <= tolerance * a.abs().max(b.abs())
}

/// Whether two factors are one, apart from the last digits of a double.
pub fn is_same_scale(a: f64, b: f64) -> bool {
    same_scale(a, b, 1e-9)
}

/// Files round a factor to about seven digits; the US survey foot is 2e-6 off the foot and is not one.
const ROUNDED_FACTOR: f64 = 1e-7;

/// Whether `name` alone leads back to a unit of `si_scale`. Not when it is the
/// name of a standard unit of another size: a file may call 0.3048006 m a `FOOT`.
pub fn unit_name_states_scale(name: &str, si_scale: f64, unit_type: Option<&str>) -> bool {
    standard_unit(name, unit_type).is_none_or(|standard| same_scale(standard.si_scale, si_scale, ROUNDED_FACTOR))
}

/// The unit of `units` that `name` stands for, of the kind `need`. The name of
/// a standard unit means that unit, so a record that only shares the name and
/// has another factor is not it; `si_scale`, the factor of the record the name
/// was read from, asks for the record of that size instead. Any other name is
/// the symbol the readers show.
pub fn find_file_unit<'u>(units: &'u [FileUnit], name: &str, need: UnitNeed<'_>, si_scale: Option<f64>) -> FoundUnit<'u> {
    let wanted = symbol_key(name);
    if wanted.is_empty() {
        return FoundUnit::None;
    }
    let eligible = || {
        units.iter().filter(|unit| {
            need.admits(unit.unit_type.as_deref()) && si_scale.is_none_or(|scale| is_same_scale(unit.si_scale, scale))
        })
    };
    let standard = match need {
        UnitNeed::Money => None,
        UnitNeed::Any => standard_unit(name, None),
        UnitNeed::Typed(unit_type) => standard_unit(name, Some(unit_type)),
    };
    let mut found: Vec<&FileUnit> = Vec::new();
    if standard.is_none() || si_scale.is_some() {
        found.extend(eligible().filter(|unit| symbol_key(&unit.symbol) == wanted));
    }
    if let Some(standard) = standard.filter(|_| found.is_empty()) {
        found.extend(eligible().filter(|unit| {
            unit.unit_type.as_deref() == Some(standard.unit_type)
                && unit.si_offset.is_none()
                && same_scale(unit.si_scale, standard.si_scale, ROUNDED_FACTOR)
                // A kelvin and a degree Celsius have the same scale and are not the same unit.
                && (standard.unit_type != "THERMODYNAMICTEMPERATUREUNIT" || symbol_key(&unit.symbol) == symbol_key(&standard.symbol))
        }));
    }
    let Some(&first) = found.first() else { return FoundUnit::None };
    let agree = found.iter().all(|unit| {
        unit.unit_type == first.unit_type && is_same_scale(unit.si_scale, first.si_scale) && unit.si_offset == first.si_offset
    });
    // Two currencies can share a symbol: the yen and the yuan.
    if agree && (first.unit_type.is_some() || found.len() == 1) {
        FoundUnit::One(first)
    } else {
        FoundUnit::Ambiguous
    }
}

#[cfg(test)]
#[path = "named_tests.rs"]
mod tests;
