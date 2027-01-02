// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Display-symbol formatting for IFC units: `IfcSIUnitName` symbols, SI prefix
//! symbols, `IfcDerivedUnit` composition (e.g. `m\u{00B3}/s`) and friendly
//! symbols for common `IfcConversionBasedUnit` names (\u{00B0}, ft, in, ...).
//!
//! Mirrored by the TypeScript `packages/parser/src/project-units.ts` and pinned
//! by the shared parity vectors.

use crate::unit_labels::si_prefix_ignore_ascii_case;

/// Symbol for an SI prefix as it prepends a unit symbol (`k`, `m`, `\u{00B5}`, ...).
/// Unknown / empty prefix yields the empty string.
pub fn si_prefix_symbol(prefix: &str) -> &'static str {
    crate::unit_labels::si_prefix(&prefix.trim().to_ascii_uppercase()).map_or("", |row| row.symbol)
}

/// Descriptor for an `IfcSIUnitName`.
#[derive(Clone, Copy, Debug)]
pub struct SiUnitName {
    /// Base display symbol at no prefix, e.g. `m`, `m\u{00B2}`, `g`, `Pa`.
    pub symbol: &'static str,
    /// Power the SI prefix is raised to for scale purposes: 1 normally, 2 for
    /// `SQUARE_METRE`, 3 for `CUBIC_METRE` (a `CENTI` cubic-metre is `(10^-2)^3`).
    pub prefix_power: i32,
    /// Factor that converts a value in the unprefixed unit to the canonical SI
    /// base of its dimension. `1.0` for everything except `GRAM` (base is `kg`,
    /// so a gram is `1e-3`).
    pub base_scale: f64,
}

/// Resolve an `IfcSIUnitName` enum token to its symbol descriptor.
pub fn si_unit_name(name: &str) -> Option<SiUnitName> {
    si_unit_definition(name).map(|(descriptor, _)| descriptor)
}

/// The IfcUnitEnum kind implied by an IfcSIUnitName.
pub(super) fn si_unit_kind(name: &str) -> Option<&'static str> {
    si_unit_definition(name).map(|(_, kind)| kind)
}

fn si_unit_definition(name: &str) -> Option<(SiUnitName, &'static str)> {
    let n = name.trim().trim_matches('.').to_ascii_uppercase();
    let d = |symbol, kind| (SiUnitName { symbol, prefix_power: 1, base_scale: 1.0 }, kind);
    Some(match n.as_str() {
        "METRE" => d("m", "LENGTHUNIT"),
        "SQUARE_METRE" => (SiUnitName { symbol: "m\u{00B2}", prefix_power: 2, base_scale: 1.0 }, "AREAUNIT"),
        "CUBIC_METRE" => (SiUnitName { symbol: "m\u{00B3}", prefix_power: 3, base_scale: 1.0 }, "VOLUMEUNIT"),
        "GRAM" => (SiUnitName { symbol: "g", prefix_power: 1, base_scale: 1e-3 }, "MASSUNIT"),
        "SECOND" => d("s", "TIMEUNIT"),
        "AMPERE" => d("A", "ELECTRICCURRENTUNIT"),
        "KELVIN" => d("K", "THERMODYNAMICTEMPERATUREUNIT"),
        "MOLE" => d("mol", "AMOUNTOFSUBSTANCEUNIT"),
        "CANDELA" => d("cd", "LUMINOUSINTENSITYUNIT"),
        "RADIAN" => d("rad", "PLANEANGLEUNIT"),
        "STERADIAN" => d("sr", "SOLIDANGLEUNIT"),
        "HERTZ" => d("Hz", "FREQUENCYUNIT"),
        "NEWTON" => d("N", "FORCEUNIT"),
        "PASCAL" => d("Pa", "PRESSUREUNIT"),
        "JOULE" => d("J", "ENERGYUNIT"),
        "WATT" => d("W", "POWERUNIT"),
        "COULOMB" => d("C", "ELECTRICCHARGEUNIT"),
        "VOLT" => d("V", "ELECTRICVOLTAGEUNIT"),
        "FARAD" => d("F", "ELECTRICCAPACITANCEUNIT"),
        "OHM" => d("\u{03A9}", "ELECTRICRESISTANCEUNIT"),
        "SIEMENS" => d("S", "ELECTRICCONDUCTANCEUNIT"),
        "WEBER" => d("Wb", "MAGNETICFLUXUNIT"),
        "TESLA" => d("T", "MAGNETICFLUXDENSITYUNIT"),
        "HENRY" => d("H", "INDUCTANCEUNIT"),
        "DEGREE_CELSIUS" => d("\u{00B0}C", "THERMODYNAMICTEMPERATUREUNIT"),
        "LUMEN" => d("lm", "LUMINOUSFLUXUNIT"),
        "LUX" => d("lx", "ILLUMINANCEUNIT"),
        "BECQUEREL" => d("Bq", "RADIOACTIVITYUNIT"),
        "GRAY" => d("Gy", "ABSORBEDDOSEUNIT"),
        "SIEVERT" => d("Sv", "DOSEEQUIVALENTUNIT"),
        _ => return None,
    })
}

