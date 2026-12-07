// SPDX-License-Identifier: MPL-2.0
//! GlobalId reconciliation for merged export. Ports the GUID machinery of
//! `merged-exporter.ts`: a deterministic 22-char IfcGloballyUniqueId minter
//! (byte-identical to `@ifc-lite/parser`'s `deterministicGlobalId`), the
//! schema-derived rooted-entity check, and the read/replace helpers used to
//! unify or re-stamp a duplicated GlobalId across federated models.

use std::cell::{OnceCell, RefCell};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::{Rc, Weak};

use crate::rooted_type::is_rooted_type;
use ifc_lite_core::{guid, parser::{keyword_starts_with, StepRecord}, IfcType};

use crate::step_index::RecordIndex;

use content_key::content_key;
use super::plan::{ModelIndex, ModelPlan, PlanCtx};
use super::units::{units_compatible, ModelUnitMode};
use super::MergedModel;

/// Deterministic 22-char GlobalId from a seed, byte-identical to
/// `@ifc-lite/parser`'s `deterministicGlobalId`. See [`ifc_lite_core::guid::deterministic`].
pub fn deterministic_global_id(seed: &str) -> String {
    ifc_lite_core::guid::deterministic(seed)
}

/// True for a 22-char IfcGloballyUniqueId (`^[0-9A-Za-z_$]{22}$`); the merge's
/// long-standing shape check. See [`ifc_lite_core::guid::is_global_id_shaped`].
#[cfg(test)]
pub fn is_global_id(s: &str) -> bool {
    ifc_lite_core::guid::is_global_id_shaped(s)
}

/// True for IfcRelationship subtypes (objectified relationships): a shared GUID
/// on two of these does NOT imply the same membership, so they are re-stamped
/// (never unified/dropped) during reconciliation.
pub fn is_relationship_type(type_upper: &str) -> bool {
    type_upper.starts_with("IFCREL")
}

fn can_unify_types(source: &str, written: &str) -> bool {
    !is_relationship_type(source) && !keyword_starts_with(written, "IFCREL")
        && (!written.eq_ignore_ascii_case("IFCPROXY") || source == "IFCPROXY")
}

/// Relationships and conversion-created proxies keep distinct records.
pub(super) fn can_unify_by_global_id(type_upper: &str, converted: Option<&str>) -> bool {
    match converted {
        Some(line) => StepRecord::parse(line.as_bytes())
            .and_then(|record| record.keyword())
            .is_some_and(|written| can_unify_types(type_upper, written)),
        None => can_unify_types(type_upper, type_upper),
    }
}

pub(super) fn can_unify_converted_type(ty: &str, (from, to): (&'static str, &'static str)) -> bool {
    use crate::schema_plan::{plan_for, Plan};
    if from == to { return can_unify_by_global_id(ty, None); }
    match plan_for(ty, from, to) {
        Plan::Write { renamed, .. } => can_unify_types(ty, renamed.unwrap_or(ty)),
        Plan::ProductProxy | Plan::Unrepresented => false,
    }
}

/// IfcProject and every spatial element (site, building, storey, space, the
/// IFC4X3 facilities and their parts, spatial zones). Discipline models share
/// these by GlobalId and often differ in Name or Elevation, so a repeat of one
/// unifies without a content check (#12648). Schema-derived, like
/// [`is_rooted_entity_type`]; the TypeScript twin is `isSharedContainerType`.
pub(super) fn is_shared_container_type(type_upper: &str) -> bool {
    let ty = IfcType::from_str(type_upper);
    [IfcType::IfcProject, IfcType::IfcSpatialElement, IfcType::IfcSpatialStructureElement]
        .into_iter()
        .any(|parent| ty.is_subtype_of(parent))
}

/// One model's source, as [`unifies_by_content`] reads it (#12648): its own
/// source schema and length unit scale (before any conversion or rescale) and
/// its bytes. Built once per model, for both the drop planner and the emit loop.
pub(super) struct Origin<'a> {
    schema: &'static str,
    scale: f64,
    content: &'a [u8],
    /// The live [`ModelIndex`]'s spans, shared rather than indexed again.
    live: RefCell<Weak<Spans>>,
    /// Indexed once, only when a key needs a member after the model's index
    /// is gone: an earlier model's index is dropped once it is written.
    own: OnceCell<Rc<Spans>>,
}

/// id → `(start, end)` of the record's text in its model.
pub(super) type Spans = HashMap<u32, (usize, usize)>;

