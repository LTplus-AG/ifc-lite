// SPDX-License-Identifier: MPL-2.0
//! Quantity replay unit-size validation and recorded file-unit resolution
//! (`quantity-replay.ts`, `quantity-explicit-unit.ts`, `quantity-unit-size.ts`).

use serde_json::Value;

use super::base::{qty, BaseSets, QSet, Quantity};
use super::effective;
use super::jsval::js_to_number;
use super::overlay::{Op, Overlay, QuantMut};
use super::wire::LogMutation;

const PREFIXES: &[(&str, f64)] = &[
    ("", 1.0),
    ("a", 1e-18),
    ("f", 1e-15),
    ("p", 1e-12),
    ("n", 1e-9),
    ("\u{00B5}", 1e-6),
    ("m", 1e-3),
    ("c", 1e-2),
    ("d", 1e-1),
    ("da", 1e1),
    ("h", 1e2),
    ("k", 1e3),
    ("M", 1e6),
    ("G", 1e9),
    ("T", 1e12),
    ("P", 1e15),
    ("E", 1e18),
];

fn si_for(ty: u8) -> Option<(&'static str, f64, i32)> {
    match ty {
        qty::LENGTH => Some(("m", 1.0, 1)),
        qty::AREA => Some(("m\u{00B2}", 1.0, 2)),
        qty::VOLUME => Some(("m\u{00B3}", 1.0, 3)),
        qty::WEIGHT => Some(("g", 1e-3, 1)),
        qty::TIME => Some(("s", 1.0, 1)),
        _ => None,
    }
}

fn others_for(ty: u8) -> Option<&'static [(&'static str, f64)]> {
    match ty {
        qty::LENGTH => Some(&[
            ("in", 0.0254),
            ("ft", 0.3048),
            ("yd", 0.9144),
            ("mi", 1609.344),
            ("US SURVEY FOOT", 1200.0 / 3937.0),
        ]),
        qty::AREA => Some(&[
            ("SQUARE INCH", 0.00064516),
            ("SQUARE FOOT", 0.09290304),
            ("SQUARE YARD", 0.83612736),
            ("acre", 4046.8564224),
        ]),
        qty::VOLUME => Some(&[
            ("CUBIC INCH", 0.000016387064),
            ("CUBIC FOOT", 0.028316846592),
            ("CUBIC YARD", 0.764554857984),
            ("L", 0.001),
        ]),
        qty::WEIGHT => Some(&[("lb", 0.45359237), ("oz", 0.028349523125), ("t", 1000.0)]),
        qty::TIME => Some(&[("min", 60.0), ("h", 3600.0), ("d", 86400.0)]),
        _ => None,
    }
}

