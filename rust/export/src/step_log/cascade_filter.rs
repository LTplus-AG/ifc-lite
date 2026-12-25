// SPDX-License-Identifier: MPL-2.0
//! Per-record reference filtering for the withheld-record cascade (#15065):
//! narrows lists, nulls optional attributes, or withholds a record whose
//! required attribute or list has nothing left.

use std::collections::HashSet;

use ifc_lite_core::{AttrSlot, SchemaVersion};

use crate::generated::ifc4_required_slots::{
    IFC4X3_AGGREGATE_PRUNE_EXCEPTIONS, IFC4_AGGREGATE_PRUNE_EXCEPTIONS,
};
use crate::step_record_frame::{record_frame, record_head};
use crate::step_reference_list::{split_list_body, unwrap_list_slot};
use crate::step_text::ref_spans;

use super::super::lines::read_slots;
use super::super::refilter::{filter_source_line, withheld as withheld_warning, Filtered, STYLE_RESCUE_TYPES};

/// Non-default aggregate pruning bounds for IFC2X3, matching `AttributeKindResolver`
/// over `IFC2X3_TC1.exp`. Every other `AttrSlot` with `aggregate == true` is a
/// LIST/SET with lower bound 1; `None` preserves a fixed-size array or select
/// alternative as a whole value.
const IFC2X3_AGGREGATE_PRUNE_EXCEPTIONS: &[(&str, usize, Option<usize>)] = &[
    ("IFCBEZIERCURVE", 1, Some(2)),
    ("IFCBSPLINECURVE", 1, Some(2)),
    ("IFCCOMPOSITEPROFILEDEF", 2, Some(2)),
    ("IFCCURVEBOUNDEDPLANE", 2, Some(0)),
    ("IFCDIRECTION", 0, Some(2)),
    ("IFCFLUIDFLOWPROPERTIES", 15, None),
    ("IFCMEASUREWITHUNIT", 0, None),
    ("IFCPOLYLINE", 0, Some(2)),
    ("IFCPOLYLOOP", 0, Some(3)),
    ("IFCPRESENTATIONLAYERWITHSTYLE", 7, Some(0)),
    ("IFCPROPERTYBOUNDEDVALUE", 2, None),
    ("IFCPROPERTYBOUNDEDVALUE", 3, None),
    ("IFCPROPERTYSINGLEVALUE", 2, None),
    ("IFCRATIONALBEZIERCURVE", 1, Some(2)),
    ("IFCRATIONALBEZIERCURVE", 5, Some(2)),
    ("IFCRELCONNECTSPATHELEMENTS", 7, Some(0)),
    ("IFCRELCONNECTSPATHELEMENTS", 8, Some(0)),
    ("IFCSECTIONEDSPINE", 1, Some(2)),
    ("IFCSECTIONEDSPINE", 2, Some(2)),
    ("IFCSERVICELIFEFACTOR", 5, None),
    ("IFCSERVICELIFEFACTOR", 6, None),
    ("IFCSERVICELIFEFACTOR", 7, None),
    ("IFCSITE", 9, None),
    ("IFCSITE", 10, None),
    ("IFCSOUNDVALUE", 6, None),
    ("IFCSTRUCTURALPLANARACTIONVARYING", 13, Some(2)),
    ("IFCSTRUCTURALSURFACEMEMBERVARYING", 9, Some(2)),
    ("IFCTEXTUREVERTEX", 0, Some(2)),
    ("IFCVERTEXBASEDTEXTUREMAP", 0, Some(3)),
    ("IFCVERTEXBASEDTEXTUREMAP", 1, Some(3)),
    ("IFCVIRTUALGRIDINTERSECTION", 0, Some(2)),
    ("IFCVIRTUALGRIDINTERSECTION", 1, Some(2)),
];

pub(super) fn is_withholdable_type(upper: &str) -> bool {
    upper.starts_with("IFCREL") || STYLE_RESCUE_TYPES.contains(&upper)
}

pub(super) fn args_tail(line: &str) -> &str {
    record_head(line).map_or(line, |head| &line[head.open + 1..])
}

pub(super) fn record_type_upper(line: &str) -> String {
    record_head(line)
        .map(|h| h.type_name(line).to_ascii_uppercase())
        .unwrap_or_default()
}

fn refs_any(text: &str, ids: &HashSet<u32>) -> bool {
    !ids.is_empty()
        && ref_spans(text.as_bytes())
            .filter_map(|span| span.id)
            .any(|r| ids.contains(&r))
}

