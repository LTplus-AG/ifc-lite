// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Dropped-representation-item counter (split out of `diagnostics.rs`, #C1
//! module-size ratchet). See `GeometryRouter::record_unsupported_item` /
//! `take_unsupported_items` for the write/drain side and `GeometryDiagnostics`
//! for the wire shape this feeds.

use super::{GeometryRouter, ReasonCount};
use ifc_lite_core::DecodedEntity;
use rustc_hash::{FxHashMap, FxHashSet};

/// All dropped-representation-item state, behind one `RefCell` on the router:
/// the counts themselves, the sources already counted, and the open
/// [`GeometryRouter::enter_unsupported_policy`] scopes. One struct rather than
/// three fields because `router/mod.rs` sits exactly at its module-size budget,
/// and because the three are meaningless apart.
#[derive(Default)]
pub(crate) struct UnsupportedItemState {
    /// Dropped items (no processor / errored), by `IfcType`. Drained per
    /// element or batch by `take_unsupported_items`.
    counts: FxHashMap<String, u64>,
    pub(super) budget_refusals: Option<Box<super::budget::BudgetRefusalLog>>,
    /// Shortened solids whose walk has not ended yet.
    pub(super) line_cuts: Vec<super::budget::PendingLineCut>,
    /// `IfcRepresentationMap` source ids already counted, so a source is
    /// counted ONCE however many `IfcMappedItem` occurrences walk it.
    sources_recorded: FxHashSet<u32>,
    /// Opening ids already counted by [`GeometryRouter::record_unmeshable_opening`],
    /// so an opening is counted ONCE per router however often its host is cut.
    openings_recorded: FxHashSet<u32>,
    /// One "record drops beneath this source?" decision per open scope.
    scope: Vec<bool>,
}

impl UnsupportedItemState {
    /// Whether the innermost open scope records; `true` outside any scope.
    pub(super) fn records(&self) -> bool {
        self.scope.last() != Some(&false)
    }

    /// Forget which sources and openings have been counted, so a re-walk
    /// counts them again.
    pub(crate) fn forget_sources(&mut self) {
        self.sources_recorded.clear();
        self.openings_recorded.clear();
    }
}

impl GeometryRouter {
    /// Claim a `RepresentationMap` source's drop-count decision: whether drops
    /// beneath it are recorded. An owning walk (`crate::program::mapping`)
    /// keeps the result per source level and installs it with
    /// [`Self::enter_unsupported_policy`] around each of its steps that can
    /// record, so it holds where a source's unsupported item is actually
    /// recorded: one level down, by the walk's own item step, not by the
    /// mapped-item branch that entered the source.
    ///
    /// Two things are decided once, here, instead of at each write site beneath:
    ///
    /// * **Per SOURCE, not per occurrence — WITHIN THIS ROUTER.** A drop inside
    ///   a source is counted once however many `IfcMappedItem` occurrences this
    ///   router walks, not once each. The mapped-item cache already delivers
    ///   that for a source that produced geometry; it cannot for a source whose
    ///   items ALL drop, because that source meshes to empty and the two SHARED
    ///   cache inserts (`mapped_item.rs`, `instancing.rs`) are guarded on
    ///   non-empty, so every occurrence re-walks it. `sources_recorded` closes
    ///   that gap: the first walk claims the source and records, later walks by
    ///   any path record nothing.
    ///
    ///   Read the scope of "once" carefully — it is per router, and NO shipped
    ///   path gives one router a whole model. The native pool builds one per
    ///   element (`processor/jobs.rs`) and the wasm path one per batch, and both
    ///   then SUM the drained maps, so a total-loss source shared by N elements
    ///   still reports N natively and once per batch in the viewer. The wire
    ///   docs on `GeometryDiagnostics::total_unsupported_items` say so; do not
    ///   restate the rule there without that qualifier.
    ///
    ///   (`mapped_item.rs` has a THIRD insert, the per-router `RefCell` fallback
    ///   taken when no shared cache is armed, and that one is deliberately
    ///   unguarded — it caches the empty mesh, so later occurrences do not
    ///   re-walk and `sources_recorded` is not what does the work on that path.)
    /// * **Body representations only.** A type's 2D 'FootPrint'/'Annotation' map
    ///   carries `IfcAnnotationFillArea`/`IfcGeometricCurveSet`, which have no
    ///   processor and are CORRECTLY absent from a 3D view; counting them warns
    ///   on a clean model. `is_body` false suppresses records beneath the scope
    ///   and does NOT claim the source, so the same source reached later under a
    ///   Body representation still counts. Suppression is INNERMOST-WINS, not
    ///   sticky: `record_unsupported_item` reads only `scope.last()`, so a Body
    ///   map nested inside a non-Body one records its own drops. That matches
    ///   the attribution rule on `UnsupportedSourceScope` (a drop belongs to the
    ///   innermost source walking it) and needs a FootPrint map that nests a
    ///   Body map to observe at all, which no export in the corpus does. The
    ///   caller hands over the source's `IfcShapeRepresentation` rather than a
    ///   bool, so the four walks
    ///   cannot each spell the predicate differently — dropping the `is_none_or`
    ///   (a CATIA-style blank type is body, see `effective_rep_type`) or reaching
    ///   for `is_direct_body_representation` would compile and silently suppress
    ///   real drops.
    ///
    /// Scoped to this router, like `mapped_item_cache`: the native pool builds a
    /// fresh router per element and the wasm path one per batch, so two elements
    /// sharing a TOTAL-LOSS source still contribute one each. Every source that
    /// yields any geometry is shared model-wide through
    /// `shared_mapped_item_cache` and walked once.
    pub(crate) fn claim_unsupported_source(&self, source_id: u32, mapped_repr: &DecodedEntity) -> bool {
        let is_body = crate::router::effective_rep_type(mapped_repr)
            .is_none_or(crate::router::is_body_representation);
        is_body && self.unsupported.borrow_mut().sources_recorded.insert(source_id)
    }

