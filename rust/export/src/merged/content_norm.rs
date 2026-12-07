// SPDX-License-Identifier: MPL-2.0
//! Cross-schema and cross-unit record normalisation for merged content keys
//! (#12720, Rust twin of `packages/export/src/merged-content-normalize.ts`).
//!
//! When two merged models differ in source schema or declared length unit,
//! [`normalize_record`] brings each record (and any property-set / type-set
//! member it expands) into the merge's primary unit and target schema before
//! [`super::content_key::content_key`] hashes it. Models already sharing the
//! target schema and primary units take a zero-allocation fast path.

use std::borrow::Cow;

use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber, StepRecord};
use ifc_lite_core::step_encoding::step_string_literal_end;
use ifc_lite_core::{EntityDecoder, ProjectUnits};

use super::super::units::{units_compatible, ModelUnitMode};
use super::super::MergedModel;
use crate::generated::step_log_tables::{DimSlotKind, DIMENSIONAL_SLOTS};
use crate::schema_convert::{convert_step_line, holds_value};
use crate::schema_enum::ConversionChecks;
use crate::schema_ifc2x3_slots::Ifc2x3SlotFill;
use crate::schema_material_referent::MaterialReferents;
use crate::step_slot::split_top_level_args;

/// Source-to-primary multiplicative factors for dimensional attributes.
#[derive(Clone, Copy, Debug)]
pub(super) struct UnitFactors {
    pub(super) length: f64,
    pub(super) area: f64,
    pub(super) volume: f64,
}

impl UnitFactors {
    pub(super) const IDENTITY: Self = Self { length: 1.0, area: 1.0, volume: 1.0 };

    pub(super) fn is_identity(self) -> bool {
        self.length == 1.0 && self.area == 1.0 && self.volume == 1.0
    }

    pub(super) fn between(model: (f64, f64, f64), primary: (f64, f64, f64)) -> Self {
        let factor = |m: f64, p: f64| {
            if units_compatible(m, p) || !m.is_finite() || !p.is_finite() || m <= 0.0 || p <= 0.0 {
                1.0
            } else {
                m / p
            }
        };
        Self {
            length: factor(model.0, primary.0),
            area: factor(model.1, primary.1),
            volume: factor(model.2, primary.2),
        }
    }
}

/// Resolve `(length, area, volume)` SI scales for one model, falling back to
/// `length^2` and `length^3` when area/volume units are not explicitly declared
/// (mirrors `MergedExporter::resolveDerivedUnitScale`).
pub(super) fn model_unit_scales(content: &[u8], length: f64) -> (f64, f64, f64) {
    let mut decoder = EntityDecoder::new(content);
    let units = ProjectUnits::resolve_file(&mut decoder);
    let derived = |kind: &str, fallback: f64| {
        units
            .resolved_for_unit_type(kind)
            .map(|u| u.si_scale)
            .filter(|&s| s > 0.0 && s.is_finite())
            .unwrap_or(fallback)
    };
    (length, derived("AREAUNIT", length * length), derived("VOLUMEUNIT", length * length * length))
}