/// Symbol + SI scale for a prefixed `IfcSIUnit`.
///
/// `symbol` prepends the prefix symbol to the base (`c` + `m\u{00B2}` -> `cm\u{00B2}`);
/// `si_scale` folds `base_scale * prefix_multiplier^prefix_power` (so `cm\u{00B2}`
/// is `(10^-2)^2 = 1e-4`, `kg` is `1e-3 * 10^3 = 1.0`). `None` for a name or a
/// prefix IFC does not define: read as the base unit, 2700 `.BANANA.` metres
/// would pass for 2700 m.
pub fn si_unit_symbol_and_scale(name: &str, prefix: Option<&str>) -> Option<(String, f64)> {
    let base = si_unit_name(name)?;
    let (prefix_sym, prefix_mult) = match prefix {
        Some(p) => {
            let row = si_prefix_ignore_ascii_case(p.trim().trim_matches('.'))?;
            (row.symbol, row.factor)
        }
        None => ("", 1.0),
    };
    let symbol = format!("{prefix_sym}{}", base.symbol);
    let scale = base.base_scale * prefix_mult.powi(base.prefix_power);
    Some((symbol, scale))
}

/// A friendly symbol for a common `IfcConversionBasedUnit` name. Falls back to
/// the cleaned name (every quote removed, whitespace trimmed) when unknown.
///
/// The one implementation (EXPORT-STEP-20): the STEP-log exporter used its own
/// copy that stripped EVERY quote while this one trimmed only the outer pair,
/// so `O''CLOCK` read `O'CLOCK` here and `OCLOCK` there. The TypeScript twin
/// (`conversionUnitSymbol`) strips every quote and upper-cases with the full
/// Unicode mapping; this does the same.
pub fn conversion_unit_symbol(name: &str) -> String {
    let clean = name.replace('\'', "");
    let clean = clean.trim();
    match clean.to_uppercase().as_str() {
        "DEGREE" => "\u{00B0}".to_string(),
        "GRAD" | "GON" => "gon".to_string(),
        "MINUTE" => "\u{2032}".to_string(),
        "SECOND" => "\u{2033}".to_string(),
        "FOOT" | "FEET" => "ft".to_string(),
        "INCH" => "in".to_string(),
        "YARD" => "yd".to_string(),
        "MILE" => "mi".to_string(),
        "LITRE" | "LITER" => "L".to_string(),
        "ACRE" => "acre".to_string(),
        "POUND" | "POUND-MASS" | "LBM" => "lb".to_string(),
        "POUND-FORCE" | "LBF" => "lbf".to_string(),
        "OUNCE" => "oz".to_string(),
        "TON-METRIC" | "TONNE" => "t".to_string(),
        "PSI" => "psi".to_string(),
        "BAR" => "bar".to_string(),
        "KIP" => "kip".to_string(),
        "MINUTE-TIME" | "MIN" => "min".to_string(),
        "HOUR" => "h".to_string(),
        "DAY" => "d".to_string(),
        "BTU" => "Btu".to_string(),
        "" => "".to_string(),
        _ => clean.to_string(),
    }
}

