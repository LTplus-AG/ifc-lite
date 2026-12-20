// SPDX-License-Identifier: MPL-2.0
//! An element that now carries two property sets of one name, and an
//! occurrence a later model's re-stamped type now types (#12648, #12741).
//!
//! A property set kept apart by content is written beside the earlier set it
//! repeats, and the later model's relation attaches it to the element both
//! models share. Both sets are kept, as neither is the one to drop; this
//! reports each such element with the models the sets came from. Read from the
//! written records, record by record as a record may span lines, once the
//! output is final, and only when a copy was re-stamped. The TypeScript twin
//! is `packages/export/src/merged-duplicate-sets.ts`.
//!
//! An occurrence typed in two models keeps one type, as IsTypedBy is
//! SET [0:1] (#5471): the first model's, unless a later model's type was
//! re-stamped as an edited copy. Then the edited copy types it (#12741, see
//! `retype.rs`), and [`kept_apart_warnings`] says so.

use std::collections::{BTreeSet, HashMap, HashSet};

use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::step_encoding::decode_step_literal;
use ifc_lite_core::{slot, EntityScanner, IfcType};

use super::super::plan::{ModelIndex, ModelPlan, PlanCtx};
use super::{content_differs, is_shared_container_type, read_leading_guid, GuidRecord};
use crate::step_text::ref_spans;

/// How many elements the warning names.
const NAMED_ELEMENTS: usize = 3;

/// The label of the model whose id range holds `final_id`: the last one starting at or below it, or `?`.
fn model_label(models: &[(u32, String)], final_id: u32) -> &str {
    models.iter().rfind(|&&(first_id, _)| first_id <= final_id).map_or("?", |(_, label)| label.as_str())
}

/// One warning: `count`, `head` and the first entries in sort order, or none without entries.
fn summary(count: usize, head: &str, entries: &BTreeSet<String>) -> Option<String> {
    let named: Vec<&str> = entries.iter().take(NAMED_ELEMENTS).map(String::as_str).collect();
    (!entries.is_empty()).then(|| format!("{count} {head} (#12648): {}", named.join("; ")))
}

