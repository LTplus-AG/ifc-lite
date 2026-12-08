// SPDX-License-Identifier: MPL-2.0
use ifc_lite_core::{slot, AttributeValue, EntityDecoder, EntityScanner, IfcType};
use std::collections::HashSet;

fn seconds_per_unit(decoder: &mut EntityDecoder, mut id: u32) -> Option<f64> {
    let mut visited = HashSet::new();
    let mut factor = 1.0;
    while visited.insert(id) {
        let unit = decoder.decode_by_id(id).ok()?;
        if !unit
            .enum_at(slot::IfcNamedUnit::UNIT_TYPE)?
            .eq_ignore_ascii_case("TIMEUNIT")
        {
            return None;
        }
        match unit.ifc_type {
            IfcType::IfcSIUnit
                if unit
                    .enum_at(slot::IfcSIUnit::NAME)?
                    .eq_ignore_ascii_case("SECOND") =>
            {
                let prefix = unit.attr(slot::IfcSIUnit::PREFIX)?;
                if !matches!(prefix, AttributeValue::Null) {
                    factor *= ifc_lite_core::units::try_si_prefix_multiplier(prefix.as_enum()?)?;
                }
                return (factor > 0.0 && factor.is_finite()).then_some(factor);
            }
            IfcType::IfcConversionBasedUnit => {
                let dimensions = decoder.decode_by_id(unit.ref_at(slot::IfcConversionBasedUnit::DIMENSIONS)?).ok()?;
                use AttributeValue::Integer;
                if dimensions.ifc_type != IfcType::IfcDimensionalExponents
                    || !matches!(dimensions.attributes.as_slice(), [Integer(0), Integer(0), Integer(1), Integer(0), Integer(0), Integer(0), Integer(0)]) {
                    return None;
                }
                let measure = decoder
                    .decode_by_id(unit.ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR)?)
                    .ok()?;
                if measure.ifc_type != IfcType::IfcMeasureWithUnit {
                    return None;
                }
                let (ty, number) = measure
                    .attr(slot::IfcMeasureWithUnit::VALUE_COMPONENT)?
                    .as_typed()?;
                let value = match number {
                    AttributeValue::Float(v) => *v,
                    AttributeValue::Integer(v) => *v as f64,
                    _ => return None,
                };
                if !value.is_finite() || value <= 0.0 {
                    return None;
                }
                let kind = crate::step_log::check_real_measure(
                    Some(ifc_lite_core::SchemaFamily::Ifc2x3), ty, value, true,
                ).ok()?;
                if matches!(kind, crate::step_log::MeasureNumber::Integer(_))
                    && !matches!(number, AttributeValue::Integer(_))
                {
                    return None;
                }
                factor *= value;
                id = measure.ref_at(slot::IfcMeasureWithUnit::UNIT_COMPONENT)?;
            }
            _ => return None,
        }
    }
    None
}

/// The project time unit of a source file, read past its HEADER.
pub(crate) fn project_time_scale(content: &[u8]) -> Option<f64> {
    let mut scanner = EntityScanner::new(content);
    let mut decoder = EntityDecoder::new(content);
    let projects = std::iter::from_fn(|| scanner.next_entity())
        .filter_map(|(id, ty, _, _)| ty.eq_ignore_ascii_case("IFCPROJECT").then_some(id)).collect::<Vec<_>>();
    scale_for_projects(&mut decoder, &projects)
}

/// [`project_time_scale`] of text with no HEADER, read from its first byte in one pass.
pub(crate) fn section_time_scale(section: &str) -> Option<f64> {
    let mut projects = Vec::new();
    let mut decoder = crate::step_text::data_decoder(section, |id, ty| {
        if ty.eq_ignore_ascii_case("IFCPROJECT") {
            projects.push(id);
        }
    });
    scale_for_projects(&mut decoder, &projects)
}