impl<'a> Origin<'a> {
    /// One per model, its scale the model's own (`ModelUnitMode::source_scale`).
    pub(super) fn all(models: &[MergedModel<'a>], modes: &[ModelUnitMode]) -> Vec<Self> {
        models.iter().zip(modes).map(|(model, mode)| Origin {
            schema: crate::schema_convert::canon(&crate::schema_detect::detect_schema(model.content)),
            scale: mode.source_scale,
            content: model.content,
            live: RefCell::new(Weak::new()),
            own: OnceCell::new(),
        }).collect()
    }

    /// Read members through `index`, this model's, while it is alive.
    pub(super) fn share(&self, index: &ModelIndex) {
        *self.live.borrow_mut() = Rc::downgrade(index.spans());
    }

    /// The source record of `id` in this model, read lazily: nothing is keyed
    /// until a repeat reaches the content comparison.
    pub(super) fn record(&'a self, line: Option<&'a [u8]>) -> SourceRecord<'a> {
        SourceRecord { origin: self, line: line.unwrap_or_default(), key: OnceCell::new() }
    }

    pub(super) fn line(&self, id: u32) -> Option<&'a [u8]> {
        let live = self.live.borrow().upgrade();
        let spans = live.unwrap_or_else(|| Rc::clone(self.own.get_or_init(|| Rc::new(RecordIndex::build(self.content, |_, _, _| {}).spans))));
        spans.get(&id).map(|&(start, end)| &self.content[start..end])
    }
}

/// One record's source bytes in its model, its content key computed once,
/// when first compared.
pub(super) struct SourceRecord<'a> {
    pub(super) origin: &'a Origin<'a>,
    pub(super) line: &'a [u8],
    key: OnceCell<Option<String>>,
}

impl SourceRecord<'_> {
    fn key(&self) -> Option<&str> {
        self.key.get_or_init(|| content_key(self.line, &|id| self.origin.line(id))).as_deref()
    }
}

/// What an emitted GlobalId resolves to: the record that wrote it, its unit
/// scale, and whether a later repeat may unify onto it.
pub(super) struct GuidRecord<'a> {
    pub(super) final_id: u32,
    pub(super) scale: f64,
    pub(super) can_unify: bool,
    pub(super) source: SourceRecord<'a>,
}

/// Whether a later record that repeats the GlobalId `earlier` was written
/// under, and meets every other condition for unifying onto it, is unified
/// (#12648). A container always is ([`is_shared_container_type`]). Anything
/// else is only when its content matches the earlier record's
/// ([`content_key`]); otherwise the caller keeps it, re-stamped, and
/// reports it. The emit loop ([`reconcile_global_ids`]) and the drop
/// planner (`PlannerGuids`) both decide through this, so their verdicts agree.
/// The TypeScript twin is `unifiesByContent`.
///
/// Content is compared only between models with the same source schema and
/// the same source length unit: across those the same record is written
/// differently (an IFC2X3 wall has no PredefinedType, a door's OverallHeight
/// is `2100.` in millimetres and `2.1` in metres), and merging a file with its
/// own conversion would otherwise duplicate it. Such repeats unify by GlobalId
/// alone, as before. Known gap: an edit made together with a schema conversion
/// or a unit change goes undetected.
pub(super) fn unifies_by_content(type_upper: &str, earlier: &SourceRecord, later: &SourceRecord) -> bool {
    is_shared_container_type(type_upper)
        || earlier.origin.schema != later.origin.schema
        || !units_compatible(earlier.origin.scale, later.origin.scale)
        || earlier.key().zip(later.key()).is_some_and(|(a, b)| a == b)
}

/// What a later record repeating a GlobalId unifies onto (#12648).
pub(super) enum Match<T> {
    /// The first copy whose content matches.
    Onto(T),
    /// A copy it may unify onto exists, but none matches: re-stamped, and reported.
    Apart,
    /// None it may unify onto.
    None,
}

/// The first of `copies` (the record first written under a GlobalId, then each
/// copy re-stamped from it, in write order, each already allowed by the
/// caller's own conditions) whose content `later` matches. The emit loop and
/// the drop planner decide through this. TypeScript: `matchCopy`.
pub(super) fn match_copy<'s, T>(copies: impl IntoIterator<Item = (T, &'s SourceRecord<'s>)>, type_upper: &str, later: &SourceRecord) -> Match<T> {
    let mut apart = false;
    for (copy, source) in copies {
        if unifies_by_content(type_upper, source, later) {
            return Match::Onto(copy);
        }
        apart = true;
    }
    if apart { Match::Apart } else { Match::None }
}