/// Compose a derived-unit display symbol from `(element_symbol, exponent)` pairs,
/// e.g. `[("m", 3), ("s", -1)]` -> `m\u{00B3}/s`, `[("J",1),("kg",-1),("K",-1)]`
/// -> `J/(kg\u{00B7}K)`. Elements with exponent 0 are dropped. Returns an empty
/// string only when there are no non-zero elements.
pub fn compose_derived(elements: &[(String, i32)]) -> String {
    let mut num: Vec<String> = Vec::new();
    let mut den: Vec<String> = Vec::new();
    for (sym, exp) in elements {
        if *exp == 0 || sym.is_empty() {
            continue;
        }
        let piece = format!("{sym}{}", superscript(exp.unsigned_abs()));
        if *exp > 0 {
            num.push(piece);
        } else {
            den.push(piece);
        }
    }
    let mid_dot = "\u{00B7}"; // middle dot
    let numerator = if num.is_empty() { "1".to_string() } else { num.join(mid_dot) };
    if den.is_empty() {
        return if num.is_empty() { String::new() } else { numerator };
    }
    let denominator = den.join(mid_dot);
    if den.len() > 1 {
        format!("{numerator}/({denominator})")
    } else {
        format!("{numerator}/{denominator}")
    }
}

/// Derive an omitted area (`power = 2`) or volume (`power = 3`) unit from the
/// project's length unit (#14995). Mirrors `derivedLengthPowerUnit` in
/// `packages/parser/src/project-units-symbols.ts`.
pub(crate) fn derived_length_power_unit(
    symbol: &str,
    si_scale: f64,
    power: i32,
    default_symbol: &str,
) -> Option<(String, f64)> {
    if si_scale == 1.0 && symbol == "m" {
        return Some((default_symbol.to_string(), 1.0));
    }
    let scale = si_scale.powi(power);
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let sym = if symbol.is_empty() {
        String::new()
    } else {
        format!("{symbol}{}", superscript(power.unsigned_abs()))
    };
    Some((sym, scale))
}