pub(crate) fn scale_for_projects(decoder: &mut EntityDecoder, projects: &[u32]) -> Option<f64> {
    let mut scale = None;
    for &id in projects {
        let project = decoder.decode_by_id(id).ok()?;
        if project.ifc_type != IfcType::IfcProject { return None; }
        let assignment = decoder
            .decode_by_id(project.ref_at(slot::IfcProject::UNITS_IN_CONTEXT)?)
            .ok()?;
        if assignment.ifc_type != IfcType::IfcUnitAssignment {
            return None;
        }
        let mut found = false;
        for unit_id in assignment.ref_list_at(slot::IfcUnitAssignment::UNITS)? {
            let unit = decoder.decode_by_id(unit_id).ok()?;
            if !unit.ifc_type.is_subtype_of(IfcType::IfcNamedUnit)
                || !unit
                    .enum_at(slot::IfcNamedUnit::UNIT_TYPE)
                    .is_some_and(|v| v.eq_ignore_ascii_case("TIMEUNIT"))
            {
                continue;
            }
            if found { return None; }
            let factor = seconds_per_unit(decoder, unit_id)?;
            if scale.is_some_and(|previous| previous != factor) {
                return None;
            }
            scale = Some(factor);
            found = true;
        }
        if !found {
            return None;
        }
    }
    scale
}

/// Source records needed to resolve and validate a project TIMEUNIT.
pub(crate) fn graph_type(ty: &str) -> bool {
    ty.get(ty.len().saturating_sub(4)..).is_some_and(|suffix| suffix.eq_ignore_ascii_case("UNIT"))
        || ["IFCPROJECT", "IFCUNITASSIGNMENT", "IFCDIMENSIONALEXPONENTS", "IFCCONVERSIONBASEDUNITWITHOFFSET"]
            .iter().any(|name| ty.eq_ignore_ascii_case(name))
}

/// A subset can omit the source project. Rebuild just its unit graph with the same
/// accepted edits and copy-on-write repointing used to serialize the records.
pub(crate) fn effective_source_scale(
    content: &[u8],
    index: &crate::step_index::RecordIndex,
    edits: &std::collections::HashMap<u32, std::collections::BTreeMap<usize, String>>,
    repointed: &std::collections::HashMap<u32, std::collections::BTreeMap<usize, String>>,
    copies: &[crate::step_cow::Copy],
) -> Option<f64> {
    use crate::step_text::{apply_attr_mutations_counted, merge_edits, renumber};
    if edits.is_empty() && copies.is_empty() {
        return project_time_scale(content);
    }
    let mut graph = String::new();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, ty, start, end)) = scanner.next_entity() {
        if !graph_type(ty) || !index.is_kept(id, start) {
            continue;
        }
        let line = String::from_utf8_lossy(&content[start..end]);
        if let Some(mutations) = merge_edits(edits.get(&id), repointed.get(&id)) {
            graph.push_str(&apply_attr_mutations_counted(&line, &mutations, &mut 0));
        } else {
            graph.push_str(&line);
        }
        graph.push('\n');
    }
    for (id, source, changes) in copies {
        let &(start, end) = index.spans.get(source)?;
        let line = String::from_utf8_lossy(&content[start..end]);
        let edited = crate::step_cow::apply_copy_edits(&line, edits.get(source), changes, &mut 0);
        graph.push_str(&renumber(&edited, *id));
        graph.push('\n');
    }
    project_time_scale(graph.as_bytes())
}

/// A section with no HEADER is read from its first byte: a `DATA(...)` record
/// after the project's units does not hide them (#12500 follow-up).
#[test]
fn a_section_time_unit_is_read_before_a_data_record() {
    let file = crate::export_step(include_str!("../tests/fixtures/schema_duration_timeunit.ifc").as_bytes(),
        &crate::StepOptions { schema: Some("IFC4".into()), ..Default::default() }).unwrap();
    let records = &file[EntityScanner::new(&file).position()..file.rfind("ENDSEC;").unwrap()];
    let section = format!("{records}#9999=DATA('x');\n");
    assert_eq!(section_time_scale(records), Some(60.0));
    assert_eq!(section_time_scale(&section), Some(60.0));
    assert_eq!(project_time_scale(section.as_bytes()), Some(60.0), "a record named DATA is not the marker");
}