fn normalize_other_key(symbol: &str) -> String {
    let mut out = String::with_capacity(symbol.len());
    let mut prev_space = false;
    for c in symbol.to_uppercase().chars() {
        if matches!(c, ' ' | '_' | '.' | '-') {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(c);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

pub(super) fn fixed_size(symbol: &str, ty: u8) -> Option<f64> {
    if let Some(table) = others_for(ty) {
        let norm = normalize_other_key(symbol);
        for key in [symbol, norm.as_str()] {
            if let Some(&(_, size)) = table.iter().find(|&&(k, _)| k == key) {
                return Some(size);
            }
        }
    }
    let (base_sym, base_scale, power) = si_for(ty)?;
    let prefix = symbol.strip_suffix(base_sym)?;
    let &(_, factor) = PREFIXES.iter().find(|&&(p, _)| p == prefix)?;
    Some(base_scale * factor.powi(power))
}

pub(super) fn same_unit_size(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-7 * a.abs().max(b.abs())
}

fn own_unit_size(own: Option<&Quantity>, ty: u8, symbol: Option<&str>) -> Option<f64> {
    own.filter(|q| q.ty == ty && symbol.is_some() && q.explicit_unit.as_deref() == symbol)
        .and_then(|q| q.explicit_unit_si_scale)
}

fn states_unit(own: Option<&Quantity>) -> bool {
    own.is_some_and(|q| q.explicit_unit.is_some() || q.explicit_unit_unresolved)
}

enum FromFile {
    None,
    True,
    Unused,
}

#[derive(Clone, Copy)]
enum RecordedSymbol<'a> {
    Unused,
    Null,
    Text(&'a str),
}

struct RecordedUnit<'a> {
    symbol: RecordedSymbol<'a>,
    si_scale: Option<f64>,
    named: bool,
}

enum RequestedUnit<'a> {
    Remove,
    Named(&'a str),
    Inherit,
}

fn is_recorded_file_unit(own: Option<&Quantity>, ty: u8, rec: &RecordedUnit<'_>) -> bool {
    let Some(q) = own.filter(|_| states_unit(own)) else {
        return false;
    };
    let is_unused = matches!(rec.symbol, RecordedSymbol::Unused);
    if (q.ty == ty) == is_unused {
        return false;
    }
    match rec.symbol {
        RecordedSymbol::Unused => true,
        RecordedSymbol::Null => q.explicit_unit_unresolved,
        RecordedSymbol::Text(sym) => {
            q.explicit_unit.as_deref() == Some(sym)
                && rec.si_scale.is_none_or(|s| q.explicit_unit_si_scale.is_some_and(|own_s| same_unit_size(own_s, s)))
        }
    }
}

fn symbol_keeps_size(own: Option<&Quantity>, ty: u8, rec: &RecordedUnit<'_>) -> bool {
    let (RecordedSymbol::Text(sym), Some(si_scale)) = (rec.symbol, rec.si_scale) else {
        return true;
    };
    let size = if own.is_some_and(|q| q.ty == ty && q.explicit_unit.as_deref() == Some(sym)) {
        own.and_then(|q| q.explicit_unit_si_scale)
    } else {
        fixed_size(sym, ty)
    };
    size.is_some_and(|s| same_unit_size(s, si_scale))
}

fn resolve_recorded_quantity_unit<'a>(
    e: u32,
    set: &str,
    name: &str,
    ty: u8,
    rec: &RecordedUnit<'a>,
    own: Option<&Quantity>,
) -> Result<(bool, Option<&'a str>), String> {
    let matched_file = !rec.named && is_recorded_file_unit(own, ty, rec);
    if matches!(rec.symbol, RecordedSymbol::Null) && !matched_file {
        return Err(format!(
            "Cannot restore the unit of quantity \"{set}.{name}\" on #{e}: the record has no symbol for it, and this file does not state such a unit there."
        ));
    }
    if !matched_file && !symbol_keeps_size(own, ty, rec) {
        let sym = match rec.symbol {
            RecordedSymbol::Text(s) => s,
            _ => "",
        };
        let scale = rec.si_scale.unwrap_or(0.0);
        return Err(format!(
            "Cannot restore the unit of quantity \"{set}.{name}\" on #{e}: the recorded \"{sym}\" is {scale} in SI units, and it would have another size in this file."
        ));
    }
    let resolved = if matched_file {
        None
    } else {
        match rec.symbol {
            RecordedSymbol::Text(s) => Some(s),
            RecordedSymbol::Null | RecordedSymbol::Unused => None,
        }
    };
    Ok((matched_file, resolved))
}

fn find_quantity_in_sets(sets: Vec<QSet>, set: &str, name: &str) -> Option<Quantity> {
    sets.into_iter()
        .filter(|s| s.name == set)
        .find_map(|s| s.quantities.into_iter().find(|q| q.name == name))
}

// Match quantity_sources::bring_together: a file namesake owns its edits.
// Otherwise a renamed set still has its earlier unit decision under its file name.
// The edits of a set the type object lost stay with that set (#15104).
fn previous_edit<'a>(
    o: &'a Overlay,
    base: &mut BaseSets<'_, '_>,
    sets: &[QSet],
    attached: &[QSet],
    e: u32,
    set: &str,
    name: &str,
) -> Option<&'a QuantMut> {
    let direct = o.quants.get(&(e, set.to_string(), name.to_string()));
    if sets.iter().any(|s| s.name == set) {
        let in_new = |s: &QSet| s.name == set && s.quantities.iter().any(|q| q.name == name);
        return direct
            .filter(|_| !attached.is_empty() || o.new_qsets.get(&e).is_some_and(|new| new.iter().any(in_new)));
    }
    if direct.is_some() {
        return direct;
    }
    let slot = ifc_lite_core::slot::IfcElementQuantity::NAME.index();
    let old = sets.iter().find(|s| {
        s.source.is_some_and(|id| {
            o.renames(id)
                && s.quantities.iter().any(|q| q.name == name)
                && !o.is_qset_deleted(e, &s.name, s.source)
                && base.live(o, id).is_some_and(|(_, attrs)| attrs.get(slot).and_then(|v| v.as_str()) == Some(set))
                && base.still_has_qset(o, e, &QSet { name: set.to_string(), source: s.source, quantities: Vec::new() })
        })
    })?;
    o.quants.get(&(e, old.name.clone(), name.to_string()))
}

