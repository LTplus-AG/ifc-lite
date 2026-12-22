// SPDX-License-Identifier: MPL-2.0
//! GlobalId reconciliation for merged export. Ports the GUID machinery of
//! `merged-exporter.ts`: a deterministic 22-char IfcGloballyUniqueId minter
//! (byte-identical to `@ifc-lite/parser`'s `deterministicGlobalId`), the
//! schema-derived rooted-entity check, and the read/replace helpers used to
//! unify or re-stamp a duplicated GlobalId across federated models.

use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::{Rc, Weak};
use std::sync::Arc;

use crate::rooted_type::is_rooted_type;
use ifc_lite_core::{build_entity_index, guid, parser::{keyword_starts_with, StepRecord}, EntityDecoder, EntityIndex, IfcType};

use crate::step_index::RecordIndex;

use content_norm::{factors_for_models, keyed_record, normalize_record, KeySource, UnitFactors};
use content_shape::{adopt_shape_slots, can_adopt_shape, is_product, local_placement_frame, owned_placements, shape_slots, slots_agree, Digests, Model, Slots};
use super::plan::{ModelIndex, ModelPlan, PlanCtx};
use super::units::ModelUnitMode;
use super::MergedModel;

/// Deterministic 22-char GlobalId from a seed, byte-identical to
/// `@ifc-lite/parser`'s `deterministicGlobalId`. See [`ifc_lite_core::guid::deterministic`].
pub fn deterministic_global_id(seed: &str) -> String { ifc_lite_core::guid::deterministic(seed) }

/// True for a 22-char IfcGloballyUniqueId (`^[0-9A-Za-z_$]{22}$`); the merge's
/// long-standing shape check. See [`ifc_lite_core::guid::is_global_id_shaped`].
#[cfg(test)]
pub fn is_global_id(s: &str) -> bool { ifc_lite_core::guid::is_global_id_shaped(s) }

/// True for IfcRelationship subtypes (objectified relationships): a shared GUID
/// on two of these does NOT imply the same membership, so they are re-stamped
/// (never unified/dropped) during reconciliation.
pub fn is_relationship_type(type_upper: &str) -> bool { type_upper.starts_with("IFCREL") }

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

/// One model's source, as [`unifies_by_content`] reads it (#12648, #12720):
/// its source schema, the merge's target schema, unit scaling factors into the
/// primary model's units, and its bytes. Built once per model, for both the
/// drop planner and the emit loop.
pub(super) struct Origin<'a> {
    schema: &'static str,
    target_schema: &'static str,
    factors: UnitFactors,
    scale: f64,
    content: &'a [u8],
    /// The project time unit, read only when a key converts a work-control duration.
    time_scale: OnceCell<Option<f64>>,
    /// The live [`ModelIndex`]'s spans, shared rather than indexed again.
    live: RefCell<Weak<Spans>>,
    /// Indexed once, only when a key needs a member after the model's index
    /// is gone: an earlier model's index is dropped once it is written.
    own: OnceCell<Rc<Spans>>,
    /// Placement and representation digests, read once per record (#13040).
    digests: RefCell<Digests>,
    /// The placements a product owns, scanned once, when a shape is first read.
    owned: OnceCell<HashSet<u32>>,
    /// Lazy index and resolved placement frames in metres (#13132), keyed without `'a`.
    entity_index: OnceCell<Arc<EntityIndex>>,
    frames: RefCell<HashMap<u32, Option<nalgebra::Matrix4<f64>>>>,
}

/// id → `(start, end)` of the record's text in its model.
pub(super) type Spans = HashMap<u32, (usize, usize)>;

impl<'a> Origin<'a> {
    /// One per model; unit scaling factors apply only when `rescale_units`
    /// (`UnitReconciliation::Normalize`) is active, matching emission.
    pub(super) fn all(models: &[MergedModel<'a>], modes: &[ModelUnitMode], target_schema: &'static str, rescale_units: bool) -> Vec<Self> {
        let factors = factors_for_models(models, modes, rescale_units);
        models.iter().enumerate().zip(factors).map(|((i, model), factors)| Origin {
            schema: crate::schema_convert::canon(&crate::schema_detect::detect_schema(model.content)), target_schema, factors,
            scale: modes.get(i).map_or(1.0, |m| m.scale), content: model.content, time_scale: OnceCell::new(),
            live: RefCell::new(Weak::new()), own: OnceCell::new(), digests: RefCell::default(), owned: OnceCell::new(),
            entity_index: OnceCell::new(), frames: RefCell::default(),
        }).collect()
    }

    /// Read members through `index`, this model's, while it is alive.
    pub(super) fn share(&self, index: &ModelIndex) {
        *self.live.borrow_mut() = Rc::downgrade(index.spans());
    }

    /// The source record of `id` in this model, read lazily: nothing is keyed
    /// until a repeat reaches the content comparison.
    pub(super) fn record(&'a self, line: Option<&'a [u8]>) -> SourceRecord<'a> {
        SourceRecord { origin: self, line: line.unwrap_or_default(), key: OnceCell::new(), source_key: OnceCell::new(), shape: OnceCell::new(), adopted: Cell::new([None, None]) }
    }