    /// Whether any walk on this router has claimed `source_id` as a Body
    /// source. Drains keep the claims; only `forget_sources` clears them. A
    /// non-Body source is never claimed, so this tells the two apart.
    pub(crate) fn unsupported_source_claimed(&self, source_id: u32) -> bool {
        self.unsupported.borrow().sources_recorded.contains(&source_id)
    }

    /// Open a scope with an already-claimed source's recording decision.
    pub(crate) fn enter_unsupported_policy(&self, record: bool) -> UnsupportedSourceScope<'_> {
        self.unsupported.borrow_mut().scope.push(record);
        UnsupportedSourceScope { router: self }
    }

    /// Open scopes; zero between walks.
    #[cfg(test)]
    pub(crate) fn unsupported_scope_depth(&self) -> usize {
        self.unsupported.borrow().scope.len()
    }

    /// Record one dropped representation item (unsupported type, or its
    /// processor errored), keyed by `IfcType`.
    ///
    /// Suppressed while inside an [`enter_unsupported_policy`] scope that
    /// declined to record — a non-Body source, or one already counted. Outside
    /// any scope (an element's own representation item) it always records.
    ///
    /// [`enter_unsupported_policy`]: Self::enter_unsupported_policy
    pub(crate) fn record_unsupported_item(&self, ifc_type: ifc_lite_core::IfcType) {
        let mut state = self.unsupported.borrow_mut();
        if !state.records() {
            return;
        }
        // `name()` is `&'static str` and `entry` takes the key BY VALUE, so
        // `entry(ifc_type.to_string())` would allocate on every hit, not just on
        // first insert — once per dropped item, on exactly the models that drop
        // many. `get_mut` first keeps it to one allocation per distinct type.
        let name = ifc_type.name();
        match state.counts.get_mut(name) {
            Some(count) => *count += 1,
            None => {
                state.counts.insert(name.to_string(), 1);
            }
        }
    }

    /// Record an opening whose own body yields no cutter (ROUTER-37): its id
    /// does not decode, or its body fails or meshes empty, so its host is not
    /// cut by it. Counted as one dropped item keyed by the opening's `IfcType`
    /// (`ifc_type`), through the same map as [`Self::record_unsupported_item`],
    /// so it reaches `GeometryDiagnostics::unsupported_items_by_type` with no
    /// new wire field.
    ///
    /// Counted ONCE per opening id per router, like a source in
    /// [`Self::claim_unsupported_source`]: a host cut twice by one router (a
    /// re-run void context, a repeated requested id) does not count it twice.
    /// The same per-router caveat applies: a native pool sums one router per
    /// element. A declining policy scope suppresses the record without claiming
    /// the opening, matching `claim_unsupported_source`'s non-Body rule.
    pub(crate) fn record_unmeshable_opening(&self, opening_id: u32, ifc_type: ifc_lite_core::IfcType) {
        {
            let mut state = self.unsupported.borrow_mut();
            if state.scope.last() == Some(&false) || !state.openings_recorded.insert(opening_id) {
                return;
            }
        }
        self.record_unsupported_item(ifc_type);
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn unsupported_item_count(&self) -> u64 {
        self.unsupported.borrow().counts.values().sum()
    }

    /// Drain the dropped-item counts gathered since the last call.
    ///
    /// Does NOT forget the sources already counted: the drain moves counts to
    /// the caller, it does not un-see them. That happens with the mapped-item
    /// cache this mirrors (`set_tessellation_quality`), since a re-tessellation
    /// re-walks every source.
    pub fn take_unsupported_items(&self) -> FxHashMap<String, u64> {
        std::mem::take(&mut self.unsupported.borrow_mut().counts)
    }
}

/// Guard returned by [`GeometryRouter::enter_unsupported_policy`]. Pops on drop,
/// so a `?` out of the middle of a source walk cannot leave the scope stack
/// unbalanced. Nested maps stack: a drop is attributed to the INNERMOST source
/// being walked, which is the one that owns the item.
pub(crate) struct UnsupportedSourceScope<'a> {
    router: &'a GeometryRouter,
}

impl Drop for UnsupportedSourceScope<'_> {
    fn drop(&mut self) {
        self.router.unsupported.borrow_mut().scope.pop();
    }
}

/// The human-facing `type=count` breakdown, count-desc then name, as one line.
///
/// Shared so the wasm console warning and the native `tracing::warn!` cannot
/// drift: they previously each re-derived this and had already diverged on the
/// separator (comma vs space). Both also sorted on count alone, which leaves
/// ties ordered by `FxHashMap` iteration — so two runs over the same model could
/// print different strings. [`summarize`] breaks ties by name, so this is stable.
/// The per-surface prefix text stays at the call site; only the list is shared.
pub fn format_unsupported_breakdown(items: &FxHashMap<String, u64>) -> String {
    let (_total, by_type) = summarize(items);
    by_type
        .iter()
        .map(|rc| format!("{}={}", rc.reason, rc.count))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Fold a drained unsupported-item map into `(total, by_type sorted desc)`.
pub fn summarize(items: &FxHashMap<String, u64>) -> (u64, Vec<ReasonCount>) {
    let total = items.values().sum();
    let mut by_type: Vec<ReasonCount> = items
        .iter()
        .map(|(ifc_type, count)| ReasonCount { reason: ifc_type.clone(), count: *count })
        .collect();
    super::aggregate::sort_reasons(&mut by_type);
    (total, by_type)
}