/// Plan only unifications. A record that survives is checked for an actual
/// GlobalId collision after conversion, when its final GUID is known.
pub(super) fn reconcile_global_ids<'a>(index: &ModelIndex<'a>, compatible: bool, plan: &mut ModelPlan, ctx: &PlanCtx<'a>) {
    let mut seen_local = HashSet::new();
    for &id in &index.order {
        if plan.skip.contains(&id) || !ctx.included.contains(&id) { continue; }
        let Some(guid) = plan.local_guids.get(&id) else { continue };
        let first_local = seen_local.insert(guid);
        if !ctx.guid_to_final.contains_key(guid) { continue; }
        let ty = index.type_of.get(&id).map(String::as_str).unwrap_or("");
        if !(compatible && can_unify_converted_type(ty, ctx.schemas)) { continue; }
        // Onto the first matching copy; one whose content matches none is
        // re-stamped by the emit loop, and reported (#12648). Every local copy
        // is compared, so the count matches the TypeScript writer's.
        let later = ctx.origin.record(index.line_bytes(id));
        let copies = ctx.kept_apart.copies_of(guid, ctx.guid_to_final)
            .filter(|r| r.can_unify && units_compatible(r.scale, ctx.primary_scale))
            .map(|r| ((r.final_id, &r.source), &r.source));
        match match_copy(copies, ty, &later) {
            Match::Apart => { plan.kept_apart.insert(id); }
            Match::Onto((final_id, prior)) if first_local => {
                plan.shared_remap.insert(id, final_id); plan.skip.insert(id);
                if prior.origin.schema == ctx.origin.schema && units_compatible(prior.origin.scale, ctx.origin.scale) && !super::type_sets::has_uncompared_ref(prior, &later) { plan.verified_types.insert(id); }
            }
            _ => {}
        }
    }
}

/// How many GlobalIds the kept-apart warning names.
const NAMED_GUIDS: usize = 3;

/// The later records written with a new GlobalId because their content differs
/// from the earlier record's (#12648), reported once as a merge warning. The
/// warning names the lowest GlobalIds rather than the first written, as the
/// TypeScript twin (`MergedGuids.noteKeptApart` / `warnings`) writes records
/// in another order. Each such copy is remembered under the GlobalId it
/// repeats, so a later model carrying the same edit unifies onto it rather
/// than being re-stamped again.
#[derive(Default)]
pub(super) struct KeptApart {
    count: usize,
    guids: BTreeSet<String>,
    copies: HashMap<String, Vec<String>>,
    /// The copies' final ids, and each model's id offset and label, for [`duplicate_sets`].
    ids: HashSet<u32>,
    models: Vec<(u32, String)>,
}

impl KeptApart {
    /// The next model, in merge order, starts past `offset`.
    pub(super) fn begin_model(&mut self, offset: u32, label: &str) {
        self.models.push((offset, label.to_owned()));
    }

    /// A record repeating `guid` was kept apart by content and re-stamped as `minted`, written as `final_id`.
    pub(super) fn note(&mut self, guid: &str, minted: &str, final_id: u32) {
        self.count += 1;
        self.guids.insert(guid.to_owned());
        self.copies.entry(guid.to_owned()).or_default().push(minted.to_owned());
        self.ids.insert(final_id);
    }

    /// The record written under `guid`, then every copy re-stamped from it.
    pub(super) fn copies_of<'m, 'a>(&'m self, guid: &'m str, records: &'m HashMap<String, GuidRecord<'a>>) -> impl Iterator<Item = &'m GuidRecord<'a>> {
        let copies = self.copies.get(guid).into_iter().flatten().map(String::as_str);
        std::iter::once(guid).chain(copies).filter_map(move |g| records.get(g))
    }

    /// The kept-apart warning, then [`duplicate_sets`]' two over the written `out`. `untyped` holds each
    /// occurrence a later typing rel lost to an earlier one, with that rel's type and the rel itself.
    pub(super) fn warnings(&self, out: &str, untyped: &[(u32, u32, u32)]) -> Vec<String> {
        if self.count == 0 {
            return Vec::new();
        }
        let named: Vec<&str> = self.guids.iter().take(NAMED_GUIDS).map(String::as_str).collect();
        let kept = format!(
            "{} record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): {}",
            self.count, named.join(", "),
        );
        std::iter::once(kept)
            .chain(duplicate_sets::kept_apart_warnings(out, &self.ids, untyped, &self.models))
            .collect()
    }
}

/// True when `type_upper` is a **rooted** entity (an `IfcRoot` subtype). Delegates
/// to the crate's shared, schema-driven [`crate::rooted_type::is_rooted_type`],
/// which decides rootedness from the EXPRESS inheritance graph (plus the legacy
/// IFC2X3/IFC4 rooted set for types the IFC4X3-only generated schema dropped)
/// rather than a hand-maintained denylist — so a non-rooted resource that happens
/// to lead with a 22-char Name/Identifier string (`IfcColourRgb`,
/// `IfcMaterialLayer`, `IfcRegularTimeSeries`, an `IfcSimpleProperty`) is never
/// misread as carrying a GlobalId. A single source of truth shared with the JS
/// exporter's `isRootedType` and cross-language parity-gated (#3015/#3124), so the
/// two sides cannot drift.
pub fn is_rooted_entity_type(type_upper: &str) -> bool {
    is_rooted_type(type_upper)
}

