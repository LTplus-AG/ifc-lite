// SPDX-License-Identifier: MPL-2.0
//! Match explicit quantity unit edits against the current file (#15104).
use super::base::qty;
use super::overlay::QuantMut;
use super::type_owned_quantities_base::BaseUnitInfo;
use super::units::same_scale;
use super::values::Unwritable;

/// Overlay edit metadata for one quantity claimed by a type-owned set instance.
#[derive(Debug, Clone)]
pub(super) struct TypeQuantityEdit {
    pub(super) unit: Option<String>,
    pub(super) unit_removed: bool,
    pub(super) unit_from_file_unused: bool,
    pub(super) unit_si_scale: Option<f64>,
}

/// Whether `edit` alters the native `Unit` slot of a source quantity.
pub(super) fn edit_changes_unit(edit: &TypeQuantityEdit, base_unit: Option<&BaseUnitInfo>, same_kind: bool) -> bool {
    let has_base = base_unit.is_some_and(|u| u.symbol.is_some() || u.unresolved);
    if edit.unit_removed || edit.unit_from_file_unused {
        return has_base;
    }
    match edit.unit.as_deref() {
        Some(named) => !(same_kind && base_unit.and_then(|u| u.symbol.as_deref()) == Some(named)),
        None => !same_kind && has_base,
    }
}

pub(super) fn same_unit_size(a: f64, b: f64) -> bool {
    a.is_finite() && b.is_finite() && a > 0.0 && b > 0.0 && same_scale(a, b)
}

fn normalize_unit_key(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.trim().chars() {
        if matches!(ch, ' ' | '_' | '.' | '-') {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.extend(ch.to_uppercase());
            prev_space = false;
        }
    }
    out.trim().to_string()
}

/// `fixedSize` (`quantity-unit-size.ts`): known SI factor for standard symbols.
fn fixed_unit_size(symbol: &str, ty: u8) -> Option<f64> {
    let sym = symbol.trim().replace('\u{03BC}', "\u{00B5}");
    let key = normalize_unit_key(&sym);
    let other = match ty {
        qty::LENGTH => match sym.as_str() {
            "in" => Some(0.0254),
            "ft" => Some(0.3048),
            "yd" => Some(0.9144),
            "mi" => Some(1609.344),
            _ => (key == "US SURVEY FOOT").then_some(ifc_lite_core::US_SURVEY_FOOT_M),
        },
        qty::AREA => match sym.as_str() {
            "acre" => Some(4046.8564224),
            _ => match key.as_str() {
                "SQUARE INCH" => Some(0.00064516),
                "SQUARE FOOT" => Some(0.09290304),
                "SQUARE YARD" => Some(0.83612736),
                _ => None,
            },
        },
        qty::VOLUME => match sym.as_str() {
            "L" => Some(0.001),
            _ => match key.as_str() {
                "CUBIC INCH" => Some(0.000016387064),
                "CUBIC FOOT" => Some(0.028316846592),
                "CUBIC YARD" => Some(0.764554857984),
                _ => None,
            },
        },
        qty::WEIGHT => match sym.as_str() {
            "lb" => Some(0.45359237),
            "oz" => Some(0.028349523125),
            "t" => Some(1000.0),
            _ => None,
        },
        qty::TIME => match sym.as_str() {
            "min" => Some(60.0),
            "h" => Some(3600.0),
            "d" => Some(86400.0),
            _ => None,
        },
        _ => None,
    };
    if other.is_some() {
        return other;
    }
    let (base_sym, base_scale, power): (&str, f64, i32) = match ty {
        qty::LENGTH => ("m", 1.0, 1),
        qty::AREA => ("m\u{00B2}", 1.0, 2),
        qty::VOLUME => ("m\u{00B3}", 1.0, 3),
        qty::WEIGHT => ("g", 0.001, 1),
        qty::TIME => ("s", 1.0, 1),
        _ => return None,
    };
    let prefix = sym.strip_suffix(base_sym)?;
    if prefix.is_empty() {
        return Some(base_scale);
    }
    let row = ifc_lite_core::SI_PREFIXES.iter().find(|p| p.symbol == prefix)?;
    Some(base_scale * row.factor.powi(power))
}