/// The warnings over the written `out` when a copy was re-stamped (`kept_apart`, by final id): every
/// element carrying property sets of one name from different models where one is such a copy, and every
/// occurrence such a copy now types in place of an earlier model's type. `retyped` holds each such
/// occurrence with the copy and the rel that types it, by final id; the model named is the rel's, as a
/// third model's rel can name the second's copy. `models` is each non-empty model's first final id and label, in merge order.
pub(super) fn kept_apart_warnings(
    chunks: impl IntoIterator<Item = impl AsRef<str>>,
    kept_apart_by_id: &HashMap<u32, String>,
    retyped: &[(u32, u32, u32)],
    models: &[(u32, String)],
) -> Vec<String> {
    if kept_apart_by_id.is_empty() {
        return Vec::new();
    }
    let (mut names, mut sets_of, mut line_of) = (HashMap::new(), HashMap::<u32, Vec<u32>>::new(), HashMap::new());
    let (mut objects, mut sets) = (Vec::new(), Vec::new());
    let occurrences: HashSet<_> = retyped.iter().map(|r| r.0).collect();
    for chunk in chunks {
        let out = chunk.as_ref();
        let mut scanner = EntityScanner::new_at(out.as_bytes(), 0);
        while let Some((id, keyword, start, end)) = scanner.next_entity() {
            let line = &out[start..end];
            let Some(record) = StepRecord::parse(line.as_bytes()) else { continue };
            let guid = read_leading_guid(line);
            if guid.is_some() || kept_apart_by_id.contains_key(&id) || occurrences.contains(&id) {
                line_of.insert(id, (keyword.to_owned(), guid));
            }
            if IfcType::from_str(keyword).is_subtype_of(IfcType::IfcPropertySetDefinition) {
                if let Some(name) = record.attr(slot::IfcRoot::NAME.index()).and_then(decode_step_literal) {
                    names.insert(id, name.into_owned());
                }
            } else if keyword.eq_ignore_ascii_case("IFCRELDEFINESBYPROPERTIES") {
                // `#30`, or an IFC4 `IFCPROPERTYSETDEFINITIONSET((#30,#32))`: every set it assigns.
                sets.clear();
                sets.extend(record.attr(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index()).into_iter().flat_map(ref_spans).filter_map(|s| s.id));
                if !sets.is_empty() && record.ref_list_at(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index(), &mut objects).is_some() {
                    for &object in &objects {
                        sets_of.entry(object).or_default().extend(&sets);
                    }
                }
            }
        }
    }
    let mut kept_apart = HashSet::new();
    let mut kept_guids: BTreeSet<&str> = BTreeSet::new();
    for (&id, orig_guid) in kept_apart_by_id {
        if line_of.contains_key(&id) {
            kept_apart.insert(id);
            kept_guids.insert(orig_guid.as_str());
        }
    }
    if kept_apart.is_empty() {
        return Vec::new();
    }
    let named_guids: Vec<&str> = kept_guids.iter().take(NAMED_ELEMENTS).copied().collect();
    let headline = format!(
        "{} record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
        kept_apart.len(),
        named_guids.join(", "),
    );
    let guid = |id: u32| {
        line_of.get(&id).and_then(|(_, guid)| guid.clone()).unwrap_or_else(|| format!("#{id}"))
    };
    let (mut entries, mut elements) = (BTreeSet::new(), HashSet::new());
    for (&object, sets) in &sets_of {
        for name in sets.iter().filter(|set| kept_apart.contains(set)).filter_map(|set| names.get(set)) {
            let same: BTreeSet<u32> = sets.iter().copied().filter(|set| names.get(set) == Some(name)).collect();
            // Ids rise with merge order, so the labels come out in it.
            let mut from: Vec<&str> = same.iter().map(|&set| model_label(models, set)).collect();
            from.dedup();
            if from.len() < 2 {
                continue;
            }
            let from: Vec<String> = from.iter().map(|label| format!("model {label}")).collect();
            let count = if same.len() == 2 { "two".to_owned() } else { same.len().to_string() };
            let listed = format!("{} and {}", from[..from.len() - 1].join(", "), from[from.len() - 1]);
            elements.insert(object);
            entries.insert(format!("{} now carries {count} {name}: from {listed}", guid(object)));
        }
    }
    let (mut occurrences, mut typed) = (HashSet::new(), BTreeSet::new());
    for &(occurrence, ty, rel) in retyped.iter().filter(|&&(occ, ty, _)| kept_apart.contains(&ty) && line_of.contains_key(&occ)) {
        let kind = line_of.get(&occurrence).map_or("occurrence".to_owned(), |(keyword, _)| {
            let lower = keyword.to_ascii_lowercase();
            lower.strip_prefix("ifc").unwrap_or(&lower).to_owned()
        });
        occurrences.insert(occurrence);
        let (occurrence_guid, type_guid, label) = (guid(occurrence), guid(ty), model_label(models, rel));
        typed.insert(format!("{kind} {occurrence_guid} typed by {type_guid} from model {label}"));
    }
    let same_name = "element(s) now carry property sets of the same name from different models, all kept";
    let took_type = "occurrence(s) take a later model's edited type over an earlier model's type";
    let warnings = [Some(headline), summary(elements.len(), same_name, &entries), summary(occurrences.len(), took_type, &typed)];
    warnings.into_iter().flatten().collect()
}

/// Later records kept apart by content (#12648) and unified containers with differing attributes (#12661).
#[derive(Default)]
pub(in crate::merged) struct KeptApart {
    /// Final id → repeated GlobalId; single source of truth for warnings and `release_omitted`.
    by_id: HashMap<u32, String>,
    copies: HashMap<String, Vec<(u32, String)>>,
    models: Vec<(u32, String)>,
    /// Per occurrence: two models can share a label, so the named set may be smaller.
    container_diffs_count: usize,
    container_diffs: BTreeSet<String>,
}