fn framed(raw: &str) -> (&str, &str) {
    let attr = raw.trim();
    let start = raw.find(attr).unwrap_or(0);
    (&raw[..start], &raw[start + attr.len()..])
}

fn list_minimum(schema: &str, upper: &str, attr: AttrSlot) -> Option<usize> {
    if !attr.aggregate || upper == "IFCSECTIONEDSPINE" {
        return None;
    }
    let exceptions = match schema {
        "IFC2X3" => IFC2X3_AGGREGATE_PRUNE_EXCEPTIONS,
        "IFC4" => IFC4_AGGREGATE_PRUNE_EXCEPTIONS,
        "IFC4X3" => IFC4X3_AGGREGATE_PRUNE_EXCEPTIONS,
        _ => return None,
    };
    let key = (upper, attr.index);
    exceptions
        .binary_search_by_key(&key, |&(n, idx, _)| (n, idx))
        .ok()
        .map(|i| exceptions[i].2)
        .unwrap_or(Some(1))
}

fn filter_other_record(
    line: &str,
    id: u32,
    upper: &str,
    schema: &str,
    withheld: &HashSet<u32>,
) -> Filtered {
    let layout_schema = if schema == "IFC5" { "IFC4X3" } else { schema };
    let Some(frame) = record_frame(line) else {
        return Filtered::Withhold(withheld_warning(id, upper, false));
    };
    let Some((_, args)) = read_slots(line) else {
        return Filtered::Withhold(withheld_warning(id, upper, false));
    };
    let Some(version) = SchemaVersion::from_file_schema(layout_schema) else {
        return Filtered::Withhold(withheld_warning(id, upper, false));
    };
    let Some(layout) = version.attributes(upper) else {
        return Filtered::Withhold(withheld_warning(id, upper, false));
    };
    if args.len() != layout.len() {
        return Filtered::Withhold(withheld_warning(id, upper, false));
    }

    let mut changed = false;
    let mut next = Vec::with_capacity(args.len());
    for (raw, attr) in args.iter().zip(layout) {
        if !refs_any(raw, withheld) {
            next.push(raw.clone());
            continue;
        }
        if let Some(min) = list_minimum(layout_schema, upper, attr) {
            if let Some((lead, body, trail)) = unwrap_list_slot(raw) {
                let items = split_list_body(body);
                let survivors: Vec<String> = items
                    .into_iter()
                    .filter(|item| !refs_any(item, withheld))
                    .collect();
                if !survivors.is_empty() && survivors.len() >= min {
                    changed = true;
                    next.push(format!("{lead}({}){trail}", survivors.join(",")));
                    continue;
                }
                if survivors.is_empty() && min == 0 && !attr.optional {
                    changed = true;
                    next.push(format!("{lead}(){trail}"));
                    continue;
                }
                if attr.optional {
                    changed = true;
                    next.push(format!("{lead}${trail}"));
                    continue;
                }
                return Filtered::Withhold(withheld_warning(id, upper, false));
            }
        }
        if attr.optional {
            let (lead, trail) = framed(raw);
            changed = true;
            next.push(format!("{lead}${trail}"));
            continue;
        }
        return Filtered::Withhold(withheld_warning(id, upper, false));
    }

    if changed {
        Filtered::Rewrite(frame.with_args(line, &next.join(",")))
    } else {
        Filtered::Keep
    }
}

fn force_withhold_warning(line: &str, id: u32, upper: &str, schema: &str) -> Filtered {
    match filter_source_line(line, id, upper, schema, &|_| true, true) {
        Filtered::Withhold(w) => Filtered::Withhold(w),
        _ if upper.starts_with("IFCREL") => {
            Filtered::Withhold(withheld_warning(id, upper, true))
        }
        _ => Filtered::Withhold(withheld_warning(id, upper, false)),
    }
}

pub(super) fn filter_for_withheld(
    line: &str,
    id: u32,
    upper: &str,
    schema: &str,
    withheld: &HashSet<u32>,
) -> Filtered {
    if is_withholdable_type(upper) {
        return match filter_source_line(line, id, upper, schema, &|r| withheld.contains(&r), true) {
            Filtered::Withhold(w) => Filtered::Withhold(w),
            Filtered::Keep if refs_any(args_tail(line), withheld) => {
                force_withhold_warning(line, id, upper, schema)
            }
            Filtered::Rewrite(ref rewritten) if refs_any(args_tail(rewritten), withheld) => {
                force_withhold_warning(line, id, upper, schema)
            }
            other => other,
        };
    }
    filter_other_record(line, id, upper, schema, withheld)
}