fn check_symbol_size(
    entity: u32,
    subject: &str,
    target_ty: u8,
    sym: &str,
    recorded_scale: Option<f64>,
    base: Option<(u8, Option<&BaseUnitInfo>)>,
) -> Result<(), Unwritable> {
    let Some(rs) = recorded_scale else {
        return Ok(());
    };
    let size = match base {
        Some((base_ty, Some(bu))) if base_ty == target_ty && bu.symbol.as_deref() == Some(sym) => bu.si_scale,
        _ => fixed_unit_size(sym, target_ty),
    };
    if size.is_some_and(|s| same_unit_size(s, rs)) {
        return Ok(());
    }
    Err(Unwritable(format!(
        "Cannot restore the unit of quantity \"{subject}\" on #{entity}: the recorded \"{sym}\" is {rs} in SI units, and it would have another size in this file."
    )))
}

/// `resolveRecordedQuantityUnit` (`quantity-explicit-unit.ts`, #14755):
/// validate `unitFromFile` and `unitSiScale` against the target file's own unit.
pub(super) fn resolve_file_unit_edit(
    entity: u32,
    set_name: &str,
    qty_name: &str,
    target_ty: u8,
    m: &QuantMut,
    base: Option<(u8, Option<&BaseUnitInfo>)>,
) -> Result<TypeQuantityEdit, Unwritable> {
    if m.unit_removed {
        return Ok(TypeQuantityEdit {
            unit: None,
            unit_removed: true,
            unit_from_file_unused: false,
            unit_si_scale: None,
        });
    }
    if m.unit_from_file_unused {
        return Ok(TypeQuantityEdit {
            unit: None,
            unit_removed: false,
            unit_from_file_unused: true,
            unit_si_scale: None,
        });
    }
    let subject = format!("{set_name}.{qty_name}");
    if m.unit_from_file {
        let same_kind = base.is_some_and(|(ty, _)| ty == target_ty);
        let base_unit = base.and_then(|(_, u)| u);
        let has_base = base_unit.is_some_and(|u| u.symbol.is_some() || u.unresolved);
        let Some(sym) = m.unit.as_deref() else {
            if let Some(rs) = m.unit_si_scale.filter(|s| !(s.is_finite() && *s > 0.0)) {
                return Err(Unwritable(format!(
                    "Cannot restore the unit of quantity \"{subject}\" on #{entity}: the recorded unit scale {rs} is invalid."
                )));
            }
            if same_kind && base_unit.is_some_and(|u| u.unresolved) {
                return Ok(TypeQuantityEdit {
                    unit: None,
                    unit_removed: false,
                    unit_from_file_unused: false,
                    unit_si_scale: None,
                });
            }
            return Err(Unwritable(format!(
                "Cannot restore the unit of quantity \"{subject}\" on #{entity}: the record has no symbol for it, and this file does not state such a unit there."
            )));
        };
        let matches_file = same_kind
            && has_base
            && base_unit.and_then(|u| u.symbol.as_deref()) == Some(sym)
            && m.unit_si_scale
                .is_none_or(|rs| base_unit.and_then(|u| u.si_scale).is_some_and(|os| same_unit_size(os, rs)));
        if matches_file {
            return Ok(TypeQuantityEdit {
                unit: None,
                unit_removed: false,
                unit_from_file_unused: false,
                unit_si_scale: None,
            });
        }
    }
    if let Some(sym) = m.unit.as_deref() {
        let edit = TypeQuantityEdit {
            unit: Some(sym.to_string()),
            unit_removed: false,
            unit_from_file_unused: false,
            unit_si_scale: m.unit_si_scale,
        };
        check_symbol_size(entity, &subject, target_ty, sym, edit.unit_si_scale, base)?;
        return Ok(edit);
    }
    Ok(TypeQuantityEdit { unit: None, unit_removed: false, unit_from_file_unused: false, unit_si_scale: None })
}

/// `QUANTITY_UNIT_TYPE` (`quantity-scale.ts`): expected `UnitType` for a quantity kind (`None` for count/number).
pub(super) fn expected_unit_type(ty: u8) -> Option<&'static str> {
    match ty {
        qty::LENGTH => Some("LENGTHUNIT"),
        qty::AREA => Some("AREAUNIT"),
        qty::VOLUME => Some("VOLUMEUNIT"),
        qty::WEIGHT => Some("MASSUNIT"),
        qty::TIME => Some("TIMEUNIT"),
        _ => None,
    }
}