impl KeptApart {
    /// The next non-empty model, in merge order, starts at `first_id`.
    pub(in crate::merged) fn begin_model(&mut self, first_id: u32, label: &str) {
        self.models.push((first_id, label.to_owned()));
    }

    /// A record repeating `guid` was kept apart by content and re-stamped as `minted`, written as `final_id`.
    pub(in crate::merged) fn note(&mut self, guid: &str, minted: &str, final_id: u32) {
        self.by_id.insert(final_id, guid.to_owned());
        self.copies.entry(guid.to_owned()).or_default().push((final_id, minted.to_owned()));
    }

    /// Drop kept-apart state for records omitted by a later pass (e.g. schema-upgrade pruning).
    pub(in crate::merged) fn release_omitted(&mut self, omitted: &HashSet<u32>) {
        self.by_id.retain(|id, _| !omitted.contains(id));
        self.copies.retain(|_, list| {
            list.retain(|(id, _)| !omitted.contains(id));
            !list.is_empty()
        });
    }

    /// Record unified spatial containers whose own attributes differed from the earlier model's (#12661).
    pub(in crate::merged) fn note_container_diffs(&mut self, diffs: &[(String, String)], model_label: &str) {
        for (ty, guid) in diffs {
            self.container_diffs_count += 1;
            self.container_diffs.insert(format!("{ty} {guid} from model {model_label}"));
        }
    }

    /// The record written under `guid`, then every copy re-stamped from it.
    pub(in crate::merged) fn copies_of<'m, 'a>(&'m self, guid: &'m str, records: &'m HashMap<String, GuidRecord<'a>>) -> impl Iterator<Item = &'m GuidRecord<'a>> {
        let copies = self.copies.get(guid).into_iter().flatten().map(|(_, g)| g.as_str());
        std::iter::once(guid).chain(copies).filter_map(move |g| records.get(g))
    }

    /// Merge content warnings: kept-apart records, duplicate sets/types (#12648), and unified container diffs (#12661).
    pub(in crate::merged) fn warnings(&self, chunks: impl IntoIterator<Item = impl AsRef<str>>, retyped: &[(u32, u32, u32)]) -> Vec<String> {
        let mut out_warnings = Vec::new();
        if !self.by_id.is_empty() {
            out_warnings.extend(kept_apart_warnings(chunks, &self.by_id, retyped, &self.models));
        }
        if self.container_diffs_count > 0 {
            let named: Vec<&str> = self.container_diffs.iter().map(String::as_str).collect();
            out_warnings.push(format!(
                "{} spatial container(s) unified by GlobalId with differing attributes; the earlier model's attributes were kept (#12661): {}",
                self.container_diffs_count, named.join("; "),
            ));
        }
        out_warnings
    }
}

/// Collect included shared containers that unified onto an earlier record with the same GlobalId while differing in own attributes (#12661).
pub(super) fn collect_container_diffs(index: &ModelIndex, plan: &mut ModelPlan, ctx: &PlanCtx) {
    // Only unified records can lose their attributes; the diffs are sorted when the warning is built.
    for (&id, &final_id) in &plan.shared_remap {
        if !ctx.included.contains(&id) { continue; }
        let Some(guid) = plan.local_guids.get(&id) else { continue };
        let Some(prior) = ctx.guid_to_final.get(guid).filter(|prior| prior.final_id == final_id) else { continue };
        let ty = index.type_of.get(&id).map(String::as_str).unwrap_or("");
        if !is_shared_container_type(ty) || !content_differs(&prior.source, &ctx.origin.record(index.line_bytes(id))) { continue; }
        plan.container_diffs.push((IfcType::from_str(ty).name().to_owned(), guid.clone()));
    }
}
