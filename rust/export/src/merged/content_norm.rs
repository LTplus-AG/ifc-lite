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

use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::{EntityDecoder, ProjectUnits};

use super::super::units::{units_compatible, ModelUnitMode};
use super::super::MergedModel;
use crate::schema_convert::{convert_step_line, holds_value};
use crate::schema_enum::ConversionChecks;
use crate::schema_ifc2x3_slots::Ifc2x3SlotFill;
use crate::schema_material_referent::MaterialReferents;
use crate::step_record_frame::record_frame;
use crate::step_slot::{split_top_level_args, without_comments};
use scale::rescale_for_content_key;

/// Source-to-primary multiplicative factors for dimensional attributes.
#[derive(Clone, Copy, Debug)]
pub(super) struct UnitFactors {
    pub(super) length: f64,
    pub(super) area: f64,
    pub(super) volume: f64,
    /// Mass per length: the mass-unit ratio over the length ratio, or the
    /// declared derived unit's (TS `profileFactors`).
    pub(super) mass_per_length: f64,
}

/// One model's SI unit scales, in [`UnitFactors`] order.
type UnitScales = [f64; 4];

impl UnitFactors {
    pub(super) const IDENTITY: Self = Self { length: 1.0, area: 1.0, volume: 1.0, mass_per_length: 1.0 };

    pub(super) fn is_identity(self) -> bool {
        self.length == 1.0 && self.area == 1.0 && self.volume == 1.0 && self.mass_per_length == 1.0
    }

    fn between(model: UnitScales, primary: UnitScales) -> Self {
        let factor = |m: f64, p: f64| {
            if units_compatible(m, p) || !m.is_finite() || !p.is_finite() || m <= 0.0 || p <= 0.0 {
                1.0
            } else {
                m / p
            }
        };
        // An unresolvable declared mass unit stays NaN, so only a value that inherits it fails to scale.
        let mass_per_length = if units_compatible(model[3], primary[3]) { 1.0 } else { model[3] / primary[3] };
        Self { length: factor(model[0], primary[0]), area: factor(model[1], primary[1]), volume: factor(model[2], primary[2]), mass_per_length }
    }
}

/// Resolve SI scales for one model, falling back to `length^2` and `length^3`
/// when area/volume units are not explicitly declared (mirrors
/// `MergedExporter::resolveDerivedUnitScale`), and to the project mass unit
/// (kilogram by default) per length for mass per length (mirrors
/// `profileMeasureFactors`). A declared unit that cannot be resolved is NaN.
pub(super) fn model_unit_scales(content: &[u8], length: f64) -> UnitScales {
    let mut decoder = EntityDecoder::new(content);
    let units = ProjectUnits::resolve_file(&mut decoder);
    let derived = |kind: &str, fallback: f64| {
        units
            .resolved_for_unit_type(kind)
            .map(|u| u.si_scale)
            .filter(|&s| s > 0.0 && s.is_finite())
            .unwrap_or(fallback)
    };
    let declared = |unit_type: &str, measure: &str| match units.unit_for_measure(measure) {
        None => Some(f64::NAN),
        Some(_) => units.resolved_for_unit_type(unit_type).map(|u| u.si_scale).map(|s| if s > 0.0 && s.is_finite() { s } else { f64::NAN }),
    };
    let mass_per_length = declared("MASSPERLENGTHUNIT", "IFCMASSPERLENGTHMEASURE").unwrap_or_else(|| {
        let mass = match units.unit_for_measure("IFCMASSMEASURE") {
            None => f64::NAN,
            Some(_) => units.resolved_for_unit_type("MASSUNIT").map_or(1.0, |u| u.si_scale),
        };
        mass / length
    });
    [length, derived("AREAUNIT", length * length), derived("VOLUMEUNIT", length * length * length), mass_per_length]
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
        .map_or([1.0; 4], |(m, mode)| model_unit_scales(m.content, mode.source_scale));
    models.iter().zip(modes).enumerate().map(|(i, (model, mode))| {
        if i == 0 || !mode.rescale_required || units_compatible(mode.source_scale, primary[0]) {
            UnitFactors::IDENTITY
        } else {
            UnitFactors::between(model_unit_scales(model.content, mode.source_scale), primary)
        }
    }).collect()
}

/// One model's records, as a content key reads them (#12720).
pub(super) struct KeySource<'a, 'f> {
    pub(super) schema: &'static str,
    pub(super) target_schema: &'static str,
    pub(super) factors: UnitFactors,
    /// Another record of the same model, by id.
    pub(super) record: &'f dyn Fn(u32) -> Option<&'a [u8]>,
    /// The model's project time unit in seconds (#11192).
    pub(super) time_scale: &'f dyn Fn() -> Option<f64>,
}