/// Per-model unit factors into the primary model's units. Non-identity factors
/// are computed only when `rescale_units` (`UnitReconciliation::Normalize`) is
/// active AND the model's length scale differs from the primary model's,
/// matching the equal-length fast path in emission (`resolve_model_modes` /
/// `MergedExporter.resolveModelMode`).
pub(super) fn factors_for_models(models: &[MergedModel<'_>], modes: &[ModelUnitMode], rescale_units: bool) -> Vec<UnitFactors> {
    if !rescale_units || !modes.iter().any(|m| m.rescale_required) {
        return vec![UnitFactors::IDENTITY; models.len().min(modes.len())];
    }
    let primary = models.first().zip(modes.first())
        .map_or((1.0, 1.0, 1.0), |(m, mode)| model_unit_scales(m.content, mode.source_scale));
    models.iter().zip(modes).enumerate().map(|(i, (model, mode))| {
        if i == 0 || !mode.rescale_required || units_compatible(mode.source_scale, primary.0) {
            UnitFactors::IDENTITY
        } else {
            UnitFactors::between(model_unit_scales(model.content, mode.source_scale), primary)
        }
    }).collect()
}

fn is_rescale_excluded(type_upper: &str) -> bool {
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

fn dimensional_slots(type_upper: &str, legacy_ifc2x3: bool) -> &'static [(u8, DimSlotKind)] {
    if legacy_ifc2x3 {
        if let Ok(idx) = DIMENSIONAL_SLOTS.binary_search_by(|&(leg, ty, _)| (leg, ty).cmp(&(true, type_upper))) {
            return DIMENSIONAL_SLOTS[idx].2;
        }
    }
    DIMENSIONAL_SLOTS
        .binary_search_by(|&(leg, ty, _)| (leg, ty).cmp(&(false, type_upper)))
        .map_or(&[], |idx| DIMENSIONAL_SLOTS[idx].2)
}

/// Round to 12 significant digits (matching TS `toStepRealScaled`: `parseFloat(v.toPrecision(12))`)
/// and format as a valid STEP REAL. Returns `None` on non-finite overflow.
fn format_scaled_real(v: f64) -> Option<String> {
    if !v.is_finite() {
        return None;
    }
    if v == 0.0 {
        return Some("0.".to_owned());
    }
    let rounded: f64 = format!("{v:.11e}").parse().ok()?;
    if !rounded.is_finite() {
        return None;
    }
    let mut s = format!("{rounded}");
    if let Some(pos) = s.find(['e', 'E']) {
        let (mant, exp) = s.split_at(pos);
        let exp_upper = exp.to_ascii_uppercase();
        s = if mant.contains('.') { format!("{mant}{exp_upper}") } else { format!("{mant}.{exp_upper}") };
    } else if !s.contains('.') {
        s.push('.');
    }
    Some(s)
}

fn number_to_f64(n: StepNumber) -> Option<f64> {
    match n {
        StepNumber::Integer(i) => Some(i as f64),
        StepNumber::Real(r) if r.is_finite() => Some(r),
        StepNumber::Real(_) | StepNumber::Unrepresentable(_) => None,
    }
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Scale one bare numeric slot (allowing surrounding STEP trivia), leaving `$`
/// or non-numeric tokens intact. Returns `None` only on finite-to-nonfinite overflow.
fn scale_scalar_arg(arg: &str, factor: f64) -> Option<String> {
    if factor == 1.0 {
        return Some(arg.to_owned());
    }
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
    let scaled = format_scaled_real(val * factor)?;
    Some(format!("{}{scaled}{}", &arg[..start], &arg[end..]))
}

/// Scale all bare numeric literals in a coordinate-list slot outside strings,
/// comments and `#id` references.
fn scale_number_literals(text: &str, factor: f64) -> Option<String> {
    if factor == 1.0 {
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
        } else if bytes[i] == b'#' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
            let end = i + 1 + bytes[i + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
            out.push_str(&text[i..end]);
            i = end;
        } else if let Some((num, len)) = (i == 0 || !is_word(bytes[i - 1])).then(|| read_step_number(&bytes[i..])).flatten() {
            match number_to_f64(num) {
                Some(v) => out.push_str(&format_scaled_real(v * factor)?),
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

fn typed_measure_factor(keyword_upper: &str, f: UnitFactors) -> Option<f64> {
    Some(match keyword_upper {
        "IFCLENGTHMEASURE" | "IFCPOSITIVELENGTHMEASURE" | "IFCNONNEGATIVELENGTHMEASURE" => f.length,
        "IFCAREAMEASURE" => f.area,
        "IFCVOLUMEMEASURE" => f.volume,
        "IFCMASSPERLENGTHMEASURE" => f.length.powi(-1),
        "IFCMOMENTOFINERTIAMEASURE" => f.length.powi(4),
        "IFCSECTIONMODULUSMEASURE" => f.length.powi(3),
        "IFCWARPINGCONSTANTMEASURE" => f.length.powi(6),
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
                                        format_scaled_real(val * factor)?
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
                DimSlotKind::MassPerLength => scale_scalar_arg(slot_text, factors.length.powi(-1))?,
                DimSlotKind::MomentOfInertia => scale_scalar_arg(slot_text, factors.length.powi(4))?,
                DimSlotKind::SectionModulus => scale_scalar_arg(slot_text, factors.length.powi(3))?,
                DimSlotKind::WarpingConstant => scale_scalar_arg(slot_text, factors.length.powi(6))?,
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

/// Normalise one source record into the merge's primary unit and target schema
/// for content-keying. Returns `None` when the record cannot be verified.
pub(super) fn normalize_record<'a>(
    bytes: &'a [u8],
    source_schema: &'static str,
    target_schema: &'static str,
    factors: UnitFactors,
) -> Option<Cow<'a, [u8]>> {
    if source_schema == target_schema && factors.is_identity() {
        return Some(Cow::Borrowed(bytes));
    }
    let mut text = if crate::schema_typed_properties::applies_to_source(bytes, source_schema, target_schema) {
        crate::schema_typed_properties::source_text(bytes, true).into_owned()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    if !factors.is_identity() {
        text = rescale_for_content_key(&text, source_schema, factors)?;
    }
    if source_schema != target_schema {
        let local_id = StepRecord::parse(text.as_bytes()).and_then(|r| r.id()).unwrap_or(0);
        let mut slots = Ifc2x3SlotFill::new(None);
        let mut checks = ConversionChecks::new(MaterialReferents::for_target(target_schema));
        checks.structural.defer_varying = target_schema == "IFC4";
        checks.merged = true;
        checks.forms.defer_temporal_values();
        checks.typed_properties.enabled = true;
        match convert_step_line(&text, source_schema, target_schema, local_id, &mut slots, Some(&mut checks)) {
            Ok(converted) if !converted.is_empty() => text = converted,
            Ok(_) => return None,
            Err(e) if e.reason.is_none() => {}
            Err(_) => return None,
        }
    }
    Some(Cow::Owned(text.into_bytes()))
}

/// Normalise `line` and any resolved members through `member_bytes`, then key.
pub(super) fn keyed_record<'a>(
    line: &'a [u8],
    source_schema: &'static str,
    target_schema: &'static str,
    factors: UnitFactors,
    member_bytes: &dyn Fn(u32) -> Option<&'a [u8]>,
) -> Option<String> {
    use super::content_key::{content_key_normalized, MemberLookup};
    let norm = normalize_record(line, source_schema, target_schema, factors)?;
    content_key_normalized(&norm, &|id| match member_bytes(id) {
        None => MemberLookup::Missing,
        Some(bytes) => match normalize_record(bytes, source_schema, target_schema, factors) {
            Some(m) => MemberLookup::Found(m),
            None => MemberLookup::Unverified,
        },
    })
}

#[cfg(test)]
#[path = "content_norm_tests.rs"]
mod tests;
