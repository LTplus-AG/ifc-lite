// SPDX-License-Identifier: MPL-2.0
//! Unit scaling of one record's dimensional attributes and typed measures for
//! merged content keys (#12720). The TypeScript twin is `rescaleEntityLengths`
//! as `merged-content-normalize.ts` calls it.

use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber};
use ifc_lite_core::step_encoding::step_string_literal_end;

use super::UnitFactors;
use crate::generated::step_log_tables::{DimSlotKind, DIMENSIONAL_SLOTS};
use crate::schema_convert::holds_value;
use crate::step_slot::split_top_level_args;

pub(in crate::merged) fn is_rescale_excluded(type_upper: &str) -> bool {
    matches!(
        type_upper,
        "IFCUNITASSIGNMENT"
            | "IFCSIUNIT"
            | "IFCCONVERSIONBASEDUNIT"
            | "IFCCONTEXTDEPENDENTUNIT"
            | "IFCDERIVEDUNIT"
            | "IFCDERIVEDUNITELEMENT"
            | "IFCDIMENSIONALEXPONENTS"
            | "IFCMONETARYUNIT"
            | "IFCMEASUREWITHUNIT"
    ) || type_upper.starts_with("IFCMAPCONVERSION")
}

pub(in crate::merged) fn dimensional_slots(type_upper: &str, legacy_ifc2x3: bool) -> &'static [(u8, DimSlotKind)] {
    if legacy_ifc2x3 {
        if let Ok(idx) = DIMENSIONAL_SLOTS.binary_search_by(|&(leg, ty, _)| (leg, ty).cmp(&(true, type_upper))) {
            return DIMENSIONAL_SLOTS[idx].2;
        }
    }
    DIMENSIONAL_SLOTS
        .binary_search_by(|&(leg, ty, _)| (leg, ty).cmp(&(false, type_upper)))
        .map_or(&[], |idx| DIMENSIONAL_SLOTS[idx].2)
}

/// Round to 12 significant digits and format as a valid STEP REAL, matching TS
/// `toStepRealScaled` (`parseFloat(v.toPrecision(12))`). Returns `None` on
/// non-finite overflow.
pub(super) fn format_scaled_real(v: f64) -> Option<String> {
    if !v.is_finite() {
        return None;
    }
    if v == 0.0 {
        return Some("0.".to_owned());
    }
    round_12_significant(v).filter(|r| r.is_finite()).map(crate::step_log::format_step_real)
}

fn scale_real(value: f64, factor: f64, token: &[u8]) -> Option<String> {
    let scaled = value * factor;
    if scaled == 0.0 && (if value == 0.0 { !super::super::content_key::has_zero_mantissa(token) } else { factor != 0.0 }) {
        return None;
    }
    format_scaled_real(scaled)
}