/// The id `#n` that slot `index` of `line` names, if it names one.
fn slot_ref(line: &str, index: usize) -> Option<u32> {
    let frame = record_frame(line)?;
    let args = split_top_level_args(frame.args(line))?;
    without_comments(args.get(index)?).trim().strip_prefix('#')?.parse().ok()
}

/// Whether `line` is an enumerated value whose enumeration declares its own
/// unit: emission leaves such a selection unscaled (TS `selectionHasExplicitUnit`).
fn selection_has_explicit_unit(line: &str, src: &KeySource<'_, '_>) -> bool {
    let is = |line: &str, ty: &str| record_frame(line).is_some_and(|f| f.head.type_name(line).eq_ignore_ascii_case(ty));
    if !is(line, "IFCPROPERTYENUMERATEDVALUE") {
        return false;
    }
    let Some(domain) = slot_ref(line, 3).and_then(|id| (src.record)(id)).map(String::from_utf8_lossy) else { return false };
    is(&domain, "IFCPROPERTYENUMERATION")
        && record_frame(&domain).and_then(|f| split_top_level_args(f.args(&domain))).is_some_and(|args| args.get(2).is_some_and(|u| holds_value(u)))
}

/// Normalise one source record into the merge's primary unit and target schema
/// for content-keying. Returns `None` when the record cannot be verified.
pub(super) fn normalize_record<'a>(bytes: &'a [u8], src: &KeySource<'a, '_>) -> Option<Cow<'a, [u8]>> {
    let (source_schema, target_schema, factors) = (src.schema, src.target_schema, src.factors);
    if source_schema == target_schema && factors.is_identity() {
        return Some(Cow::Borrowed(bytes));
    }
    let mut text = if crate::schema_typed_properties::applies_to_source(bytes, source_schema, target_schema) {
        crate::schema_typed_properties::source_text(bytes, true).into_owned()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    if !factors.is_identity() && !selection_has_explicit_unit(&text, src) {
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
        if checks.forms.defers_temporal_values() {
            text = finish_temporal_values(text, local_id, &mut checks, src)?;
        }
    }
    Some(Cow::Owned(text.into_bytes()))
}

/// Finish the deferred work-control durations and IFC2X3 calendar dates of
/// `text` as emission does after the merge (`finish_merged_model`,
/// `finish_temporal_values`): durations in the model's project time unit, and
/// dates read from the date records the model holds, so equal values key alike.
fn finish_temporal_values(text: String, id: u32, checks: &mut ConversionChecks, src: &KeySource<'_, '_>) -> Option<String> {
    checks.forms.durations.finish_model(src.time_scale);
    let mut section = text + "\n";
    let mut queue = Vec::new();
    crate::step_text::refs_in_line(section.as_bytes(), &mut queue);
    let mut seen = std::collections::HashSet::new();
    while let Some(child) = queue.pop() {
        let Some(line) = (src.record)(child).filter(|_| seen.insert(child)) else { continue };
        let line = String::from_utf8_lossy(line);
        if record_frame(&line).is_some_and(|f| crate::schema_value_forms::date_carrier(f.head.type_name(&line))) {
            crate::step_text::refs_in_line(line.as_bytes(), &mut queue);
            section.push_str(&line);
            section.push('\n');
        }
    }
    let Some((finished, _)) = checks.forms.finish_temporal_values(&section, &mut 0, &mut |_| {}) else {
        return Some(section.lines().next()?.to_owned());
    };
    let mut scanner = crate::step_text::data_scanner(&finished);
    std::iter::from_fn(|| scanner.next_entity()).find(|e| e.0 == id).map(|(_, _, start, end)| finished[start..end].to_owned())
}

/// Normalise `line` and any resolved members of its model, then key.
pub(super) fn keyed_record<'a>(line: &'a [u8], src: &KeySource<'a, '_>) -> Option<String> {
    use super::content_key::{content_key_normalized, MemberLookup};
    let norm = normalize_record(line, src)?;
    content_key_normalized(&norm, &|id| match (src.record)(id) {
        None => MemberLookup::Missing,
        Some(bytes) => match normalize_record(bytes, src) {
            Some(m) => MemberLookup::Found(m),
            None => MemberLookup::Unverified,
        },
    })
}

#[path = "content_scale.rs"]
mod scale;

#[cfg(test)]
#[path = "content_norm_tests.rs"]
mod tests;
