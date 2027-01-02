// SPDX-License-Identifier: MPL-2.0
//! Withhold obsolete types with no target representation (#10970, #10971).
//! Evaluate refs in the final schema and ID space, after conversion and edits.
//! Twin of packages/export/src/schema-converter-unrooted-upgrade.ts.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use ifc_lite_core::{AttrSlot, EntityScanner, SchemaVersion};
use ifc_lite_core::parser::{is_step_value, StepListItems};

use crate::schema_convert::{canon, schema_attribute_names};
use crate::schema_structural_varying::StructuralVarying;
use crate::schema_unrepresented::{missing_type_route, Route, VERBATIM_UPGRADE};
use crate::step_record_frame::{record_frame, RecordFrame};
use crate::step_slot::slots_of;
use crate::step_text::ref_spans;

#[derive(Clone, Copy)]
pub(crate) struct Upgrade {
    from: &'static str,
    to: &'static str,
}

impl Upgrade {
    pub(crate) fn between(from: &str, to: &str) -> Option<Self> {
        let (from, to) = (canon(from), canon(to));
        // An older target only leaves out quantities it has no class for (#14882).
        (from != to && matches!(to, "IFC2X3" | "IFC4") || matches!((from, to), ("IFC2X3" | "IFC4", "IFC4X3")))
            .then_some(Self { from, to })
    }

    /// [`Self::between`] for a model of a merged file, which leaves out a
    /// quantity its schema lacks even when the model needs no conversion.
    pub(crate) fn merging(from: &str, to: &str) -> Option<Self> {
        let (from, to) = (canon(from), canon(to));
        Self::between(from, to).or_else(|| matches!(to, "IFC2X3" | "IFC4").then_some(Self { from, to }))
    }

    /// `removesObsoleteResources`: whether `to` dropped types of `from`.
    pub(crate) fn removes_obsolete(self) -> bool {
        matches!((self.from, self.to), ("IFC2X3", "IFC4") | ("IFC2X3" | "IFC4", "IFC4X3"))
    }

    pub(crate) fn omitted_type(self, raw: &str) -> bool {
        if crate::schema_quantity_number::omits(raw, self.to) {
            return true;
        }
        if !self.removes_obsolete() {
            return false;
        }
        let upper = raw.bytes().any(|b| b.is_ascii_lowercase()).then(|| raw.to_ascii_uppercase());
        let ty = upper.as_deref().unwrap_or(raw);
        missing_type_route(ty, ty, self.from, self.to, schema_attribute_names(self.from, ty).is_some())
            == Route::Omitted
    }

    /// The streaming writers hold the DATA section only when the source
    /// may emit a removed type. The output scan resolves edits and selection.
    pub(crate) fn seeds(self, content: &[u8]) -> impl Iterator<Item = u32> + '_ {
        self.seeds_from(EntityScanner::new(content))
    }

    /// [`Self::seeds`] of text with no HEADER: a held DATA section or one record.
    pub(crate) fn section_seeds(self, section: &[u8]) -> impl Iterator<Item = u32> + '_ {
        self.seeds_from(crate::step_text::data_scanner(section))
    }

    fn seeds_from(self, mut scanner: EntityScanner<'_>) -> impl Iterator<Item = u32> + '_ {
        std::iter::from_fn(move || {
            while let Some((id, ty, _, _)) = scanner.next_entity() {
                if self.omitted_type(ty) {
                    return Some(id);
                }
            }
            None
        })
    }

    pub(crate) fn prune(self, text: &str, mut omitted: HashSet<u32>) -> Option<(String, HashSet<u32>, Vec<String>)> {
        let assignments = omitted.len();
        omitted.extend(self.section_seeds(text.as_bytes()));
        if self.removes_obsolete() {
            return prune(text, &omitted, self.to);
        }
        // Otherwise the ids given are type assignments a retype broke (#11500).
        prune_with_issue(text, &omitted, self.to, if omitted.len() > assignments { 14882 } else { 11500 })
    }
}

fn refs(value: &str) -> impl Iterator<Item = u32> + '_ {
    ref_spans(value.as_bytes()).filter_map(|span| span.id)
}