fn number_to_f64(n: StepNumber) -> Option<f64> {
    match n {
        StepNumber::Integer(i) => Some(i as f64),
        StepNumber::Real(r) if r.is_finite() => Some(r),
        StepNumber::Unrepresentable(token) => ifc_lite_core::parse_step_real(token),
        StepNumber::Real(_) => None,
    }
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Scale one bare numeric slot (allowing surrounding STEP trivia), leaving `$`
/// or non-numeric tokens intact. Returns `None` when the scaled value is unrepresentable.
fn scale_scalar_arg(arg: &str, factor: f64) -> Option<String> {
    let bytes = arg.as_bytes();
    let start = skip_step_trivia(bytes, 0)?;
    let Some((num, len)) = read_step_number(&bytes[start..]) else {
        return Some(arg.to_owned());
    };
    let end = start + len;
    if skip_step_trivia(bytes, end) != Some(bytes.len()) {
        return Some(arg.to_owned());
    }
    let Some(val) = number_to_f64(num) else {
        return Some(arg.to_owned());
    };
    let scaled = scale_real(val, factor, &bytes[start..end])?;
    Some(format!("{}{scaled}{}", &arg[..start], &arg[end..]))
}

/// Scale all bare numeric literals in a coordinate-list slot outside strings,
/// comments and `#id` references.
fn scale_number_literals(text: &str, factor: f64) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        let past = skip_step_trivia(bytes, i).unwrap_or(bytes.len());
        if past != i {
            out.push_str(&text[i..past]);
            i = past;
        } else if bytes[i] == b'\'' {
            let stop = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
            out.push_str(&text[i..stop]);
            i = stop;
        } else if bytes[i] == b'#' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
            let end = i + 1 + bytes[i + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
            out.push_str(&text[i..end]);
            i = end;
        } else if let Some((num, len)) = (i == 0 || !is_word(bytes[i - 1])).then(|| read_step_number(&bytes[i..])).flatten() {
            match number_to_f64(num) {
                Some(v) => out.push_str(&scale_real(v, factor, &bytes[i..i + len])?),
                None => out.push_str(&text[i..i + len]),
            }
            i += len;
        } else {
            let ch = text[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    Some(out)
}

/// `v` to 12 significant digits. `{:e}` rounds an exact decimal tie to even;
/// `toPrecision` rounds it away from zero (`1234.619140625` gives
/// `1234.61914063`), so a tie is detected on the exact expansion and rounded up
/// in magnitude.
fn round_12_significant(v: f64) -> Option<f64> {
    // A tie's 13th digit is exactly 5; anything else rounds alike in both.
    if format!("{v:.12e}").split_once('e').is_some_and(|(mantissa, _)| mantissa.ends_with('5')) {
        // 767 significant digits hold any f64 exactly.
        let exact = format!("{:.766e}", v.abs());
        let (mantissa, exponent) = exact.split_once('e')?;
        let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
        if digits[12..].trim_end_matches('0') == "5" {
            let up = digits[..12].parse::<u64>().ok()? + 1;
            let exponent: i32 = exponent.parse().ok()?;
            return format!("{}{up}e{}", if v < 0.0 { "-" } else { "" }, exponent - 11).parse().ok();
        }
    }
    format!("{v:.11e}").parse().ok()
}

fn typed_measure_factor(keyword_upper: &str, f: UnitFactors) -> Option<f64> {
    Some(match keyword_upper {
        "IFCLENGTHMEASURE" | "IFCPOSITIVELENGTHMEASURE" | "IFCNONNEGATIVELENGTHMEASURE" => f.length,
        "IFCAREAMEASURE" => f.area,
        "IFCVOLUMEMEASURE" => f.volume,
        "IFCMASSPERLENGTHMEASURE" => f.mass_per_length,
        "IFCMOMENTOFINERTIAMEASURE" => f.moment_of_inertia,
        "IFCSECTIONMODULUSMEASURE" => f.section_modulus,
        "IFCWARPINGCONSTANTMEASURE" => f.warping_constant,
        _ => return None,
    })
}

/// Scale typed measures (`IFCLENGTHMEASURE(x)`, `IFCAREAMEASURE(x)`, ...)
/// outside STEP string literals and comments.
fn scale_typed_measures(text: &str, factors: UnitFactors) -> Option<String> {
    if !text.as_bytes().windows(7).any(|w| w.eq_ignore_ascii_case(b"MEASURE")) {
        return Some(text.to_owned());
    }
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        let past = skip_step_trivia(bytes, i).unwrap_or(bytes.len());
        if past != i {
            out.push_str(&text[i..past]);
            i = past;
        } else if bytes[i] == b'\'' {
            let stop = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
            out.push_str(&text[i..stop]);
            i = stop;
        } else if bytes[i].is_ascii_alphabetic() {
            let end = i + bytes[i..].iter().take_while(|&&b| is_word(b)).count();
            let ident = &text[i..end];
            let upper = ident.to_ascii_uppercase();
            if let Some(factor) = typed_measure_factor(&upper, factors) {
                if let Some(open) = skip_step_trivia(bytes, end).filter(|&p| bytes.get(p) == Some(&b'(')) {
                    if let Some(num_start) = skip_step_trivia(bytes, open + 1) {
                        if let Some((num, nlen)) = read_step_number(&bytes[num_start..]) {
                            let num_end = num_start + nlen;
                            if let Some(close) = skip_step_trivia(bytes, num_end).filter(|&p| bytes.get(p) == Some(&b')')) {
                                if let Some(val) = number_to_f64(num) {
                                    let scaled = if factor == 1.0 {
                                        text[num_start..num_end].to_owned()
                                    } else {
                                        scale_real(val, factor, &bytes[num_start..num_end])?
                                    };
                                    out.push_str(&text[i..num_start]);
                                    out.push_str(&scaled);
                                    out.push_str(&text[num_end..=close]);
                                    i = close + 1;
                                    continue;
                                }
                            }
                        }
                    }
                }
            }
            out.push_str(ident);
            i = end;
        } else {
            let ch = text[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    Some(out)
}

/// Rescale dimensional attributes and typed measures in `line` (expressed in
/// `source_schema`) into the merge's primary unit. Returns `None` when a
/// dimensional record cannot be split or overflows `f64`.
pub(super) fn rescale_for_content_key(line: &str, source_schema: &str, factors: UnitFactors) -> Option<String> {
    if factors.is_identity() {
        return Some(line.to_owned());
    }
    let Some(frame) = crate::step_record_frame::record_frame(line) else {
        return Some(line.to_owned());
    };
    let type_upper = frame.head.type_name(line).to_ascii_uppercase();
    if is_rescale_excluded(&type_upper) {
        return Some(line.to_owned());
    }
    let slots = dimensional_slots(&type_upper, source_schema == "IFC2X3");
    let inner = frame.args(line);
    let has_measure = inner.as_bytes().windows(7).any(|w| w.eq_ignore_ascii_case(b"MEASURE"));
    if slots.is_empty() && !has_measure {
        return Some(line.to_owned());
    }
    if slots.is_empty() {
        let scaled = scale_typed_measures(inner, factors)?;
        return Some(frame.with_args(line, &scaled));
    }
    let mut args = split_top_level_args(inner)?;
    if type_upper == "IFCPROPERTYTABLEVALUE" {
        for (vals, unit) in [(2usize, 5usize), (3usize, 6usize)] {
            if args.get(vals).is_some() && !args.get(unit).is_some_and(|u| holds_value(u)) {
                args[vals] = scale_typed_measures(&args[vals], factors)?;
            }
        }
        return Some(format!("{}{}{}", &line[..frame.head.open + 1], args.join(","), &line[frame.close..]));
    }
    let skip_values = slots
        .iter()
        .any(|&(idx, kind)| kind == DimSlotKind::UnitGuard && args.get(idx as usize).is_some_and(|a| holds_value(a)));
    if !skip_values {
        for &(idx, kind) in slots {
            let i = idx as usize;
            let Some(slot_text) = args.get(i) else { continue };
            args[i] = match kind {
                DimSlotKind::LengthList => scale_number_literals(slot_text, factors.length)?,
                DimSlotKind::Length => scale_scalar_arg(slot_text, factors.length)?,
                DimSlotKind::Area => scale_scalar_arg(slot_text, factors.area)?,
                DimSlotKind::Volume => scale_scalar_arg(slot_text, factors.volume)?,
                DimSlotKind::MassPerLength => scale_scalar_arg(slot_text, factors.mass_per_length)?,
                DimSlotKind::MomentOfInertia => scale_scalar_arg(slot_text, factors.moment_of_inertia)?,
                DimSlotKind::SectionModulus => scale_scalar_arg(slot_text, factors.section_modulus)?,
                DimSlotKind::WarpingConstant => scale_scalar_arg(slot_text, factors.warping_constant)?,
                DimSlotKind::UnitGuard => continue,
            };
        }
    }
    let mut joined = args.join(",");
    if !skip_values && has_measure {
        joined = scale_typed_measures(&joined, factors)?;
    }
    Some(format!("{}{joined}{}", &line[..frame.head.open + 1], &line[frame.close..]))
}