/// The leading 22-char GlobalId of a rooted entity's raw STEP line, or `None` if
/// the type is not rooted or the first attribute is not a GlobalId string.
pub fn extract_global_id_fast(type_upper: &str, line: &[u8]) -> Option<String> {
    if !is_rooted_entity_type(type_upper) {
        return None;
    }
    leading_guid(line).map(str::to_string)
}

fn leading_guid(line: &[u8]) -> Option<&str> {
    let head = &line[..line.len().min(128)];
    // A comment can contain a fake opening parenthesis or GUID. Use the
    // STEP reader for commented heads and when trivia runs past the window.
    if !head.windows(2).any(|pair| pair == b"/*") {
        if let Some(id) = guid::leading_global_id(head) {
            return Some(id);
        }
    }
    let first = StepRecord::parse(line)?.attrs().next()?;
    let id = std::str::from_utf8(first.strip_prefix(b"'")?.strip_suffix(b"'")?).ok()?;
    guid::is_global_id_shaped(id).then_some(id)
}

/// The uppercase entity type token of a `#id=TYPE(...)` line, tolerating
/// whitespace or a comment after `=` (some exporters write `#1= IFCPROJECT(`).
pub fn entity_type_upper(line: &[u8]) -> Option<String> {
    ifc_lite_core::parser::StepRecord::parse(line)?.keyword().map(str::to_ascii_uppercase)
}

/// The leading GlobalId of a raw STEP entity line, classified by TYPE (not just
/// the 22-char shape): reads the type from the line and applies the rooted-entity
/// rule, so a non-rooted entity leading with a 22-char charset Name (e.g. an
/// `IfcColourRgb`) is not counted as a rooted GlobalId. For callers that only
/// have raw text — the merge harness and duplicate-GlobalId diagnostics — and
/// want the same classification the merge itself uses.
pub fn leading_rooted_global_id(line: &[u8]) -> Option<String> {
    let type_upper = entity_type_upper(line)?;
    extract_global_id_fast(&type_upper, line)
}

/// Read the GlobalId of an already-rendered STEP line. Used to register the
/// *actually emitted* GUID after remap /
/// re-stamp / schema conversion. Returns `None` when the first string is not a
/// GlobalId (safe — the caller then falls back to the known local GUID).
pub fn read_leading_guid(text: &str) -> Option<String> {
    leading_guid(text.as_bytes()).map(str::to_string)
}

/// Rewrite the leading GlobalId field of a STEP line with `new_guid`. Safe
/// for a GlobalId-shaped first attribute, even when comments surround it.
pub fn replace_global_id(text: &str, new_guid: &str) -> String {
    let Some(id) = leading_guid(text.as_bytes()) else { return text.to_owned() };
    let start = id.as_ptr() as usize - text.as_ptr() as usize;
    let mut out = text.to_owned();
    out.replace_range(start..start + id.len(), new_guid);
    out
}

/// Mints deterministic replacement GlobalIds that avoid collisions with both the
/// GUIDs already emitted into the merge and the ones minted so far. Seeded from
/// the source GUID + stable model id so the result is reproducible and does not
/// churn when an unrelated earlier model changes size.
#[derive(Default)]
pub struct GuidMinter {
    pending: HashSet<String>,
}

impl GuidMinter {
    pub fn new() -> Self {
        Self::default()
    }

    /// A fresh GlobalId for `original` (seeded by `model_id`), guaranteed not to
    /// collide with anything in `emitted`, in `also` (e.g. the current model's own
    /// unchanged GlobalIds, which are not yet in `emitted`), or previously minted here.
    pub fn mint(
        &mut self,
        original: &str,
        model_id: &str,
        emitted: &HashSet<String>,
        also: &HashSet<String>,
    ) -> String {
        let mut candidate = deterministic_global_id(&format!("{original}#{model_id}"));
        let mut n: u32 = 0;
        while emitted.contains(&candidate)
            || also.contains(&candidate)
            || self.pending.contains(&candidate)
        {
            candidate = deterministic_global_id(&format!("{original}#{model_id}#{n}"));
            n = n.wrapping_add(1);
        }
        self.pending.insert(candidate.clone());
        candidate
    }
}

#[path = "content_key.rs"]
pub(super) mod content_key;
#[path = "duplicate_sets.rs"]
mod duplicate_sets;

#[cfg(test)]
#[path = "guid_tests.rs"]
mod guid_tests;