/// Unicode superscript for an exponent MAGNITUDE (1 renders as empty).
///
/// Takes the magnitude as `u32`, which is what the caller already has from
/// `unsigned_abs()`. Narrowing it back to `i32` made exactly `i32::MIN`
/// negative again, and the digit map below then computed `'-' - '0'` in
/// `u32`: an overflow panic under `cargo test` and debug builds, a garbage
/// symbol in release.
fn superscript(mag: u32) -> String {
    match mag {
        1 => String::new(),
        0 => "\u{2070}".to_string(),
        2 => "\u{00B2}".to_string(),
        3 => "\u{00B3}".to_string(),
        n if (4..=9).contains(&n) => {
            // superscript 4-9 live at U+2074..U+2079
            char::from_u32(0x2070 + n).map(String::from).unwrap_or_default()
        }
        n => {
            // Multi-digit: build from digit superscripts. Every char of a
            // `u32`'s decimal form is an ASCII digit, so the arithmetic arm
            // cannot underflow.
            n.to_string()
                .chars()
                .map(|c| match c {
                    '0' => '\u{2070}',
                    '1' => '\u{00B9}',
                    '2' => '\u{00B2}',
                    '3' => '\u{00B3}',
                    d => char::from_u32(0x2070 + (d as u32 - '0' as u32)).unwrap_or(d),
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixed_length_symbol_and_scale() {
        let (sym, scale) = si_unit_symbol_and_scale("METRE", Some("MILLI")).unwrap();
        assert_eq!(sym, "mm");
        assert!((scale - 1e-3).abs() < 1e-15);
    }

    #[test]
    fn kilogram_folds_gram_base_scale() {
        let (sym, scale) = si_unit_symbol_and_scale("GRAM", Some("KILO")).unwrap();
        assert_eq!(sym, "kg");
        assert!((scale - 1.0).abs() < 1e-12);
    }

    #[test]
    fn prefixed_area_uses_squared_power() {
        let (sym, scale) = si_unit_symbol_and_scale("SQUARE_METRE", Some("CENTI")).unwrap();
        assert_eq!(sym, "cm\u{00B2}");
        assert!((scale - 1e-4).abs() < 1e-18);
    }

    #[test]
    fn prefixed_volume_uses_cubed_power() {
        // A milli cubic-metre must scale by (1e-3)^3, not (1e-3)^1 or (1e-3)^2:
        // `prefix_power` for CUBIC_METRE is untested at any non-default value
        // without this, so a regression collapsing the cube to a square (or to
        // no power at all) would pass every other test in this file.
        let (sym, scale) = si_unit_symbol_and_scale("CUBIC_METRE", Some("MILLI")).unwrap();
        assert_eq!(sym, "mm\u{00B3}");
        assert!((scale - 1e-9).abs() < 1e-24, "expected 1e-9 (cubed), got {scale}");
    }

    #[test]
    fn unknown_prefix_has_no_scale() {
        assert_eq!(si_unit_symbol_and_scale("METRE", Some("BANANA")), None);
        assert_eq!(si_unit_symbol_and_scale("METRE", None), Some(("m".to_string(), 1.0)));
    }

    #[test]
    fn bare_square_metre() {
        let (sym, scale) = si_unit_symbol_and_scale("SQUARE_METRE", None).unwrap();
        assert_eq!(sym, "m\u{00B2}");
        assert!((scale - 1.0).abs() < 1e-15);
    }

    #[test]
    fn derived_volumetric_flow_rate() {
        assert_eq!(
            compose_derived(&[("m".into(), 3), ("s".into(), -1)]),
            "m\u{00B3}/s"
        );
    }

    #[test]
    fn derived_specific_heat_parenthesises_denominator() {
        assert_eq!(
            compose_derived(&[("J".into(), 1), ("kg".into(), -1), ("K".into(), -1)]),
            "J/(kg\u{00B7}K)"
        );
    }

    #[test]
    fn derived_pure_inverse() {
        assert_eq!(compose_derived(&[("s".into(), -1)]), "1/s");
    }

    /// `i32::MIN` is the one exponent whose magnitude does not fit `i32`:
    /// narrowing `unsigned_abs()` back to `i32` re-signed it and the digit
    /// map hit `'-' - '0'`, an arithmetic overflow panic. The composed
    /// symbol must be the superscript of 2147483648 in a denominator.
    #[test]
    fn derived_exponent_i32_min_does_not_overflow() {
        let composed = compose_derived(&[("m".into(), i32::MIN)]);
        assert_eq!(
            composed,
            "1/m\u{00B2}\u{00B9}\u{2074}\u{2077}\u{2074}\u{2078}\u{00B3}\u{2076}\u{2074}\u{2078}"
        );
        // And the positive twin, so the magnitude path is pinned both ways.
        assert_eq!(
            compose_derived(&[("m".into(), i32::MAX)]),
            "m\u{00B2}\u{00B9}\u{2074}\u{2077}\u{2074}\u{2078}\u{00B3}\u{2076}\u{2074}\u{2077}"
        );
    }

    #[test]
    fn conversion_symbols() {
        assert_eq!(conversion_unit_symbol("'DEGREE'"), "\u{00B0}");
        assert_eq!(conversion_unit_symbol("FOOT"), "ft");
        assert_eq!(conversion_unit_symbol("MYUNIT"), "MYUNIT");
    }
}