/// Replay one `CREATE_QUANTITY` / `UPDATE_QUANTITY` record with full TS unit
/// and quantity-kind parity (`replayQuantityMutation` -> `writeQuantityOverlay`).
pub(super) fn apply_quantity_mutation(
    o: &mut Overlay,
    base: &mut BaseSets<'_, '_>,
    set: &str,
    name: &str,
    value: &Value,
    m: &LogMutation,
) -> Result<(), String> {
    let e = m.entity_id;
    let sets: Vec<_> = base
        .unit_qsets(o, e)
        .into_iter()
        .filter(|s| !o.is_qset_deleted(e, &s.name, s.source))
        .collect();
    // A set the type object lost has no kind or unit left to give (#15104).
    let mut attached = sets.clone();
    attached.retain(|s| s.name == set && base.still_has_qset(o, e, s));
    let current = m
        .quantity_type
        .is_none()
        .then(|| find_quantity_in_sets(effective::qsets_for(o, &attached, e), set, name))
        .flatten();
    let prev = previous_edit(o, base, &sets, &attached, e, set, name);
    let prev_active = prev.filter(|q| q.op == Op::Set);
    let ty = m.quantity_type.map(|t| t as u8)
        .or_else(|| current.as_ref().map(|q| q.ty))
        .or_else(|| prev_active.and_then(|q| q.quantity_type))
        .unwrap_or(qty::COUNT);
    let own = find_quantity_in_sets(attached, set, name);
    let authored_unit = o
        .new_qsets
        .get(&e)
        .and_then(|s| s.iter().filter(|q| q.name == set).find_map(|q| q.quantities.iter().find(|x| x.name == name)))
        .and_then(|x| x.unit.clone());
    let before_named_unit = if prev.is_some_and(|p| p.unit_removed) {
        None
    } else {
        prev_active.and_then(|p| p.unit.clone()).or(authored_unit)
    };

    let from_file = match m.unit_from_file.as_ref() {
        Some(Value::Bool(true)) => FromFile::True,
        Some(Value::String(s)) if s == "unused" => FromFile::Unused,
        _ => FromFile::None,
    };
    let repeated = matches!(from_file, FromFile::None) && m.unit.is_some() && m.unit_si_scale.is_some();

    let (effective_unit, unit_removed, row_si_scale) = if !matches!(from_file, FromFile::None) || repeated {
        let symbol = match from_file {
            FromFile::Unused => RecordedSymbol::Unused,
            FromFile::True | FromFile::None => match m.unit.as_deref() {
                Some(s) => RecordedSymbol::Text(s),
                None => RecordedSymbol::Null,
            },
        };
        let rec = RecordedUnit { symbol, si_scale: m.unit_si_scale, named: repeated };
        let (matched_file, resolved_unit) = resolve_recorded_quantity_unit(e, set, name, ty, &rec, own.as_ref())?;
        let unit_removed = !matched_file && resolved_unit.is_none();
        let effective_unit = if matched_file { None } else { resolved_unit.map(str::to_string) };
        let recorded_scale = effective_unit
            .as_deref()
            .filter(|&u| matches!(rec.symbol, RecordedSymbol::Text(s) if s == u))
            .and(rec.si_scale);
        let row_si_scale = effective_unit
            .as_deref()
            .filter(|&u| own_unit_size(own.as_ref(), ty, Some(u)).is_none())
            .and(recorded_scale);
        (effective_unit, unit_removed, row_si_scale)
    } else {
        let requested = if m.unit_removed == Some(true) {
            RequestedUnit::Remove
        } else if let Some(u) = m.unit.as_deref() {
            RequestedUnit::Named(u)
        } else if m.quantity_type.is_none() {
            match current.as_ref().and_then(|q| q.unit.as_deref()) {
                Some(u) => RequestedUnit::Named(u),
                None => RequestedUnit::Inherit,
            }
        } else {
            RequestedUnit::Inherit
        };
        let unit_removed = matches!(requested, RequestedUnit::Remove)
            || (matches!(requested, RequestedUnit::Inherit) && prev.is_some_and(|x| x.unit_removed));
        let effective_unit = match requested {
            RequestedUnit::Remove => None,
            RequestedUnit::Named(u) => Some(u.to_string()),
            RequestedUnit::Inherit => if unit_removed { None } else { before_named_unit },
        };
        let carried_scale = m.unit.is_none()
            && !unit_removed
            && prev_active.is_some_and(|p| p.quantity_type == Some(ty) && p.unit == effective_unit);
        let row_si_scale = if carried_scale && own_unit_size(own.as_ref(), ty, effective_unit.as_deref()).is_none() {
            prev_active.and_then(|p| p.unit_si_scale)
        } else {
            None
        };
        (effective_unit, unit_removed, row_si_scale)
    };

    // A set the type object owns is written as a new one, which has no source
    // record to take the unit from (#15104).
    let kept = own.filter(|q| q.ty == ty && effective_unit.is_none() && !unit_removed);
    let quantity = Quantity {
        name: name.to_string(),
        ty,
        value: js_to_number(value),
        unit: effective_unit,
        unit_si_scale: row_si_scale,
        explicit_unit: kept.as_ref().and_then(|q| q.explicit_unit.clone()),
        explicit_unit_si_scale: kept.as_ref().and_then(|q| q.explicit_unit_si_scale),
        explicit_unit_unresolved: kept.is_some_and(|q| q.explicit_unit_unresolved),
    };
    o.set_quantity(base, e, set, quantity, unit_removed);
    Ok(())
}