    fn line(&self, id: u32) -> Option<&'a [u8]> {
        let live = self.live.borrow().upgrade();
        let spans = live.unwrap_or_else(|| Rc::clone(self.own.get_or_init(|| Rc::new(RecordIndex::build(self.content, |_, _, _| {}).spans))));
        spans.get(&id).map(|&(start, end)| &self.content[start..end])
    }

    fn placement_frame(&self, id: u32) -> Option<nalgebra::Matrix4<f64>> {
        if let Some(known) = self.frames.borrow().get(&id) { return *known; }
        let idx = self.entity_index.get_or_init(|| Arc::new(build_entity_index(self.content)));
        let mut decoder = EntityDecoder::with_arc_index(self.content, Arc::clone(idx)).with_strict_reals();
        let frame = local_placement_frame(id, self.scale, &mut decoder);
        self.frames.borrow_mut().insert(id, frame);
        frame
    }
}

/// One record's source bytes in its model, its content key computed once,
/// when first compared.
pub(super) struct SourceRecord<'a> {
    origin: &'a Origin<'a>,
    line: &'a [u8],
    key: OnceCell<Option<String>>,
    source_key: OnceCell<Option<String>>,
    shape: OnceCell<Option<Slots>>,
    adopted: Cell<Slots>,
}

impl SourceRecord<'_> {
    fn key_for(&self, target_schema: &'static str) -> Option<String> {
        let o = self.origin;
        keyed_record(self.line, &KeySource {
            schema: o.schema, target_schema, factors: o.factors, record: &|id| o.line(id),
            time_scale: &|| *o.time_scale.get_or_init(|| crate::schema_project_time_unit::project_time_scale(o.content)),
        })
    }

    fn key(&self) -> Option<&str> { self.key.get_or_init(|| self.key_for(self.origin.target_schema)).as_deref() }
    fn source_key(&self) -> Option<&str> { self.source_key.get_or_init(|| self.key_for(self.origin.schema)).as_deref() }

    /// A product's placement and representation as digests (#13040), plus any adopted shape (#13132).
    fn shape(&self) -> Option<Slots> {
        let base = (*self.shape.get_or_init(|| {
            let origin = self.origin;
            let owned = origin.owned.get_or_init(|| owned_placements(origin.content));
            let line = |id| origin.line(id);
            let src = KeySource {
                schema: origin.schema, target_schema: origin.target_schema, factors: origin.factors, record: &line,
                time_scale: &|| *origin.time_scale.get_or_init(|| crate::schema_project_time_unit::project_time_scale(origin.content)),
            };
            shape_slots(self.line, &mut Model { line: &line, normalize: &|bytes| normalize_record(bytes, &src), owned, memo: &mut origin.digests.borrow_mut() })
        }))?;
        Some(adopt_shape_slots(base, self.adopted.get(), true))
    }

    /// Record an adopted repeat's representation (and placement when unset) so
    /// later copies compare against what the kept product now carries (#13132).
    pub(super) fn adopt_shape(&self, type_upper: &str, other: &SourceRecord) {
        if !is_product(type_upper) || is_shared_container_type(type_upper) { return; }
        let (Some(earlier), Some(later)) = (self.shape(), other.shape()) else { return };
        if earlier[1].is_none() && later[1].is_some()
            && can_adopt_shape(self.line, other.line, &|id| other.origin.line(id), &mut |id| self.origin.placement_frame(id), &mut |id| other.origin.placement_frame(id))
        {
            self.adopted.set(adopt_shape_slots(earlier, later, earlier[0].is_none()));
        }
    }

    /// Whether the content matches `other`'s: the record itself, then what
    /// its placement and representation reach. `None` on either side is
    /// unverified, so no match.
    fn matches(&self, other: &SourceRecord) -> bool {
        let (schema, target) = (self.origin.schema, self.origin.target_schema);
        let same_schema_downgrade = target == "IFC2X3" && schema != target
            && other.origin.schema == schema && other.origin.target_schema == target;
        self.key().zip(other.key()).is_some_and(|(a, b)| a == b)
            && (!same_schema_downgrade || self.source_key().zip(other.source_key()).is_some_and(|(a, b)| a == b))
            && self.shape().zip(other.shape()).is_some_and(|(a, b)| slots_agree(&a, &b))
    }
}

/// What an emitted GlobalId resolves to: the record that wrote it, and whether
/// a later repeat may unify onto it.
pub(super) struct GuidRecord<'a> {
    pub(super) final_id: u32,
    /// Written into the merged project, in its units, rather than kept in a project of its own.
    pub(super) unified: bool,
    pub(super) can_unify: bool,
    pub(super) source: SourceRecord<'a>,
}