fn list_minimum(schema: SchemaVersion, ty: &str, attribute: AttrSlot) -> Option<usize> {
    // Sectioned-spine sections and positions correspond by index. Withhold on any loss.
    if !attribute.aggregate || ty == "IFCSECTIONEDSPINE" {
        return None;
    }
    if schema == SchemaVersion::Ifc2x3 {
        // IFC2X3_TC1 reference aggregates, including lists of SELECT. The
        // latter need not be in the positional bare-reference table (#15065).
        return match (ty, attribute.index) {
            ("IFCCURVEBOUNDEDPLANE", 2) | ("IFCPRESENTATIONLAYERWITHSTYLE", 7)
            | ("IFCRELCONNECTSPATHELEMENTS", 7 | 8) => Some(0),
            ("IFCBEZIERCURVE" | "IFCBSPLINECURVE" | "IFCRATIONALBEZIERCURVE", 1)
            | ("IFCPOLYLINE", 0) | ("IFCVIRTUALGRIDINTERSECTION", 0)
            | ("IFCCOMPOSITEPROFILEDEF", 2) | ("IFCSTRUCTURALPLANARACTIONVARYING", 13)
            | ("IFCSTRUCTURALSURFACEMEMBERVARYING", 9) => Some(2),
            ("IFCPOLYLOOP", 0) | ("IFCVERTEXBASEDTEXTUREMAP", 0 | 1) => Some(3),
            // Fixed arrays and value SELECT alternatives are indivisible.
            ("IFCSITE", 9 | 10) | ("IFCPROPERTYSINGLEVALUE", 2)
            | ("IFCPROPERTYBOUNDEDVALUE", 2 | 3) | ("IFCMEASUREWITHUNIT", 0)
            | ("IFCFLUIDFLOWPROPERTIES", 15) | ("IFCSERVICELIFEFACTOR", 5..=7)
            | ("IFCSOUNDVALUE", 6) => None,
            _ => Some(1),
        };
    }
    use crate::generated::ifc4_required_slots::{IFC4_AGGREGATE_PRUNE_EXCEPTIONS, IFC4X3_AGGREGATE_PRUNE_EXCEPTIONS};
    let exceptions = if schema == SchemaVersion::Ifc4 { IFC4_AGGREGATE_PRUNE_EXCEPTIONS } else { IFC4X3_AGGREGATE_PRUNE_EXCEPTIONS };
    let key = (ty, attribute.index);
    let special = exceptions
        .binary_search_by_key(&key, |&(name, index, _)| (name, index))
        .ok()
        .map(|i| exceptions[i].2);
    // Arrays and aggregate alternatives of SELECTs cannot be narrowed as a
    // variable-length STEP list. The sentinel describes a whole-slot loss.
    special.unwrap_or(Some(1))
}

fn list_members(value: &str) -> Option<Vec<&str>> {
    let mut items = StepListItems::of_list(value.as_bytes())?;
    if !is_step_value(value.as_bytes()) {
        return None;
    }
    let parts: Vec<&str> = items.by_ref().map(|part| {
        std::str::from_utf8(part).expect("STEP lexer trims only ASCII delimiters")
    }).collect();
    items.closed().then_some(parts)
}

fn read_slots<'a>(target: SchemaVersion, ty: &str, raw: &'a str) -> Option<(SchemaVersion, Vec<&'a str>, impl Iterator<Item = AttrSlot>)> {
    let values = slots_of(raw)?;
    let (schema, layout) = if let Some(layout) = target.attributes(ty) {
        (target, layout)
    } else if VERBATIM_UPGRADE.contains(&ty)
        || (target == SchemaVersion::Ifc4 && StructuralVarying::is_varying(ty))
    {
        (SchemaVersion::Ifc2x3, SchemaVersion::Ifc2x3.attributes(ty)?)
    } else {
        return None;
    };
    (values.len() == layout.len()).then_some((schema, values, layout))
}

#[derive(Default)]
struct Dependencies {
    users: HashMap<u32, Vec<usize>>,
    members: Vec<Option<usize>>,
    groups: Vec<Group>,
}

struct Group {
    owner: u32,
    remaining: usize,
    minimum: usize,
}

impl Dependencies {
    fn add(&mut self, owner: u32, members: &[&str], minimum: usize) {
        let group = self.groups.len();
        let first_member = self.members.len();
        for value in members {
            let member = self.members.len();
            let mut hits = refs(value).peekable();
            if hits.peek().is_some() {
                self.members.push(Some(group));
                for id in hits {
                    self.users.entry(id).or_default().push(member);
                }
            }
        }
        if self.members.len() != first_member {
            self.groups.push(Group { owner, remaining: members.len(), minimum });
        }
    }

    fn record(&mut self, target: SchemaVersion, id: u32, ty: &str, raw: &str) {
        let Some((schema, values, layout)) = read_slots(target, ty, raw) else {
            self.add(id, &[raw], 1);
            return;
        };
        for (value, attr) in values.into_iter().zip(layout) {
            if attr.optional {
                continue;
            }
            match list_minimum(schema, ty, attr).and_then(|min| Some((list_members(value)?, min))) {
                Some((members, min)) if min > 0 => self.add(id, &members, min),
                Some(_) => {},
                None => self.add(id, &[value], 1),
            }
        }
    }

    fn cascade(mut self, seeds: &HashSet<u32>) -> HashSet<u32> {
        let mut dropped = seeds.clone();
        let mut pending: Vec<u32> = seeds.iter().copied().collect();
        while let Some(id) = pending.pop() {
            for &member in self.users.get(&id).into_iter().flatten() {
                let Some(index) = self.members[member].take() else { continue };
                let group = &mut self.groups[index];
                group.remaining -= 1;
                if group.remaining < group.minimum && dropped.insert(group.owner) {
                    pending.push(group.owner);
                }
            }
        }
        dropped
    }
}

struct Record {
    id: u32,
    ty: String,
    span: Range<usize>,
    frame: Option<RecordFrame>,
}

fn index(text: &str, seeds: &HashSet<u32>, schema: SchemaVersion, mut scanner: EntityScanner<'_>) -> (Vec<Record>, HashSet<u32>) {
    let mut records = Vec::new();
    let mut dependencies = Dependencies::default();
    while let Some((id, name, start, end)) = scanner.next_entity() {
        let line = &text[start..end];
        let frame = record_frame(line);
        let ty = name.to_ascii_uppercase();
        if !seeds.contains(&id) {
            dependencies.record(schema, id, &ty, frame.map_or(line, |frame| frame.args(line)));
        }
        records.push(Record { id, ty, span: start..end, frame });
    }
    (records, dependencies.cascade(seeds))
}

/// IFC5-labelled STEP uses the IFC4X3 layout for reference repair. Keep the
/// declared target for diagnostics, including during a selected merge (#15065).
fn reference_layout(target: &str) -> Option<SchemaVersion> {
    match target {
        "IFC5" => Some(SchemaVersion::Ifc4x3),
        _ => SchemaVersion::from_file_schema(target),
    }
}

/// Find omissions in one emitted model body, including references to earlier omissions.
pub(crate) fn omitted_in_body(body: impl Iterator<Item = impl AsRef<str>>, known: &HashSet<u32>, to: &str) -> Option<HashSet<u32>> {
    let schema = reference_layout(canon(to))?;
    let mut dependencies = Dependencies::default();
    for line in body {
        let line = line.as_ref();
        let mut scan = crate::step_text::data_scanner(line);
        while let Some((id, name, start, end)) = scan.next_entity() {
            if !known.contains(&id) {
                let record = &line[start..end];
                dependencies.record(schema, id, &name.to_ascii_uppercase(),
                    record_frame(record).map_or(record, |frame| frame.args(record)));
            }
        }
    }
    Some(dependencies.cascade(known))
}

/// Apply an already settled cascade one emitted record at a time.
pub(crate) fn prune_record(line: &str, seeds: &HashSet<u32>, dropped: &HashSet<u32>, quantities: &HashMap<u32, String>, to: &str, losses: &mut Vec<String>) -> Option<String> {
    let to = canon(to);
    let schema = reference_layout(to)?;
    let (id, ty, _, _) = crate::step_text::data_scanner(line).next_entity()?;
    if dropped.contains(&id) {
        losses.push(quantities.get(&id).cloned().unwrap_or_else(|| omission(id, &ty.to_ascii_uppercase(), seeds, to, default_issue(to))));
        return Some(String::new());
    }
    rewrite(schema, line, &ty.to_ascii_uppercase(), record_frame(line)?, dropped)
}