/// Whether a later record that repeats the GlobalId `earlier` was written
/// under, and meets every other condition for unifying onto it, is unified
/// (#12648, #12720). Containers always unify ([`is_shared_container_type`]).
/// Other repeats compare their normalized content and the placement and
/// representation graphs they reach (#13040). An unverified or different
/// record stays separate and is re-stamped. The emit loop and drop planner
/// share this verdict. TypeScript twin: `unifiesByContent`.
pub(super) fn unifies_by_content(type_upper: &str, earlier: &SourceRecord, later: &SourceRecord) -> bool {
    is_shared_container_type(type_upper) || earlier.matches(later)
}

/// Whether two records' own content, normalised like [`unifies_by_content`]'s,
/// is known to differ (#12661). An unverified key (`None`) is no evidence of a
/// difference, so it reports none. The TypeScript twin is `contentDiffers`.
pub(super) fn content_differs(earlier: &SourceRecord, later: &SourceRecord) -> bool {
    earlier.key().zip(later.key()).is_some_and(|(a, b)| a != b)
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
        if unifies_by_content(type_upper, source, later) { return Match::Onto(copy); }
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
        let copies = ctx.kept_apart.copies_of(guid, ctx.guid_to_final)
            .filter(|r| r.can_unify && r.unified)
            .map(|r| (r, &r.source));
        let later = ctx.origin.record(index.line_bytes(id));
        let onto = if plan.unclear_guids.contains(&id) { Match::Apart } else { match_copy(copies, ty, &later) };
        match onto {
            Match::Apart => { plan.kept_apart.insert(id); }
            Match::Onto(prior) if first_local => {
                prior.source.adopt_shape(ty, &later);
                plan.shared_remap.insert(id, prior.final_id); plan.skip.insert(id); plan.verified_types.insert(id);
            }
            _ => {}
        }
    }
    if compatible {
        duplicate_sets::collect_container_diffs(index, plan, ctx);
    }
}

pub(super) use duplicate_sets::KeptApart;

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
pub fn is_rooted_entity_type(type_upper: &str) -> bool { is_rooted_type(type_upper) }

/// The leading 22-char GlobalId of a rooted entity's raw STEP line, or `None` if
/// the type is not rooted or the first attribute is not a GlobalId string.
pub fn extract_global_id_fast(type_upper: &str, line: &[u8]) -> Option<String> { is_rooted_entity_type(type_upper).then(|| leading_guid(line).map(str::to_string)).flatten() }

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
pub fn entity_type_upper(line: &[u8]) -> Option<String> { StepRecord::parse(line)?.keyword().map(str::to_ascii_uppercase) }

/// The leading GlobalId of a raw STEP entity line, classified by TYPE (not just
/// the 22-char shape): reads the type from the line and applies the rooted-entity
/// rule, so a non-rooted entity leading with a 22-char charset Name (e.g. an
/// `IfcColourRgb`) is not counted as a rooted GlobalId. For callers that only
/// have raw text — the merge harness and duplicate-GlobalId diagnostics — and
/// want the same classification the merge itself uses.
pub fn leading_rooted_global_id(line: &[u8]) -> Option<String> { entity_type_upper(line).and_then(|ty| extract_global_id_fast(&ty, line)) }

/// Read the GlobalId of an already-rendered STEP line. Used to register the
/// *actually emitted* GUID after remap /
/// re-stamp / schema conversion. Returns `None` when the first string is not a
/// GlobalId (safe — the caller then falls back to the known local GUID).
pub fn read_leading_guid(text: &str) -> Option<String> { leading_guid(text.as_bytes()).map(str::to_string) }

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
pub struct GuidMinter { pending: HashSet<String> }

impl GuidMinter {
    pub fn new() -> Self { Self::default() }

    /// A fresh GlobalId for `original` (seeded by `model_id`), guaranteed not to
    /// collide with anything in `emitted`, in `also` (e.g. the current model's own
    /// unchanged GlobalIds, which are not yet in `emitted`), or previously minted here.
    pub fn mint(&mut self, original: &str, model_id: &str, emitted: &HashSet<String>, also: &HashSet<String>) -> String {
        let mut candidate = deterministic_global_id(&format!("{original}#{model_id}"));
        let mut n: u32 = 0;
        while emitted.contains(&candidate) || also.contains(&candidate) || self.pending.contains(&candidate) {
            candidate = deterministic_global_id(&format!("{original}#{model_id}#{n}"));
            n = n.wrapping_add(1);
        }
        self.pending.insert(candidate.clone());
        candidate
    }
}

#[path = "content_key.rs"]
pub(super) mod content_key;
#[path = "content_norm.rs"]
pub(super) mod content_norm;
#[path = "content_shape.rs"]
mod content_shape;
#[path = "duplicate_sets.rs"]
mod duplicate_sets;

#[cfg(test)]
#[path = "guid_tests.rs"]
mod guid_tests;