/// The issue a warning names: the omissions of an upgrade, or of a quantity (#14882).
fn default_issue(to: &str) -> u32 {
    match to {
        "IFC4" => 10970,
        "IFC4X3" => 10971,
        _ => 14882,
    }
}

fn omission(id: u32, ty: &str, seeds: &HashSet<u32>, to: &str, issue: u32) -> String {
    // A dependent style can lose its last target even without a schema upgrade.
    if !seeds.contains(&id) && (issue == 15065 || crate::step_log::STYLE_RESCUE_TYPES.contains(&ty)) {
        return crate::step_log::withheld(id, ty, ty.starts_with("IFCREL"));
    }
    let reason = if seeds.contains(&id) {
        format!("the {to} schema does not declare its type")
    } else {
        format!("a required {to} attribute lost a reference")
    };
    format!("#{id} ({ty}) was omitted because {reason} (#{issue}).")
}

fn rewrite(schema: SchemaVersion, line: &str, ty: &str, frame: RecordFrame, dropped: &HashSet<u32>) -> Option<String> {
    let raw = frame.args(line);
    let touches = |value| refs(value).any(|id| dropped.contains(&id));
    if !touches(raw) {
        return None;
    }
    let (schema, values, layout) = read_slots(schema, ty, raw)?;
    let slots: Vec<String> = values.into_iter().zip(layout).map(|(value, attr)| {
        if !touches(value) {
            return value.to_owned();
        }
        if let Some(min) = list_minimum(schema, ty, attr) {
            if let Some(mut members) = list_members(value) {
                members.retain(|member| !touches(member));
                if members.len() >= min {
                    return format!("({})", members.join(","));
                }
            }
        }
        "$".to_owned()
    }).collect();
    Some(frame.with_args(line, &slots.join(",")))
}

/// Return the rewritten text, omitted IDs and warnings for the records removed.
pub(crate) fn prune(text: &str, seeds: &HashSet<u32>, to: &str) -> Option<(String, HashSet<u32>, Vec<String>)> {
    prune_with_issue(text, seeds, to, default_issue(canon(to)))
}

/// The records an export without a conversion leaves out: type assignments a
/// retype broke (#11500), and quantities the schema has no class for (#14882).
pub(crate) fn prune_assignments(text: &str, seeds: &HashSet<u32>, to: &str) -> Option<(String, HashSet<u32>, Vec<String>)> {
    let mut scanner = crate::step_text::data_scanner(text);
    let mut quantity = false;
    while let Some((id, ty, _, _)) = scanner.next_entity() {
        quantity |= seeds.contains(&id) && crate::schema_quantity_number::omits(ty, canon(to));
    }
    prune_with_issue(text, seeds, to, if quantity { 14882 } else { 11500 })
}

pub(crate) fn prune_with_issue(text: &str, seeds: &HashSet<u32>, to: &str, issue: u32) -> Option<(String, HashSet<u32>, Vec<String>)> {
    if seeds.is_empty() { return None; }
    let to = canon(to);
    let schema = reference_layout(to)?;
    let (records, dropped) = index(text, seeds, schema, crate::step_text::data_scanner(text));
    let quantities = crate::schema_quantity_number::warnings(|| std::iter::once(text), seeds, to);
    let mut out = String::with_capacity(text.len());
    let mut warnings = Vec::new();
    let mut copied = 0;
    for record in records {
        out.push_str(&text[copied..record.span.start]);
        let line = &text[record.span.clone()];
        copied = record.span.end;
        if dropped.contains(&record.id) {
            warnings.push(quantities.get(&record.id).cloned().unwrap_or_else(|| omission(record.id, &record.ty, seeds, to, issue)));
            // Each writer appends a newline immediately after its record.
            copied += usize::from(text.as_bytes().get(copied) == Some(&b'\n'));
        } else if let Some(rewritten) = record.frame.and_then(|frame| rewrite(schema, line, &record.ty, frame, &dropped)) {
            out.push_str(&rewritten);
        } else {
            out.push_str(line);
        }
    }
    out.push_str(&text[copied..]);
    Some((out, dropped, warnings))
}
